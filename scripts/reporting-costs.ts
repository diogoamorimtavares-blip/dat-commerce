/*
 * Apply the SOURCED Ritora cost table (src/lib/reporting/costs.ts SOURCED_COSTS) as the next dr_cost_config version.
 * Dry run by default; never overrides an owner-authored version unless --force.
 *   dev:  npm run reporting-costs                 (dry run: prints the plan)
 *         npm run reporting-costs -- apply
 *   VPS:  docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-costs.js apply   (positional; `medusa exec` rejects unknown --flags)
 * Prints only the plan / version / estimate list — no secrets.
 */
import type { ExecArgs } from '@medusajs/framework/types'
import { applySourcedCosts } from '../src/lib/reporting/costs'

export default async function ({ container, args }: ExecArgs) {
  const a = args ?? []
  const apply = a.includes('--apply') || a.includes('apply')
  const force = a.includes('--force') || a.includes('force')
  const brand = (a.find(x => x.startsWith('brand=') || x.startsWith('--brand=')) ?? '').split('=')[1] || 'ritora'
  const r = await applySourcedCosts(container, { brand, force, dryRun: !apply })
  console.log(JSON.stringify({ brand, mode: apply ? 'apply' : 'dry-run', ...r }, null, 2))
}
