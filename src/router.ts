// Generouted, changes to this file will be overridden
/* eslint-disable */

import { components, hooks, utils } from '@generouted/react-router/client'

export type Path =
  | `/`
  | `/accreditation`
  | `/approvals`
  | `/approvals/all`
  | `/approvals/bid-decisions`
  | `/approvals/hr-verification`
  | `/approvals/ipas`
  | `/approvals/leaves`
  | `/approvals/meetings`
  | `/approvals/purchase-requests`
  | `/approvals/tasks`
  | `/approvals/transmittals`
  | `/bug-reports`
  | `/calendar`
  | `/check-papers`
  | `/clients/:id`
  | `/costing-matrix`
  | `/costing-matrix/:id`
  | `/crm`
  | `/crm/commission`
  | `/crm/commission-formula`
  | `/deliveries/:opportunityId`
  | `/facilities`
  | `/files`
  | `/finance/opex`
  | `/finance/opex/:s0`
  | `/finance/retention`
  | `/flow-versions/:snapshotId`
  | `/group-tasks`
  | `/group-tasks/templates`
  | `/help`
  | `/hr`
  | `/hr/management`
  | `/hr/offsets`
  | `/login`
  | `/memos`
  | `/my-sors`
  | `/offsets`
  | `/opportunities`
  | `/opportunities/commission`
  | `/opportunities/commission-formula`
  | `/profile`
  | `/purchasing`
  | `/purchasing/account-checks`
  | `/purchasing/accreditations`
  | `/purchasing/accreditations/:id`
  | `/purchasing/canvasses`
  | `/purchasing/dashboard`
  | `/purchasing/ipas`
  | `/purchasing/ipas/:id`
  | `/purchasing/ipas/settings`
  | `/purchasing/order-monitoring`
  | `/purchasing/packing-lists`
  | `/purchasing/packing-lists/:id`
  | `/purchasing/pms/:id`
  | `/purchasing/suppliers/:odooSupplierId`
  | `/purchasing/transmittals`
  | `/purchasing/transmittals/:id`
  | `/purchasing/transmittals/new`
  | `/release-notes`
  | `/repairs`
  | `/reset-password`
  | `/retail`
  | `/settings`
  | `/settings/FAQEditor`
  | `/sors`
  | `/sors/commission`
  | `/sors/commission-formula`
  | `/sors/commission/:employeeId`
  | `/sors/commission/cases/:caseId`
  | `/sors/commission/mine`
  | `/super-admin`
  | `/super-admin/activity-log`
  | `/super-admin/commission`
  | `/super-admin/flow-canvas`
  | `/super-admin/lead-sources`
  | `/tasks`
  | `/technical`
  | `/technical/:id`
  | `/verify/:token`

export type Params = {
  '/clients/:id': { id: string }
  '/costing-matrix/:id': { id: string }
  '/deliveries/:opportunityId': { opportunityId: string }
  '/finance/opex/:s0': { s0: string }
  '/flow-versions/:snapshotId': { snapshotId: string }
  '/purchasing/accreditations/:id': { id: string }
  '/purchasing/ipas/:id': { id: string }
  '/purchasing/packing-lists/:id': { id: string }
  '/purchasing/pms/:id': { id: string }
  '/purchasing/suppliers/:odooSupplierId': { odooSupplierId: string }
  '/purchasing/transmittals/:id': { id: string }
  '/sors/commission/:employeeId': { employeeId: string }
  '/sors/commission/cases/:caseId': { caseId: string }
  '/technical/:id': { id: string }
  '/verify/:token': { token: string }
}

export type ModalPath = never

export const { Link, Navigate } = components<Path, Params>()
export const { useModals, useNavigate, useParams } = hooks<Path, Params, ModalPath>()
export const { redirect } = utils<Path, Params>()
