import type { OutboxRow, OutboxStore } from './outbox'

/** OutboxStore over the dr_fulfilment module service (Medusa container key 'dr_fulfilment'). */
export function medusaOutboxStore(container: any): OutboxStore {
  const svc = container.resolve('dr_fulfilment')
  const norm = (r: any): OutboxRow => ({ ...r, next_attempt_at: new Date(r.next_attempt_at), sent_at: r.sent_at ? new Date(r.sent_at) : null })
  return {
    async findByExternalId(external_id) { const [r] = await svc.listDrFulfilmentOutboxes({ external_id }, { take: 1 }); return r ? norm(r) : null },
    async create(row) { return norm(await svc.createDrFulfilmentOutboxes(row)) },
    async update(id, patch) { return norm(await svc.updateDrFulfilmentOutboxes({ id, ...patch })) },
    async due(now, limit) {
      const rows = await svc.listDrFulfilmentOutboxes(
        { $or: [{ status: 'pending', next_attempt_at: { $lte: now } }, { status: 'held' }] },
        { take: limit, order: { next_attempt_at: 'ASC' } },
      )
      return rows.map(norm)
    },
  }
}
