/// <reference types="tree-sitter-cli/dsl" />
// @ts-check

const BRACE1 = [['{', '}']];
const BRACE2 = [['{{', '}}'], ['⦃', '⦄']];
// const BRACES = [...BRACE1, ...BRACE2];
const IDIOM = [['(|', '|)'], ['⦇', '⦈']];
const PAREN = [['(', ')']];

// numbers and literals
const integer = /-?([0-9]+(_[0-9]+)*|0x[0-9A-Fa-f]+(_[0-9A-Fa-f]+)*|0b[01]+(_[01]+)*)/;
const float = /-?[0-9]+(\.[0-9]+)?([eE][-+]?[0-9]+)?/;

const { char, string } = (() => {
  const text = /[^"\\]*/;
  const stringGap = /\\(&|[ \f\v\n\t\r]+\\)/;
  const controlChars =
    /\\([abfnrtv\\'"]|\^[@-_]|NUL|SOH|STX|ETX|EOT|ENQ|ACK|BEL|BS|HT|LF|VT|FF|CR|SO|SI|DLE|DC[1-4]|NAK|SYN|ETB|CAN|EM|SUB|ESC|FS|GS|RS|US|SP|DEL)/;

  const dec = /\\[0-9]{1,7}/;
  const oct = /\\o[0-7]{1,7}/;
  const hex = /\\x[0-9A-Fa-f]{1,6}/;

  return {
    char: token(seq(
      "'",
      repeat(stringGap),
      choice(/[^'\\]/, controlChars, dec, oct, hex),
      repeat(stringGap),
      "'",
    )),
    string: token(seq(
      '"',
      text,
      repeat(choice(
        seq(choice(stringGap, controlChars), text),
        seq(dec, optional(seq(/[^"\\0-9]/, text))),
        seq(oct, optional(seq(/[^"\\0-7]/, text))),
        seq(hex, optional(seq(/[^"\\0-9A-Fa-f]/, text))))),
      '"',
    )),
  };
})();

module.exports = grammar({
  name: 'agda',

  word: $ => $._id,

  extras: $ => [
    $.comment,
    /[ \n\f\v\r]/,
  ],

  reserved: {
    global: () => [],
    pragma: () => ['{-#', '#-}'],
  },

  externals: $ => [
    $._dummy,
    $.comment,
    $._vsemi,
    $._vopen,
    $._vclose,
    $._pragma_open,
    $._pragma_vclose,

    // tokens that need lookahead for deciding whether to closing a layout
    ':',
    ';',
    '=',
    'in',
    'where',
    'module',
    'rewrite',
    'with',
    'using',
  ],

  supertypes: $ => [
    $._declaration,
    $._literal,
  ],

  rules: {
    source_file: $ => seq(
      $._vopen,
      // TopDeclarations
      optional($._declarations1),
      // maybe_vclose
      optional($._vclose),
    ),

    _semi: $ => choice(';', $._vsemi),

    // //////////////////////////////////////////////////////////////////////
    // Constants
    // //////////////////////////////////////////////////////////////////////

    _FORALL: _ => choice('forall', '∀'),
    _ARROW: _ => choice('->', '→'),
    _LAMBDA: _ => choice('\\', 'λ'),
    _ELLIPSIS: _ => choice('...', '…'),

    // //////////////////////////////////////////////////////////////////////
    // Names
    // //////////////////////////////////////////////////////////////////////

    // identifier: http://wiki.portal.chalmers.se/agda/pmwiki.php?n=ReferenceManual.Names
    _id: _ => /([^\s\\.\"\(\)\{\}@\'\\_]|\\[^\sa-zA-Z]|_[^\s;\.\"\(\)\{\}@])[^\s;\.\"\(\)\{\}@]*/,
    id: $ => $._id,

    // SpaceIds
    _ids: $ => repeat1($.id),

    // MaybeDottedId, ArgIds, ModalArgIds: see "Declaration: Field"

    // Attribute
    attribute: $ => seq('@', choice('rewrite', $._expr_or_attr)),
    // Attributes1, Attributes = repeat(...)
    attributes: $ => repeat1($.attribute),

    // QId / ModuleName
    // qualified identifier: http://wiki.portal.chalmers.se/agda/pmwiki.php?n=ReferenceManual.Names
    _qid: $ => prec.left(
      choice(
        // eslint-disable-next-line max-len
        alias(/(([^\s;\.\"\(\)\{\}@\'\\_]|\\[^\sa-zA-Z]|_[^\s;\.\"\(\)\{\}@])[^\s;\.\"\(\)\{\}@]*\.)*([^\s;\.\"\(\)\{\}@\'\\_]|\\[^\sa-zA-Z]|_[^\s;\.\"\(\)\{\}@])[^\s;\.\"\(\)\{\}@]*/, $.qid),
        alias($.id, $.qid),
      ),
    ),

    // BId
    bid: $ => alias(choice('_', $.id), 'bid'),
    _space_bids: $ => repeat1($.bid),

    // CommaBIds / CommaBIdAndAbsurds
    _binding_ids_and_absurds: $ => prec(-1, choice(
      $._application,
      seq($._qid, '=', $._qid),
      seq($._qid, '=', '_'),
      seq('_', '=', $._qid),
      seq('_', '=', '_'),
    )),

    // //////////////////////////////////////////////////////////////////////
    // Top-level Declarations
    // //////////////////////////////////////////////////////////////////////

    // Declarations0
    // indented, 0 or more declarations
    _declarations: $ => layout($, $._declarations1),
    _declarations0: $ => layout($, optional($._declarations1)),
    _declarations1: $ => seq(
      $._declaration,
      optional(choice(
        seq($._semi, $._declarations1),
        $._vsemi,
      )),
    ),

    // Declaration
    _declaration: $ => choice(
      $.fields,
      $.function,
      $.data,
      $.data_signature,
      $.record,
      $.record_signature,
      $.infix,
      $.generalize,
      $.mutual,
      $.abstract,
      $.private,
      $.instance,
      $.macro,
      $.postulate,
      $.primitive,
      $.import,
      $.open,
      $.module_macro,
      $.module,
      $.pragma,
      $.syntax_,
      $.pattern,
      $.unquote_decl,
      $.constructor,
      $.opaque,
      $.unfolding,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Field
    // //////////////////////////////////////////////////////////////////////

    // Fields
    fields: $ => seq(
      'field',
      optional($._arg_type_signatures_or_empty),
    ),

    // MaybeDottedId
    _maybe_dotted_id: $ => maybeDotted(alias($.id, $.field_name)),
    _maybe_dotted_ids: $ => repeat1($._maybe_dotted_id),

    // ArgIds
    _arg_ids: $ => repeat1($._arg_id),
    _arg_id: $ => choice(
      $._maybe_dotted_id,

      brace($._maybe_dotted_ids),
      brace_double($._maybe_dotted_ids),

      seq('.', brace($._ids)),
      seq('.', brace_double($._ids)),

      seq('..', brace($._ids)),
      seq('..', brace_double($._ids)),
    ),

    // ModalArgIds
    _modal_arg_ids: $ => seq(repeat($.attribute), $._arg_ids),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Functions
    // //////////////////////////////////////////////////////////////////////

    // We are splitting FunClause into 2 cases:
    //  *. function declaration (':')
    //  *. function definitions ('=')
    // Doing so we can mark the LHS of a function declaration as 'function_name'

    // FunClause
    function: $ => choice(
      seq(
        optional($.attributes),
        alias($.lhs_decl, $.lhs),
        alias(optional($.rhs_decl), $.rhs),
        optional($.where),
      ),
      seq(
        optional($.attributes),
        alias($.lhs_defn, $.lhs),
        alias(optional($.rhs_defn), $.rhs),
        optional($.where),
      ),
    ),

    // LHS
    lhs_decl: $ => seq(
      alias($._expr1, $.function_name),
      optional($._whs),
    ),
    lhs_defn: $ => prec(1, seq(
      $._expr1,
      optional($._whs),
    )),

    // RHS
    rhs_decl: $ => seq(':', $.expr),
    rhs_defn: $ => seq('=', $.expr),

    // WHS
    _whs: $ => repeat1(choice(
      $.rewrite_equations,
      $.with_expressions,
    )),

    with_expressions: $ => seq('with', alias($._with_exprs, $.expr)),
    rewrite_equations: $ => seq(choice('rewrite', 'using'), $._expr1),

    // WhereClause
    where: $ => seq(
      optional(seq(
        'module',
        $.bid,
      )),
      'where',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Data
    // //////////////////////////////////////////////////////////////////////

    _data_name: $ => alias($.id, $.data_name),

    data: $ => seq(
      'data',
      $._data_name,
      optional($._typed_untyped_bindings),
      optional(seq(':', $.expr)),
      'where',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Data Signature
    // //////////////////////////////////////////////////////////////////////

    // DataSig
    data_signature: $ => seq(
      'data',
      $._data_name,
      optional($._typed_untyped_bindings),
      ':',
      $.expr,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Record
    // //////////////////////////////////////////////////////////////////////

    // Record
    record: $ => seq(
      'record',
      alias($._expr3_no_curly, $.record_name),
      optional($._typed_untyped_bindings),
      optional(seq(':', $.expr)),
      'where',
      $.record_declarations_block,
    ),

    // RecordDeclarations
    record_declarations_block: $ => layout($,
      choice(
        optional($._record_directives),
        seq(optional($._record_directives), $._semi, $._declarations1),
        $._declarations1,
      ),
    ),

    // RecordDirectives
    _record_directives: $ => seq(
      optional(seq(optional($._record_directives), $._semi)),
      $._record_directive,
    ),

    // RecordDirective
    _record_directive: $ => choice(
      $.record_constructor,
      $.record_constructor_instance,
      $.record_induction,
      $.record_eta,
      $.record_pattern_matching,
    ),

    // RecordConstructorName/RecordConstructorName
    record_constructor: $ => seq('constructor', $.id),

    // Declaration of record constructor name.
    record_constructor_instance: $ => seq(
      'instance',
      layout($, $.record_constructor),
    ),

    // RecordEta
    record_eta: _ => choice(
      'eta-equality',
      'no-eta-equality',
    ),

    // RecordPatternMatching
    record_pattern_matching: _ => 'pattern',
    // RecordInduction
    record_induction: _ => choice('inductive', 'coinductive'),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Record Signature
    // //////////////////////////////////////////////////////////////////////

    // RecordSig
    record_signature: $ => seq(
      'record',
      alias($._expr3_no_curly, $.record_name),
      optional($._typed_untyped_bindings),
      ':',
      $.expr,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Infix
    // //////////////////////////////////////////////////////////////////////

    infix: $ => seq(
      choice('infix', 'infixl', 'infixr'),
      $._numeral_literal,
      $._space_bids,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Generalize
    // //////////////////////////////////////////////////////////////////////

    generalize: $ => seq(
      'variable',
      layout($, optional($._generalize_block)),
    ),

    _generalize_block: $ => seq(
      repeat(seq($._generalize_signature, $._semi)),
      $._generalize_signature),

    // shares the block with "Declaration: Field"
    _generalize_signature: $ => alias($._modal_arg_type_sigs, $.signature),
    // ModalArgTypeSigs
    _modal_arg_type_sigs: $ => seq($._modal_arg_ids, ':', $.expr),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Mutual
    // //////////////////////////////////////////////////////////////////////

    mutual: $ => seq(
      optional('interleaved'), 'mutual',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Abstract
    // //////////////////////////////////////////////////////////////////////

    abstract: $ => seq(
      'abstract',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Private
    // //////////////////////////////////////////////////////////////////////

    private: $ => seq(
      'private',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Instance
    // //////////////////////////////////////////////////////////////////////

    instance: $ => seq(
      'instance',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Macro
    // //////////////////////////////////////////////////////////////////////

    macro: $ => seq(
      'macro',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Postulate
    // //////////////////////////////////////////////////////////////////////

    postulate: $ => seq(
      'postulate',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Primitive
    // //////////////////////////////////////////////////////////////////////

    primitive: $ => seq(
      'primitive',
      $.type_signature,
    ),

    // compat only for ArgTypeSignaturesOrEmpty
    type_signature: $ => layout(
      $,
      // ArgTypeSignatures0
      optional(sepR($._semi, $._arg_type_sigs))),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Import
    // //////////////////////////////////////////////////////////////////////

    import: $ => seq(
      optional(alias('open', $.open)),
      'import',
      $.module_name,
      optional($._application3),
      optional($._import_directives),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Open
    // //////////////////////////////////////////////////////////////////////

    open: $ => seq('open', $.module_name, choice(
      seq(
        // OpenArgs
        optional($._application3),
        optional($._import_directives),
      ),
      seq(
        // OpenArgs (i.e. Expr3Curly) conflicts with "{{ ... }}"
        prec(1, brace_double($._ELLIPSIS)),
        optional($._import_directives),
      ),
    )),

    // ModuleName
    module_name: $ => $._qid,

    // ImportDirectives and shit
    _import_directives: $ => repeat1($.import_directive),
    import_directive: $ => choice(
      'public',
      seq('using', '(', optional($._comma_import_names), ')'),
      seq('hiding', '(', optional($._comma_import_names), ')'),
      seq('renaming', '(', optional(sepR(';', $.renaming)), ')'),
    ),

    // CommaImportNames
    _comma_import_names: $ => sepR(';', $._import_name),

    // Renaming
    renaming: $ => seq(
      optional('module'),
      $.id,
      'to',
      $._renaming_target,
    ),

    // RenamingTarget
    _renaming_target: $ => choice(
      $.id,
      seq(
        choice('infix', 'infixl', 'infixr'),
        $._numeral_literal,
        $.id,
      ),
    ),

    // ImportName
    _import_name: $ => seq(
      optional('module'), $.id,
    ),


    // //////////////////////////////////////////////////////////////////////
    // Declaration: Module Macro
    // //////////////////////////////////////////////////////////////////////

    // ModuleMacro
    module_macro: $ => seq(
      choice(
        seq('module', alias($._qid, $.module_name)),
        seq('open', 'module', alias($.id, $.module_name)),
      ),
      optional($._typed_untyped_bindings),
      '=',
      $.module_application,
      repeat($.import_directive),
    ),

    // ModuleApplication
    module_application: $ => seq(
      $.module_name,
      choice(
        prec(1, brace_double($._ELLIPSIS)),
        // OpenArgs
        optional($._application3),
      ),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Module
    // //////////////////////////////////////////////////////////////////////

    // Module
    module: $ => seq(
      'module',
      alias(choice($._qid, '_'), $.module_name),
      optional($._typed_untyped_bindings),
      'where',
      $._declarations0,
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Pragma
    // //////////////////////////////////////////////////////////////////////

    _pragma_part:  $ => choice(reserved('pragma', $._id), /[^ \t\n\f\v\r"]+/),
    _fpragma_part: $ => choice(reserved('pragma', $._id), /[^ \t\n\f\v\r]+/),

    _fpragma: $ => repeat1(choice(
      $._fpragma_part,
      seq('{-#', optional($._fpragma), '#-}'),
    )),

    // Pragma / DeclarationPragma
    pragma: $ => seq(
      alias($._pragma_open, '{-#'),
      choice(
        // accepts PragmaStrings
        seq(
          choice('OPTIONS', 'IMPOSSIBLE'),
          repeat($._pragma_part)),

        // accepts (string/REWRITE), PragmaQName
        seq('BUILTIN',
          choice('REWRITE', $._pragma_part),
          repeat($._pragma_part)),

        // accepts PragmaQNames
        seq('REWRITE', repeat($._pragma_part)),

        // accepts PragmaQName
        seq(
          choice('STATIC', 'INLINE', 'NOINLINE', 'NOT_PROJECTION_LIKE',
            'INJECTIVE', 'INJECTIVE_FOR_INFERENCE', 'ETA'),
          $._pragma_part),

        // accepts string, PragmaStrings
        seq('DISPLAY', repeat1($._pragma_part)),

        // accepts PragmaQNames1
        seq(
          choice('OVERLAPPABLE', 'OVERLAPPING', 'OVERLAPS', 'INCOHERENT'),
          repeat1($._pragma_part)),

        // accepts PragmaName
        seq('MEASURE', $._pragma_part),

        // accepts nothing else
        'ETA_EQUALITY',
        'NO_TERMINATION_CHECK',
        'NON_TERMINATING',
        'TERMINATING',
        'NON_COVERING',
        'CATCHALL',
        'NO_POSITIVITY_CHECK',
        'NO_UNIVERSE_CHECK',

        // PragmaName, Polarities
        seq('POLARITY', $._pragma_part, repeat($._pragma_part)),

        // PragmaQName, literal
        seq('WARNING_ON_USAGE', $._pragma_part, $.string),
        seq('WARNING_ON_IMPORT', $.string),

        // foreign pragmas
        seq('COMPILE', $._fpragma_part, $._fpragma_part, repeat1($._fpragma_part)),
        seq('FOREIGN',
          field('backend', $._fpragma_part),
          field('code', $._fpragma),
        ),
      ),
      '#-}',
      $._pragma_vclose,
    ),

    // CatchallPragma
    catchall_pragma: _ => seq('{-#', 'CATCHALL', '#-}'),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Syntax
    // //////////////////////////////////////////////////////////////////////

    // FIXME: cannot name this node "syntax" due to a bug
    // https://github.com/tree-sitter/tree-sitter/issues/6263
    syntax_: $ => seq(
      'syntax',
      $.id,
      $.hole_names,
      '=',
      // SimpleIds
      repeat1($.id),
    ),

    // HoleNames
    hole_names: $ => repeat1($.hole_name),
    hole_name: $ => choice(
      $._simple_top_hole,
      brace($._simple_hole),
      brace_double($._simple_hole),
      brace($.id, '=', $._simple_hole),
      brace_double($.id, '=', $._simple_hole),
    ),

    // SimpleTopHole
    _simple_top_hole: $ => choice(
      $.id,
      paren($._LAMBDA, $.bid, $._ARROW, $.id),
    ),

    // SimpleHole
    _simple_hole: $ => choice(
      $.id,
      seq($._LAMBDA, $.bid, $._ARROW, $.id),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Pattern Synonym
    // //////////////////////////////////////////////////////////////////////

    // PatternSyn
    pattern: $ => seq(
      'pattern',
      $.id,
      optional($._domain_free_bindings), // PatternSynArgs
      '=',
      $.expr,
    ),

    // TODO: repeat1(DomainFreeBindingAbsurd)
    _domain_free_bindings: $ => $._lambda_bindings,

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Unquoting declarations
    // //////////////////////////////////////////////////////////////////////

    // UnquoteDecl
    unquote_decl: $ => choice(
      seq('unquoteDecl', '=', $.expr),
      seq('unquoteDecl', $._ids, '=', $.expr),
      seq('unquoteDef', $._ids, '=', $.expr),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Constructor
    // //////////////////////////////////////////////////////////////////////

    constructor: $ => seq('data', '_', 'where', $._declarations0),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Opaque
    // //////////////////////////////////////////////////////////////////////

    // Opaque
    opaque: $ => seq('opaque', $._declarations0),

    // //////////////////////////////////////////////////////////////////////
    // Declaration: Unfolding
    // //////////////////////////////////////////////////////////////////////

    // Unfolding
    unfolding: $ => seq('unfolding', repeat($._qid)),

    // //////////////////////////////////////////////////////////////////////
    // Expressions (terms and types)
    // //////////////////////////////////////////////////////////////////////

    // Expr
    expr: $ => choice(
      seq($._tele_arrow, $.expr),
      seq(optional($.attributes), $._application3, $._ARROW, $.expr),
      prec(-1, $._expr1), // lowest precedence
    ),

    // Expr1 / UnnamedWithExprs
    _expr1: $ => choice(
      seq($._application3, '|', $._expr1),
      $._application,
    ),

    // WithExprs
    _with_exprs: $ => seq(
      $._application3,
      optional(seq('in', $.id)),
      optional(seq('|', $._with_exprs)),
    ),

    // Application / BIdsWithHiding
    _application: $ => choice(
      $._expr2,
      seq($.atom, $._application),
    ),

    // Expr2
    _expr2: $ => choice(
      $.lambda,
      alias($.lambda_extended_or_absurd, $.lambda),
      $.forall,
      $.let,
      $.atom,
      seq('tactic', $._application3),
      $.do,
    ),

    // Application3 / OpenArgs (=optional)
    _application3: $ => seq($.atom, optional($._application3)),

    // Expr3
    atom: $ => choice(
      $._expr3_curly,
      $._expr3_no_curly,
    ),

    _expr3_curly: $ => choice(
      brace(optional($._expr4)),
      brace_double(optional($._expr4)),
    ),

    _expr3_no_curly: $ => choice(
      // TODO: question mark '?'
      '_',
      'Prop',
      $.SetN,
      'quote',
      'quoteTerm',
      'unquote',
      $.PropN,
      idiom(alias($._expr1, $.expr)),
      '(|)',
      seq('(', ')'),
      seq($.id, '@', $.atom),
      seq('.', $.atom),
      seq('..', $.atom),
      $.record_assignments,
      alias($.field_assignments, $.record_assignments),
      $._ELLIPSIS,
      $._expr_or_attr,
    ),

    // ForallBindings
    forall: $ => seq($._FORALL, $._typed_untyped_bindings, $._ARROW, $.expr),

    let: $ => prec.right(seq(
      'let',
      $._declarations,
      // LetBody
      optional(seq('in', $.expr)),
    )),

    lambda: $ => seq(
      $._LAMBDA,
      // LamBindings
      $._lambda_bindings, $._ARROW,
      $.expr,
    ),

    // LamBinds / AbsurdLamBindings / LamBindsAbsurd
    _lambda_bindings: $ => seq(
      repeat($._typed_untyped_binding),
      $._lambda_bindings_last,
    ),

    _lambda_bindings_last: $ => choice(
      $._typed_untyped_binding,
      paren(), brace(), brace_double(),
    ),

    // ExtendedOrAbsurdLam
    lambda_extended_or_absurd: $ => seq(
      $._LAMBDA,
      optional($.attributes),
      choice(
        // { LamClauses }
        brace($._lambda_clauses),
        seq('where', layout($, $._lambda_where_clauses)),
        // AbsurdLamBindings
        $._lambda_bindings,
      ),
    ),

    // LamWhereClauses
    // bunch of `$._lambda_clause_maybe_absurd` sep by ';'
    _lambda_where_clauses: $ => seq(
      repeat(seq($._lambda_clause_maybe_absurd, $._semi)),
      $._lambda_clause_maybe_absurd,
    ),

    // LamClauses, LamWhereClauses except for a single absurd clause
    _lambda_clauses: $ => choice(
      $.lambda_clause,
      seq(
        $._lambda_clause_maybe_absurd, $._semi,
        $._lambda_where_clauses,
      ),
    ),

    // LamClause
    _lambda_clause_maybe_absurd: $ => choice(
      $.lambda_clause_absurd,
      $.lambda_clause,
    ),

    // AbsurdLamClause
    lambda_clause_absurd: $ => seq(
      optional($.catchall_pragma),
      $._application,
    ),

    // NonAbsurdLamClause
    lambda_clause: $ => seq(
      optional($.catchall_pragma),
      optional($._application3), // Application3PossiblyEmpty
      $._ARROW,
      $.expr,
    ),

    do: $ => seq('do',
      layout($, $._do_stmts),
    ),

    // DoStmts
    _do_stmts: $ => seq(
      $._do_stmt,
      optional(
        choice($._vsemi, seq($._semi, $._do_stmts)))),

    // DoStmt
    _do_stmt: $ => seq(
      alias($.expr, $.stmt),
      optional($.do_where),
    ),

    // DoWhere
    do_where: $ => seq(
      'where',
      layout($, $._lambda_where_clauses),
    ),

    // RecordAssignments
    record_assignments: $ => seq(
      'record',
      brace(optional($._record_assignments)),
    ),

    field_assignments: $ => seq(
      'record',
      $._expr3_no_curly,
      brace(optional($._field_assignments)),
    ),

    // RecordAssignments1
    _record_assignments: $ => seq(
      repeat(seq($._record_assignment, ';')),
      $._record_assignment,
    ),


    // FieldAssignments1
    _field_assignments: $ => seq(
      repeat(seq($.field_assignment, ';')),
      $.field_assignment,
    ),

    // RecordAssignment
    _record_assignment: $ => choice(
      $.field_assignment,
      $.module_assignment,
    ),

    // FieldAssignment
    field_assignment: $ => seq(
      alias($.id, $.field_name),
      '=',
      $.expr,
    ),

    // ModuleAssignment
    module_assignment: $ => seq(
      $.module_name,
      optional($._application3),
      optional($._import_directives),
    ),

    _expr4: $ => choice(
      seq($._expr1, '=', $.expr),
      $.expr,
    ),

    // ExprOrAttr
    _expr_or_attr: $ => choice(
      $._literal,
      $._qid,
      paren($._expr4),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Bindings
    // //////////////////////////////////////////////////////////////////////

    _tele_arrow: $ => seq($._typed_bindings, $._ARROW),

    // TypedBinding
    _typed_bindings: $ => repeat1($.typed_binding),
    typed_binding: $ => choice(
      paren($.open),
      paren('let', $._declarations),

      maybeDotted(choice(
        // ( TBindWithHiding )
        paren($._application, ':', $.expr),
        // { TBind }
        brace($._binding_ids_and_absurds, ':', $.expr),
        // {{ TBind }}
        brace_double($._binding_ids_and_absurds, ':', $.expr),
      )),

      maybeDotted(choice(
        // ( ModalTBindWithHiding )
        paren($.attributes, $._application, ':', $.expr),
        // { ModalTBind }
        brace($.attributes, $._binding_ids_and_absurds, ':', $.expr),
        // {{ ModalTBind }}
        brace_double($.attributes, $._binding_ids_and_absurds, ':', $.expr),
      )),
    ),

    // TypedUntypedBindings1
    _typed_untyped_bindings: $ => repeat1($._typed_untyped_binding),
    _typed_untyped_binding: $ => choice(
      $.untyped_binding,
      $.typed_binding,
    ),

    // DomainFreeBinding / DomainFreeBindingAbsurd
    untyped_binding: $ => choice( // 21 variants in 7 groups
      // no paren
      maybeDotted(seq(
        $.bid,
        // MaybeAsPattern
        optional(seq('@', $.atom)),
      )),

      // just paren
      paren($._application),
      brace($._binding_ids_and_absurds),
      brace_double($._binding_ids_and_absurds),

      // 2 groups
      seq(choice('.', '..'), paren($._binding_ids_and_absurds)),
      seq(choice('.', '..'), brace($._binding_ids_and_absurds)),
      seq(choice('.', '..'), brace_double($._binding_ids_and_absurds)),

      // 3 groups
      maybeDotted(choice(
        paren($.attributes, $._binding_ids_and_absurds),
        brace($.attributes, $._binding_ids_and_absurds),
        brace_double($.attributes, $._binding_ids_and_absurds),
      )),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Sequences of Declarations
    // //////////////////////////////////////////////////////////////////////

    // ArgTypeSignaturesOrEmpty
    _arg_type_signatures_or_empty: $ => layout(
      $,
      // ArgTypeSignatures0
      optional($._arg_type_signatures1)),

    // ArgTypeSignatures
    _arg_type_signatures: $ => layout($, $._arg_type_signatures1),
    // ArgTypeSignatures1
    _arg_type_signatures1: $ => sepR($._semi, alias($._arg_type_sigs, $.signature)),
    // ArgTypeSigs
    _arg_type_sigs: $ => choice(
      seq(
        optional('overlap'),
        $._modal_arg_ids,
        ':',
        $.expr,
      ),
      seq(
        'instance',
        $._arg_type_signatures,
      ),
    ),

    // //////////////////////////////////////////////////////////////////////
    // Literals
    // //////////////////////////////////////////////////////////////////////

    // -- Literals
    // <0,code> \'             { litChar }
    // <0,code,pragma_> \"     { litString }
    // <0,code> @integer       { literal LitNat }
    // <0,code> @float         { literal LitFloat }
    integer: _ => integer,
    float: _ => token(choice(integer, float)),
    char: _ => char,
    string: _ => string,
    _literal: $ => choice(
      $.integer,
      $.char,
      $.string,
    ),

    // prioritize an integer for nicer node name
    _numeral_literal: $ => choice($.integer, $.float),

    // setN
    SetN: $ => prec.right(2, seq('Set', optional($.atom))),


    // //////////////////////////////////////////////////////////////////////
    // Unimplemented
    // //////////////////////////////////////////////////////////////////////


    // propN
    PropN: _ => 'propN',

  },
});


// //////////////////////////////////////////////////////////////////////
// Generic combinators
// //////////////////////////////////////////////////////////////////////

/**
 * Creates a rule to match one or more of the rules separated by `sep`.
 *
 * @param {RuleOrLiteral} sep
 *
 * @param {RuleOrLiteral} rule
 *
 * @returns {SeqRule}
 */
function sepR(sep, rule) {
  return seq(rule, repeat(seq(sep, rule)));
}

/**
 * Creates a rule that encloses rules with a layout.
 *
 * @param {GrammarSymbols<any>} $
 *
 * @param {RuleOrLiteral[]} rule
 *
 * @returns {SeqRule}
 */
function layout($, ...rule) {
  return seq(
    $._vopen,
    ...rule,
    $._vclose,
  );
}

// //////////////////////////////////////////////////////////////////////
// Language-specific combinators
// //////////////////////////////////////////////////////////////////////

/**
 * Creates a rule that matches a rule with a dot or two dots in front.
 *
 * @param {RuleOrLiteral} rule
 *
 * @returns {ChoiceRule}
 */
function maybeDotted(rule) {
  return choice(
    rule, // Relevant
    seq('.', rule), // Irrelevant
    seq('..', rule), // NonStrict
  );
}

/**
 * Flattens an array of arrays.
 *
 * @param {Array<Array<Array<string>>>} arrOfArrs
 *
 * @returns {Array<Array<string>>}
 */
function flatten(arrOfArrs) {
  return arrOfArrs.reduce((res, arr) => [...res, ...arr], []);
}

/**
 * A callback function that takes a left and right string and returns a rule.
 *
 * @callback encloseWithCallback
 * @param {string} left
 * @param {string} right
 * @returns {RuleOrLiteral}
 * @see encloseWith
 * @see enclose
 */

/**
 * Creates a rule that matches a sequence of rules enclosed by a pair of strings.
 *
 * @param {encloseWithCallback} fn
 *
 * @param {Array<Array<Array<string>>>} pairs
 *
 * @returns {ChoiceRule}
 */
function encloseWith(fn, ...pairs) {
  return choice(...flatten(pairs).map(([left, right]) => fn(left, right)));
}

/**
 *
 * @param {RuleOrLiteral} expr
 *
 * @param {Array<Array<Array<string>>>} pairs
 *
 * @returns {ChoiceRule}
 */
function enclose(expr, ...pairs) {
  return encloseWith((left, right) => seq(left, expr, right), ...pairs);
}

/**
 * Creates a rule that matches a sequence of rules enclosed by `(` and `)`.
 *
 * @param {RuleOrLiteral[]} rules
 *
 * @returns {ChoiceRule}
 */
function paren(...rules) {
  return enclose(seq(...rules), PAREN);
}

/**
 * Creates a rule that matches a sequence of rules enclosed by `{` and `}`.
 *
 * @param {RuleOrLiteral[]} rules
 *
 * @returns {ChoiceRule}
 */
function brace(...rules) {
  return enclose(seq(...rules), BRACE1);
}

/**
 * Creates a rule that matches a sequence of rules enclosed by `{{` and `}}`.
 *
 * @param {RuleOrLiteral[]} rules
 *
 * @returns {ChoiceRule}
 */
function brace_double(...rules) {
  return enclose(seq(...rules), BRACE2);
}

/**
 * Creates a rule that matches a sequence of rules enclosed by `(|` and `|)`.
 *
 * @param {RuleOrLiteral[]} rules
 *
 * @returns {ChoiceRule}
 */
function idiom(...rules) {
  return enclose(seq(...rules), IDIOM);
}
