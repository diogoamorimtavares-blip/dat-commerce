/** In-memory stand-in for the Medusa container pieces the payments lib touches (dr_event service, query, order module, bus, locking). */
export function fakeContainer(orders: any[] = []) {
  let seq = 0
  const tables: Record<string, any[]> = { ledger: [], webhooks: [], events: [] }
  const match = (row: any, f: Record<string, any>) => Object.entries(f).every(([k, v]) => {
    if (v && typeof v === 'object' && !Array.isArray(v) && ('$gte' in v)) return new Date(row[k]) >= new Date(v.$gte)
    if (Array.isArray(v)) return v.includes(row[k])
    return v === null ? row[k] == null : row[k] === v
  })
  const crud = (t: string, prefix: string, unique: (r: any) => string) => ({
    list: async (f: any = {}) => tables[t].filter(r => match(r, f)),
    create: async (d: any) => {
      if (tables[t].some(r => unique(r) === unique(d))) throw new Error('duplicate key value violates unique constraint')
      const row = { id: `${prefix}_${++seq}`, ...d }; tables[t].push(row); return row
    },
    update: async (d: any) => { const r = tables[t].find(x => x.id === d.id); Object.assign(r, d); return r },
    del: async (id: string) => { tables[t] = tables[t].filter(r => r.id !== id) },
  })
  const L = crud('ledger', 'drpay', r => r.ref_key), W = crud('webhooks', 'drwh', r => `${r.provider}:${r.event_id}`)
  const drEvent = {
    listDrPaymentLedgers: L.list, createDrPaymentLedgers: L.create, updateDrPaymentLedgers: L.update,
    listDrPaymentWebhooks: W.list, createDrPaymentWebhooks: W.create, updateDrPaymentWebhooks: W.update, deleteDrPaymentWebhooks: W.del,
  }
  const query = { graph: async ({ entity, filters }: any) => ({ data: entity === 'order' ? orders.filter(o => !filters?.id || o.id === filters.id) : [] }) }
  const orderModule = { updateOrders: async (id: string, d: any) => { const o = orders.find(x => x.id === id); Object.assign(o, d); return o } }
  const bus = { emit: async (e: any) => { tables.events.push(e.data) } }
  const locking = { execute: async (_k: string, fn: () => any) => fn() }
  const c = {
    tables, orders,
    resolve(k: string): any {
      if (k === 'dr_event') return drEvent
      if (k === 'query') return query
      if (k === 'order') return orderModule
      if (k === 'event_bus') return bus
      if (k === 'locking') return locking
      throw new Error(`fake container: ${k}`)
    },
  }
  return c
}
