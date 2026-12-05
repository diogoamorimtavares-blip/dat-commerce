import type { MedusaResponse } from '@medusajs/framework/http'
export async function adminHandle(res: MedusaResponse, fn: () => Promise<unknown>, status = 200) {
  try { res.status(status).json((await fn()) as any) } catch (e: any) {
    const code = e?.code && typeof e.code === 'string' ? e.code : 'invalid_request'
    const notFound = /not found/i.test(e?.message ?? '')
    res.status(notFound ? 404 : 400).json({ code: notFound ? 'not_found' : code, message: e?.message ?? 'error' })
  }
}
export const actor = (req: any): string | undefined => req.auth_context?.actor_id ? `admin:${req.auth_context.actor_id}` : undefined
