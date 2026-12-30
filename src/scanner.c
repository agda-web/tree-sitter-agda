#include <assert.h>
#include <stdio.h>
#include <string.h>
#include "tree_sitter/alloc.h"
#include "tree_sitter/array.h"
#include "tree_sitter/parser.h"

enum TokenType {
    DUMMY,  // also works as an error sentinel
    COMMENT,
    VSEMI,
    VOPEN,
    VCLOSE,
    PRAGMA_OPEN,
    PRAGMA_VCLOSE,
    TOKEN_COLON,
    TOKEN_SEMICOLON,
    TOKEN_EQUAL,
    KEYWORD_IN,
    KEYWORD_WHERE,
    KEYWORD_MODULE,
    KEYWORD_REWRITE,
    KEYWORD_WITH,
    KEYWORD_USING,
};

typedef enum {
    LEX_STATE_NORMAL,
    LEX_STATE_LAYOUT,
    LEX_STATE_BOL,
    LEX_STATE_EMPTY_LAYOUT,
    LEX_STATE_PRAGMA,
} LexState;

static const char* lex_state_names[] = {
    "NORMAL",
    "LAYOUT",
    "BOL",
    "EMP_LAY",
    "PRAGMA",
};

typedef struct {
    enum TokenType sym;
    const char *kw;
} KeywordNamePair;

// some layout-sensitive keywords where we should prioritize closing a layout
static const KeywordNamePair keyword_symbol_names[] = {
    {KEYWORD_IN,      "in"},       // let ... "in" whose "in" should also close a layout
    {KEYWORD_WHERE,   "where"},    // do ... "where"
    {KEYWORD_MODULE,  "module"},   // do ... "module" xxx where
    {KEYWORD_REWRITE, "rewrite"},  // f rewrite do m "rewrite" p = y
    {KEYWORD_WITH,    "with"},     // f rewrite do m "with" y
    {KEYWORD_USING,   "using"},    // f rewrite do m "using" p ← q = y
    {0, NULL},
};

typedef struct {
    Array(LexState) lex_state;
    Array(uint32_t) open_layout;
    bool cur_layout_confirmed;
} Scanner;

#define LAYOUT_CONFIRMED_FLAG ((uint32_t)1 << 31)

static inline void advance(TSLexer *lexer) { lexer->advance(lexer, false); }

static inline void skip(TSLexer *lexer) { lexer->advance(lexer, true); }

static inline LexState cur_lex_state(Scanner *scanner) {
    assert(scanner->lex_state.size > 0);
    return *array_back(&scanner->lex_state);
}

// we use 1-based column count just like Agda
static inline uint32_t lexer_get_column(TSLexer *lexer) {
    uint32_t n = lexer->get_column(lexer);
    assert(n < INT32_MAX);
    return n + 1;
}

static inline bool can_delimit_agda_id(int32_t c) {
    // want   = all ascii except for (idchar or "_")
    // idchar = digit or alpha or op or "'" or "\"
    // op     = one of: "-!#$%&*+/<=>^|~?`[],:"
    return (c >= 0 && c <= 32) || c == 0x7f ||
        c == '"' || c == '(' || c == ')' || c == '.' ||
        c == ';' || c == '@' || c == '{' || c == '}';
}

static bool scan_keyword(TSLexer *lexer, const char *kw) {
    advance(lexer);
    for (; *kw; kw++) {
        if (lexer->lookahead != *kw) return false;
        advance(lexer);
    }
    return lexer->eof(lexer) || can_delimit_agda_id(lexer->lookahead);
}

// the lexer just advanced past `c0`, should the scanner close a layout?
// done by a careful case analysis of the grammar of all valid following token for vclose.
static bool should_close_layout(int32_t c0, TSLexer *lexer, const bool *valid_symbols) {
    int32_t c1 = lexer->lookahead;
    switch (c0) {
    case ')':  // (do m)
    case '}':  // g {do m} or g {{do m}}
        return true;
    case '|':  // (| do m |)
        return (c1 == ')');
    case 0x2984:  // g ⦃ do m ⦄
    case 0x2988:  // ⦇ do m ⦈
        return can_delimit_agda_id(c1);
    case ':':  // (do x : A) → A
        return !valid_symbols[TOKEN_COLON] && can_delimit_agda_id(c1);
    case '=':  // f rewrite do m = y
        return !valid_symbols[TOKEN_EQUAL] && can_delimit_agda_id(c1);
    case ';':
        // f = record { x = do
        //   m
        //   ; y = b }
        return !valid_symbols[TOKEN_SEMICOLON];
    }

    // disambiguate the next keyword by the two lookahead chars
    // because none of candidate keywords have the same prefix, we never
    // try another candidate after a match failure
    for (const KeywordNamePair *spec = keyword_symbol_names; spec->kw; spec++) {
        if (c0 == spec->kw[0] && c1 == spec->kw[1]) {
            return !valid_symbols[spec->sym] && scan_keyword(lexer, spec->kw + 2);
        }
    }
    return false;
}

static void nestedComment(TSLexer *lexer) {
    uint32_t depth = 1;
    while (!lexer->eof(lexer)) {
        int32_t prev = lexer->lookahead;
        advance(lexer);
        if (prev == '{' && lexer->lookahead == '-') {
            advance(lexer);
            depth++;
        } else if (prev == '-' && lexer->lookahead == '}') {
            advance(lexer);
            depth--;
            if (depth == 0) break;
        }
    }
    lexer->mark_end(lexer);
    // might reach EOF before closing a comment
    lexer->result_symbol = depth == 0 ? COMMENT : DUMMY;
}

static void confirmTentativeBlocks(Scanner *scanner, uint32_t mcol) {
    for (uint32_t i = scanner->open_layout.size; i--; ) {
        uint32_t col = scanner->open_layout.contents[i] & INT32_MAX;
        if (col < mcol) {
            scanner->open_layout.contents[i] = scanner->open_layout.contents[i] | LAYOUT_CONFIRMED_FLAG;
            mcol = col;
        } else {
            break;
        }
    }
}

static void confirmLayout(Scanner *scanner) {
    if (scanner->lex_state.size) {
        LexState s = cur_lex_state(scanner);
        if (s == LEX_STATE_LAYOUT) {
            // confirmLayoutComing
            scanner->cur_layout_confirmed = true;
            return;
        }
    }

    // confirmLayoutAtNewLine = confirmTentativeBlocks Nothing
    confirmTentativeBlocks(scanner, UINT32_MAX);
}

bool tree_sitter_agda_external_scanner_scan(void *payload, TSLexer *lexer,
                                            const bool *valid_symbols) {
    Scanner *scanner = (Scanner *)payload;

    if (valid_symbols[DUMMY]) {
        // in error recovery, do nothing
        return false;
    }

    if (valid_symbols[PRAGMA_VCLOSE]) {
        (void) array_pop(&scanner->lex_state);
        lexer->result_symbol = PRAGMA_VCLOSE;
        return true;
    }

    while (true) {
        assert(scanner->lex_state.size > 0);
        lexer->log(lexer, "!!! Enter loop with lex state len %u, top %-6s, layout can open? %d, can close? %d, lookahead=%d",
            scanner->lex_state.size, lex_state_names[cur_lex_state(scanner)], valid_symbols[VOPEN], valid_symbols[VCLOSE], lexer->lookahead);

        LexState lst = cur_lex_state(scanner);

        // detect layout keyword via an expected extra vopen token before scanning
        // any input, to avoid dealing with lookaheads
        if (lst == LEX_STATE_NORMAL && valid_symbols[VOPEN]) {
            // --- withLayout -> enterLayout
            lexer->log(lexer, "!!! NORMAL & can emit vopen, switch to LAYOUT");
            array_push(&scanner->lex_state, LEX_STATE_LAYOUT);
            continue;
        }

        // TODO: to avoid the complexity of "#-}" lookahead,
        // hopefully pragma can be approximately parsed entirely by internal scanner
        // note that (f)pragma's whitespace eating behavior is slightly different
        if (lst == LEX_STATE_PRAGMA) {
            return false;
        }

        while (lexer->lookahead == ' ' || lexer->lookahead == '\f' ||
               lexer->lookahead == '\v' || lexer->lookahead == '\r') {
            skip(lexer);
        }
        lexer->mark_end(lexer);

        bool is_eof = lexer->eof(lexer);
        // we lookahead at most 2 chars that affects later column counting
        int32_t lookahead0 = lexer->lookahead;
        int32_t lookahead1 = 0;
        uint32_t column_lookahead = 0;

        if (lookahead0 == '\n') {
            if (lst == LEX_STATE_NORMAL) {
                lexer->log(lexer, "!!! NORMAL && peeked '\\n'");
                array_push(&scanner->lex_state, LEX_STATE_BOL);
                // the BOL state will revisit the '\n' char
                continue;
            } else if (lst == LEX_STATE_LAYOUT || lst == LEX_STATE_BOL) {
                lexer->log(lexer, "!!! %s && peeked '\\n'", lex_state_names[lst]);
                confirmLayout(scanner);
                skip(lexer);
                continue;
            }  // else fallthrough
        }

        if (lookahead0 == '-') {
            // comment can be added anywhere in the syntax tree
            advance(lexer);
            lookahead1 = lexer->lookahead;
            column_lookahead = 1;
            if (lookahead1 == '-') {
                advance(lexer);
                while (lexer->lookahead && lexer->lookahead != '\n') {
                    advance(lexer);
                }
                confirmLayout(scanner);
                lexer->mark_end(lexer);
                advance(lexer);
                lexer->result_symbol = COMMENT;
                return true;
            } else if (lookahead1 == '}') {
                // TODO: lex "-}" as an error token
                advance(lexer);
                lexer->mark_end(lexer);
                lexer->result_symbol = DUMMY;
                return true;
            }  // else fallthrough
        }

        if (lookahead0 == '{') {
            advance(lexer);
            lookahead1 = lexer->lookahead;
            column_lookahead = 1;
            if (lookahead1 == '-') {
                advance(lexer);
                column_lookahead = 2;

                // not a pragma -> a block comment
                if (lexer->lookahead != '#') {
                    nestedComment(lexer);
                    return true;
                } else if (lst == LEX_STATE_NORMAL) {
                    advance(lexer);
                    lexer->mark_end(lexer);
                    lexer->result_symbol = PRAGMA_OPEN;
                    array_push(&scanner->lex_state, LEX_STATE_PRAGMA);
                    return true;
                }  // else fallthrough
            }
        }

        // NORMAL/BOL/LAYOUT/EMPTY_LAYOUT
        if (lst == LEX_STATE_NORMAL && !is_eof) {
            // we need not update column_lookahead in this if block
            // because we never get to use it beyond this point

            // approximate Agda's behavior that attempt to closing a layout when meeting a parsing error
            // XXX: > 1 because we never wants to pop the outermost layout state
            if (!valid_symbols[VCLOSE] || scanner->open_layout.size <= 1) {
                return false;
            }

            if (column_lookahead == 0) {
                advance(lexer);
                lookahead1 = lexer->lookahead;
            } else {
                assert(column_lookahead == 1);
            }
            assert(lexer->lookahead == lookahead1);

            // approximate Agda's `close` behavior taking either a `vclose`,
            // or any other token that triggers a parsing error to pop a layout.
            // see the "close : error", or "parse-error(t)" rule in Haskell2010
            bool ok = should_close_layout(lookahead0, lexer, valid_symbols);
            if (ok) {
                lexer->log(
                    lexer,
                    "!!! NORMAL & closed a block seeing \"%c%c\" (# open layout=%d)",
                    lookahead0, lookahead1, scanner->open_layout.size);
                // assert(scanner->open_layout.size > 0);
                (void) array_pop(&scanner->open_layout);
                lexer->result_symbol = VCLOSE;
                return true;
            } else {
                return false;
            }
        }

        // taking epsilon-moves
        if (lst == LEX_STATE_EMPTY_LAYOUT) {
            lexer->log(lexer, "!!! EMPTY_LAYOUT");
            // --- emptyLayout
            (void) array_pop(&scanner->lex_state);
            array_push(&scanner->lex_state, LEX_STATE_BOL);
            lexer->result_symbol = VCLOSE;
            return true;
        }

        if (lst == LEX_STATE_LAYOUT) {
            // the layout state is unexpected; we simulate an error recovery step by undo the transition
            // XXX: not sure if this is correct
            if (!valid_symbols[VOPEN]) {
                lexer->log(lexer, "!!! LAYOUT but cannot emit a vopen here; popping out state");
                (void) array_pop(&scanner->lex_state);
                continue;
            }

            lexer->log(lexer, "!!! LAYOUT, newLayoutBlock: prev layout size %u", scanner->open_layout.size);
            // --- endWith newLayoutBlock
            //   1. popLexState
            (void) array_pop(&scanner->lex_state);

            //   2. newLayoutBlock
            //   2-1. popPendingLayout
            bool pendingIsConfirmed = scanner->cur_layout_confirmed;
            scanner->cur_layout_confirmed = false;

            //   2-2. confirmedLayoutColumn
            uint32_t prevOffs = 0;
            for (uint32_t i = scanner->open_layout.size; i--; ) {
                if (scanner->open_layout.contents[i] & LAYOUT_CONFIRMED_FLAG) {
                    prevOffs = scanner->open_layout.contents[i] ^ LAYOUT_CONFIRMED_FLAG;
                    break;
                }
            }
            lexer->log(lexer, "!!! >> pendingConf? %d, prevOffs = %d", pendingIsConfirmed, prevOffs);

            //   2-3. if prevOffs >= offset, then pushLexState, else (confirm top blocks + add layout block)
            uint32_t offs = lexer_get_column(lexer) - column_lookahead;
            lexer->log(lexer, "!!! >> nowOffs = %d", offs);

            if (prevOffs >= offs) {
                array_push(&scanner->lex_state, LEX_STATE_EMPTY_LAYOUT);
            } else {
                if (pendingIsConfirmed) {
                    // confirmTentativeBlocks (Just offs)
                    confirmTentativeBlocks(scanner, offs);
                }

                lexer->log(lexer, "!!! >> push open_layout (%d conf=%d)", offs, pendingIsConfirmed);
                array_push(&scanner->open_layout, offs | (pendingIsConfirmed ? LAYOUT_CONFIRMED_FLAG : 0));
            }

            //   2-4. emit vopen
            lexer->result_symbol = VOPEN;
            return true;
        }

        if (is_eof) {
            // --- popBlock: close all remaining open layouts
            // the original lexer leaves this job to the parser through error recovery
            lexer->log(lexer, "!!! EOF with %d open layout", scanner->open_layout.size);
            if (scanner->open_layout.size > 0) {
                (void) array_pop(&scanner->open_layout);
                lexer->result_symbol = VCLOSE;
                return true;
            } else if (lst == LEX_STATE_NORMAL) {
                // FIXME: emit a dummy token
                return false;
            }
        }

        if (lst == LEX_STATE_BOL) {
            // --- offsideRule: getOffside of the first token on this line
            uint32_t x = lexer_get_column(lexer) - column_lookahead;
            lexer->log(lexer, "!!! BOL scanner->open_layout.size: %d", scanner->open_layout.size);
            uint32_t n = scanner->open_layout.size == 0 ? 0 : (*array_back(&scanner->open_layout) & INT32_MAX);
            lexer->log(lexer, "!!! BOL offsideRule: curr %d vs. prev %d", x, n);

            if (x < n) {
                assert(scanner->open_layout.size > 0);
                // --- popBlock
                (void) array_pop(&scanner->open_layout);
                lexer->result_symbol = VCLOSE;
                return true;
            } else {
                (void) array_pop(&scanner->lex_state);
                if (x == n) {
                    lexer->result_symbol = VSEMI;
                    return true;
                } else {
                    // x > n; this branch may be problematic since it does not emit a token and reenters with an unknown lex state
                    if (column_lookahead != 0) return false;
                    continue;
                }
            }
        }

        // the above should have handled all lex states
        assert(false);
    }

    return false;
}

unsigned tree_sitter_agda_external_scanner_serialize(void *payload,
                                                     char *buffer) {
    Scanner *scanner = (Scanner *)payload;
    assert(scanner->lex_state.size <= UINT32_MAX / array_elem_size(&scanner->lex_state));
    uint32_t state_size = array_elem_size(&scanner->lex_state) * scanner->lex_state.size;
    assert(scanner->open_layout.size <= UINT32_MAX / array_elem_size(&scanner->open_layout));
    uint32_t layout_size = array_elem_size(&scanner->open_layout) * scanner->open_layout.size;

    uint32_t total_size = 4 + 4 + state_size + layout_size + 1;
    if (total_size <= state_size || total_size <= layout_size ||
        total_size > TREE_SITTER_SERIALIZATION_BUFFER_SIZE) {
        return 0;
    }

    uint32_t len = 0;

    memcpy(buffer + len, &scanner->lex_state.size, 4);
    len += 4;
    memcpy(buffer + len, &scanner->open_layout.size, 4);
    len += 4;
    memcpy(buffer + len, scanner->lex_state.contents, state_size);
    len += state_size;
    memcpy(buffer + len, scanner->open_layout.contents, layout_size);
    len += layout_size;

    buffer[len] = scanner->cur_layout_confirmed;
    len += 1;

    assert(len == total_size);
    return len;
}

static void init_state(Scanner *scanner) {
    array_clear(&scanner->lex_state);
    array_push(&scanner->lex_state, LEX_STATE_NORMAL);
    array_push(&scanner->lex_state, LEX_STATE_LAYOUT);
    array_clear(&scanner->open_layout);
    scanner->cur_layout_confirmed = true;
}

void tree_sitter_agda_external_scanner_deserialize(void *payload,
                                                   const char *buffer,
                                                   unsigned length) {
    Scanner *scanner = (Scanner *)payload;
    if (length == 0) {
        init_state(scanner);
    } else {
        uint32_t state_cnt;
        uint32_t layout_cnt;

        uint32_t len = 0;
        memcpy(&state_cnt, buffer + len, 4);
        assert(state_cnt <= UINT32_MAX / array_elem_size(&scanner->lex_state));
        len += 4;
        memcpy(&layout_cnt, buffer + len, 4);
        assert(layout_cnt <= UINT32_MAX / array_elem_size(&scanner->open_layout));
        len += 4;

        array_clear(&scanner->lex_state);
        array_extend(&scanner->lex_state, state_cnt, (LexState*)(buffer + len));
        len += array_elem_size(&scanner->lex_state) * state_cnt;

        array_clear(&scanner->open_layout);
        array_extend(&scanner->open_layout, layout_cnt, (uint32_t*)(buffer + len));
        len += array_elem_size(&scanner->open_layout) * layout_cnt;

        scanner->cur_layout_confirmed = !!buffer[len];
        len += 1;

        assert(length == len);
    }
}

void *tree_sitter_agda_external_scanner_create() {
    Scanner *scanner = ts_calloc(1, sizeof(Scanner));
    init_state(scanner);
    return scanner;
}

void tree_sitter_agda_external_scanner_destroy(void *payload) {
    Scanner *scanner = (Scanner *)payload;
    array_delete(&scanner->lex_state);
    array_delete(&scanner->open_layout);
    ts_free(scanner);
}
