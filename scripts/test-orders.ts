import type { ExecArgs } from '@medusajs/framework/types'
import { listTestRecords, purgeTestRecords, releaseControlledOrder, summarize } from '../src/lib/test-records'
/**
 * List / purge / release isolated test-order records.
 *   npx medusa exec ./scripts/test-orders.ts list
 *   npx medusa exec ./scripts/test-orders.ts purge --confirm [--include-controlled]   (controlled_test = real money: refund first)
 *   npx medusa exec ./scripts/test-orders.ts release <order_id>                         (controlled_test only; dry-run adapter)
 */
export default async function run({ container, args }: ExecArgs) {
  const [cmd = 'list', ...rest] = args ?? []
  if (cmd === 'list') return console.log(JSON.stringify(summarize(await listTestRecords(container)), null, 2))
  if (cmd === 'purge') {
    const inc = rest.includes('--include-controlled')
    if (!rest.includes('--confirm')) { console.log('DRY RUN (add --confirm to delete):', JSON.stringify(summarize(await listTestRecords(container, { includeControlled: inc })), null, 2)); return }
    return console.log('purged', JSON.stringify(await purgeTestRecords(container, { includeControlled: inc })))
  }
  if (cmd === 'release') return console.log(JSON.stringify(await releaseControlledOrder(container, rest[0])))
  throw new Error(`unknown command ${cmd}`)
}
