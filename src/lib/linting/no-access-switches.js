/**
 * #1839 (spec #1830): the app asks the access engine, so no file reads an old
 * access switch. Ask `getPermissionContext` (utils/permissions.js) about the
 * signed-in person and utils/personAccess.js about anyone else.
 *
 * Two shapes are refused: a switch column named anywhere (identifier, key or
 * string, so selects and filters too), and a camelCase switch read off anything
 * that is not a permission context (`user.isHr`, `const { isHr } = user`).
 */
const COLUMNS = [
  'is_super_admin',
  'is_hr',
  'can_manage_leaves',
  'can_edit_sales_flows',
  'has_sales_flow',
  'has_task_flow',
  'has_purchasing_flow',
  'has_finance_flow',
  'has_logistics_flow',
  'has_retail_access',
  'has_bug_report_access',
]
const FIELDS = new Set([
  'isSuperAdmin',
  'isHr',
  'canManageLeaves',
  'canEditSalesFlows',
  'hasSalesFlow',
  'hasTaskFlow',
  'hasPurchasingFlow',
  'hasFinanceFlow',
  'hasLogisticsFlow',
  'hasRetailAccess',
  'hasBugReportAccess',
])
// `has_retail_access` is a column; a longer word holding it (an RPC name) is not.
const COLUMN = new RegExp(`(?<![A-Za-z0-9_])(${COLUMNS.join('|')})(?![A-Za-z0-9_])`)
/** What a permission context (the helper's answer) is called. */
const CONTEXT_NAME = /(ctx|context|perms|permissions|access|roles)$/i

/** The files that are the engine's own side, each with why it names a switch. */
export const EXCEPTIONS = {
  'src/lib/linting/no-access-switches.js': 'this rule names what it refuses',
  'src/utils/permissions.js': 'the helper: answers from the switches when a profile has no rights (until #1853)',
  'src/utils/personAccess.js': "the questions asked about other people's rows",
  'src/services/employeeService.js': 'maps the employee row and writes it for the employee form',
  'src/components/RoleSwitcher.jsx': "writes the role simulator's switches, which the database copies into groups",
  'src/components/access/accessGroups.js': 'says which switches a set of Access Groups fills, to preview them',
}

export const DISABLE_MESSAGE =
  'eslint-disable of local/no-access-switches is not allowed: ask utils/permissions.js or utils/personAccess.js (#1839).'

export function isExempt(filename = '') {
  const path = filename.replace(/\\/g, '/')
  return Object.keys(EXCEPTIONS).some((file) => path.endsWith(file))
}

const nameOf = (node) => {
  if (!node) return ''
  if (node.type === 'ChainExpression') return nameOf(node.expression)
  if (node.type === 'Identifier') return node.name
  if (node.type === 'CallExpression') return nameOf(node.callee)
  if (node.type === 'MemberExpression') return nameOf(node.property)
  return ''
}
const isContext = (node) => CONTEXT_NAME.test(nameOf(node))
const keyOf = (key, computed) =>
  key.type === 'Literal' ? key.value : !computed && key.type === 'Identifier' ? key.name : null

export default {
  meta: {
    type: 'problem',
    schema: [],
    messages: {
      column: "'{{name}}' is an old access switch: ask utils/permissions.js, or utils/personAccess.js about another person (#1839).",
      field: "Do not read '{{name}}' off a person: ask getPermissionContext, or utils/personAccess.js about another person (#1839).",
    },
  },
  create(context) {
    if (isExempt(context.filename ?? context.getFilename())) return {}
    const column = (node, text) => {
      const found = COLUMN.exec(text ?? '')
      if (found) context.report({ node, messageId: 'column', data: { name: found[1] } })
    }
    const field = (node, name) => context.report({ node, messageId: 'field', data: { name } })
    return {
      // Shorthand `{ a }` visits one identifier twice; report the value only.
      Identifier(node) {
        const parent = node.parent
        if (parent?.type === 'Property' && parent.shorthand && parent.key === node) return
        column(node, node.name)
      },
      Literal(node) {
        if (typeof node.value === 'string') column(node, node.value)
      },
      TemplateElement(node) {
        column(node, node.value.raw)
      },
      MemberExpression(node) {
        const name = keyOf(node.property, node.computed)
        if (FIELDS.has(name) && !isContext(node.object)) field(node, name)
      },
      // `const { isHr } = user`. Props and hook results have no plain source object.
      VariableDeclarator(node) {
        const { id, init } = node
        if (id.type !== 'ObjectPattern' || !init) return
        if (init.type === 'CallExpression' || init.type === 'AwaitExpression' || isContext(init)) return
        for (const property of id.properties) {
          if (property.type !== 'Property') continue
          const name = keyOf(property.key, property.computed)
          if (FIELDS.has(name)) field(property, name)
        }
      },
    }
  },
}
