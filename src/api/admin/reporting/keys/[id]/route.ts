import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { revokeReportingKey } from '../../../../../lib/reporting/keys'
import { adminHandle } from '../../_util'
/** DELETE /admin/reporting/keys/:id — revoke (by id or key prefix). The row is kept for the audit trail. */
export async function DELETE(req: MedusaRequest, res: MedusaResponse) { await adminHandle(res, async () => ({ key: await revokeReportingKey(req.scope, req.params.id) })) }
