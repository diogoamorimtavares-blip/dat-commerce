import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { loadRetentionConfig, saveRetentionConfig } from '../../../../lib/subscription-requests'
import { handle } from '../../../store/dr/_util'

/** GET → the current retention configuration (defaults when none stored). POST Partial<RetentionConfig> → validated, version + 1. Admin auth. */
export async function GET(req: MedusaRequest, res: MedusaResponse) {
  await handle(res, async () => ({ config: await loadRetentionConfig(req.scope) }))
}
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  const actor = (req as any).auth_context?.actor_id
  await handle(res, async () => ({ config: await saveRetentionConfig(req.scope, (req.body ?? {}) as any, actor) }))
}
