import { existsSync, readFileSync } from 'node:fs'
import path from 'node:path'
import type { FunnelVersion } from '../../contracts/funnel'
import { validateFunnel } from '../../contracts/funnel'
import { validateOffer, type OfferVersion } from '../../contracts/offer'
import type { FunnelPublic } from '../../contracts/store-api'
import { DEFAULT_BRAND } from './brand'
import { DrError } from './offers'
import { enabledProviders, routingFor, type Routing } from './entities'

const svc = (c: any): any => c.resolve('dr_offer')

export function pickFunnel(recs: { funnel_id: string; version: number; status: string; data: any }[], funnel_id: string): FunnelVersion {
  const c = recs.filter(r => r.funnel_id === funnel_id && r.status !== 'retired').sort((a, b) => b.version - a.version)
  if (!c.length) throw new DrError('funnel_not_found', `funnel ${funnel_id} not found`, 404)
  return c[0].data as FunnelVersion
}
export async function getFunnel(container: any, funnel_id: string): Promise<FunnelVersion> {
  let recs = await svc(container).listFunnelVersionRecords({ funnel_id })
  if (!recs.length) { await seedMissingFunnels(container); recs = await svc(container).listFunnelVersionRecords({ funnel_id }) } // staging DBs seeded before funnels existed
  return pickFunnel(recs, funnel_id)
}
/** Insert provisional-funnels.json entries that have NO stored version (never overwrites admin edits). */
export async function seedMissingFunnels(container: any) {
  const file = path.join(process.cwd(), 'contracts', 'provisional-funnels.json')
  if (!existsSync(file)) return
  for (const f of (JSON.parse(readFileSync(file, 'utf8')) as { funnels: FunnelVersion[] }).funnels) {
    if (validateFunnel(f).length) continue
    const [ex] = await svc(container).listFunnelVersionRecords({ funnel_id: f.funnel_id })
    if (!ex) await svc(container).createFunnelVersionRecords({ funnel_id: f.funnel_id, version: f.version, status: f.status, brand: f.brand, data: f })
  }
}
export async function listFunnels(container: any): Promise<FunnelVersion[]> {
  let recs = await svc(container).listFunnelVersionRecords({ brand: DEFAULT_BRAND })
  if (!recs.length) { await seedMissingFunnels(container); recs = await svc(container).listFunnelVersionRecords({ brand: DEFAULT_BRAND }) }
  return [...new Set<string>(recs.map((r: any) => r.funnel_id))].map(id => pickFunnel(recs, id))
}
export function routingOf(f: FunnelVersion | null | undefined, market?: string): Routing | undefined {
  return f ? routingFor(f.payment as any, market) : undefined
}
export async function funnelPublic(container: any, funnel_id: string, market?: string): Promise<FunnelPublic> {
  const f = await getFunnel(container, funnel_id)
  return {
    funnel_id: f.funnel_id, version: f.version, offer_ids: f.offer_ids, default_offer_id: f.default_offer_id, checkout_variant: f.checkout_variant,
    order_bump_offer_ids: f.order_bump_offer_ids, post_purchase_offer_ids: f.post_purchase_offer_ids, providers: enabledProviders(routingOf(f, market)),
  }
}

/** Referenced offers must exist (current, non-retired). */
async function assertOffersExist(container: any, ids: string[]) {
  const recs = await svc(container).listOfferVersionRecords({ brand: DEFAULT_BRAND })
  const have = new Set(recs.filter((r: any) => r.status !== 'retired').map((r: any) => r.offer_id))
  const missing = ids.filter(i => !have.has(i))
  if (missing.length) throw new DrError('unknown_offer', `unknown offer id(s): ${missing.join(', ')}`, 422)
}

/** Admin: store the NEXT version of a funnel (never edits in place). */
export async function saveFunnelVersion(container: any, input: Omit<FunnelVersion, 'version'> & { version?: number }): Promise<FunnelVersion> {
  const s = svc(container)
  const prior = await s.listFunnelVersionRecords({ funnel_id: input.funnel_id })
  const version = Math.max(0, ...prior.map((r: any) => r.version)) + 1
  const f: FunnelVersion = { ...input, brand: DEFAULT_BRAND as 'ritora', version, status: input.status ?? 'provisional' } as FunnelVersion
  const errs = validateFunnel(f)
  if (errs.length) throw new DrError('invalid_funnel', errs.join('; '), 422)
  await assertOffersExist(container, [...f.offer_ids, ...f.order_bump_offer_ids, ...f.post_purchase_offer_ids])
  await s.createFunnelVersionRecords({ funnel_id: f.funnel_id, version, status: f.status, brand: f.brand, data: f })
  return f
}

/** Admin: store the NEXT version of an offer (bumps/upsell references must exist; same validation as the seed). */
export async function saveOfferVersion(container: any, input: Omit<OfferVersion, 'version'> & { version?: number }): Promise<OfferVersion> {
  const s = svc(container)
  const prior = await s.listOfferVersionRecords({ offer_id: input.offer_id })
  const version = Math.max(0, ...prior.map((r: any) => r.version)) + 1
  const o = { ...input, brand: DEFAULT_BRAND, version } as OfferVersion
  const errs = validateOffer(o)
  if (errs.length) throw new DrError('invalid_offer', errs.join('; '), 422)
  await assertOffersExist(container, [...o.order_bump_offer_ids, ...o.post_purchase_offer_ids].filter(i => i !== o.offer_id))
  await s.createOfferVersionRecords({ offer_id: o.offer_id, version, status: o.status, brand: o.brand, data: o })
  return o
}
