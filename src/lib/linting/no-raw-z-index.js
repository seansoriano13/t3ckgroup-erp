// ADR 0058: one stacking ladder. Anything that floats over the page sits on a named
// layer (`z-dialog`, `z-popover`, ... from src/lib/layers.js and the `@theme static`
// block in src/index.css). A raw number orders things inside one component only, so
// it may go up to 30, below the lowest layer. Any higher number, and any arbitrary
// `z-[...]` value, is refused: that is how a window ended up under its own backdrop.
export const LOCAL_MAX = 30

export const MESSAGE =
  'Raw z-index "{{value}}". Use a named layer from the stacking ladder (z-bar … z-toast, src/lib/layers.js, ADR 0058). A plain number up to 30 is only for order inside one component.'

export const DISABLE_MESSAGE =
  'eslint-disable of local/no-raw-z-index is not allowed. Pick a layer from src/lib/layers.js, or add one to the ladder (ADR 0058).'

// A Tailwind z-index class, with any variants and `!`: `z-70`, `md:z-[80]`, `!z-[100001]`, `-z-10`, `z-(--x)`.
const Z_CLASS = /^(?:[^\s:]+:)*!?-?z-(\d+|\[[^\]]*\]|\([^)]*\))!?$/

const isLocalNumber = (text) => /^-?\d+$/.test(text) && Math.abs(Number(text)) <= LOCAL_MAX

/** The z-index classes in a class string that are not allowed. */
export function rawZClasses(classString) {
  if (typeof classString !== 'string') return []
  return classString.split(/\s+/).filter((token) => {
    const match = token.match(Z_CLASS)
    if (!match) return false
    const value = match[1]
    if (/^\d+$/.test(value)) return !isLocalNumber(value)
    if (value.startsWith('[')) return !isLocalNumber(value.slice(1, -1).trim())
    return true // z-(--var): use a layer instead
  })
}

/** True when a style value for `zIndex` is a raw number above the local range. */
export function isRawZValue(value) {
  if (typeof value === 'number') return Math.abs(value) > LOCAL_MAX
  if (typeof value === 'string') return /^\s*-?\d+(\s*!important)?\s*$/.test(value) && Math.abs(parseInt(value, 10)) > LOCAL_MAX
  return false
}

const isZIndexKey = (key) =>
  (key.type === 'Identifier' && key.name === 'zIndex') ||
  (key.type === 'Literal' && (key.value === 'zIndex' || key.value === 'z-index'))

// The literal values a style expression can take: `a ? 9999 : undefined` gives 9999.
function literalBranches(node) {
  if (!node) return []
  if (node.type === 'Literal') return [node]
  if (node.type === 'ConditionalExpression') return [...literalBranches(node.consequent), ...literalBranches(node.alternate)]
  if (node.type === 'LogicalExpression') return [...literalBranches(node.left), ...literalBranches(node.right)]
  return []
}

export default {
  meta: { type: 'problem', schema: [], messages: { raw: MESSAGE } },
  create(context) {
    const checkClasses = (node, text) => {
      for (const value of rawZClasses(text)) context.report({ node, messageId: 'raw', data: { value } })
    }
    return {
      Literal(node) {
        if (typeof node.value === 'string') checkClasses(node, node.value)
      },
      TemplateElement(node) {
        checkClasses(node, node.value.cooked ?? node.value.raw)
      },
      Property(node) {
        if (node.computed || !isZIndexKey(node.key)) return
        for (const literal of literalBranches(node.value)) {
          if (isRawZValue(literal.value)) context.report({ node: literal, messageId: 'raw', data: { value: String(literal.value) } })
        }
      },
    }
  },
}
