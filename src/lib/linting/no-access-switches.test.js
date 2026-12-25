import { RuleTester } from 'eslint'
import { describe, it } from 'vitest'
import rule from './no-access-switches.js'

RuleTester.describe = describe
RuleTester.it = it

const column = { messageId: 'column' }
const field = { messageId: 'field' }

new RuleTester({ languageOptions: { ecmaVersion: 'latest', sourceType: 'module' } }).run('no-access-switches', rule, {
  valid: [
    'const { isHr, hasPurchasingFlow } = getPermissionContext(user)',
    'const ok = ctx.isSuperAdmin || permissions.isHr || roles.canManageLeaves',
    'const ok = getPermissionContext(user).hasFinanceFlow',
    'const props = { isSuperAdmin, isHr: true }',
    'function Panel({ isSuperAdmin }) { return isSuperAdmin }',
    'const ok = entry.authorIsHr',
    'await supabase.rpc("has_retail_access_rule")',
    { code: 'const ok = user.is_hr', filename: 'src/lib/linting/no-access-switches.js' },
  ],
  invalid: [
    { code: 'const ok = user.is_hr', errors: [column] },
    { code: 'const ok = user.is_hr', filename: 'src/utils/personAccess.js', errors: [column] },
    { code: 'const ok = user?.isSuperAdmin', errors: [field] },
    { code: 'const ok = e["hasFinanceFlow"]', errors: [field] },
    { code: 'const { isHr } = user', errors: [field] },
    { code: 'const { has_sales_flow } = row', errors: [column] },
    { code: 'const row = { has_task_flow: true }', errors: [column] },
    { code: 'db.from("employees").select("id, is_super_admin")', errors: [column] },
    { code: 'db.select(`id, author:employees(name, can_manage_leaves)`)', errors: [column] },
    { code: 'query.or(`is_super_admin.eq.true,id.eq.${id}`)', errors: [column] },
  ],
})
