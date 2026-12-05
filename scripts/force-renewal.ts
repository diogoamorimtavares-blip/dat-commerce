/* Dev helper: make a subscription due now and run one renewal tick in-process. Run via `medusa exec`. */
import type { ExecArgs } from '@medusajs/framework/types'
import { runRenewals } from '../src/lib/subscriptions'
export default async function ({ container, args }: ExecArgs) {
  const svc: any = container.resolve('dr_subscription')
  const id = args[0]
  await svc.updateDrSubscriptions({ id, next_charge_at: new Date(Date.now() - 1000), status: 'active' })
  const r = await runRenewals(container, new Date())
  console.log(JSON.stringify(r))
}
