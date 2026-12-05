import type { MedusaRequest, MedusaResponse } from '@medusajs/framework/http'
import { createSession } from '../../../../../lib/checkout'
import { fromRequest } from '../../../../../lib/test-mode'
import { handle, scId } from '../../_util'
const h = (req: any, k: string) => { const v = req.headers?.[k]; return (Array.isArray(v) ? v[0] : v) || undefined }
const clientCtx = (req: any) => { const url = h(req, 'x-client-url'); return { ip: h(req, 'x-client-ip'), ua: h(req, 'x-client-ua'), url: url && /^https:\/\//.test(url) ? url : undefined } }
export async function POST(req: MedusaRequest, res: MedusaResponse) {
  // test token: body.test | header x-dr-test-token (+ ?real=1). A wrong token is a 403, never a silent live order.
  await handle(res, async () => createSession(req.scope, req.body as any, scId(req), fromRequest(req, (req.body as any)?.test), clientCtx(req)), 201)
}
