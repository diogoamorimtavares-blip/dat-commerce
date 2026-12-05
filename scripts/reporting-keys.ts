/*
 * Reporting API keys (per consumer). Run inside the Medusa environment:
 *   dev:  npm run reporting-keys -- create reportslayer [scopes=pii] [brands=ritora] [rate=60]   (key=value or positional name;
 *         --flags also work when the medusa CLI passes them through)
 *         npm run reporting-keys -- list
 *         npm run reporting-keys -- revoke <id|key_prefix>
 *   VPS:  docker compose -p dc-staging exec server npx medusa exec ./scripts/reporting-keys.js create reportslayer
 * The full key is printed ONCE on create; only its sha256 is stored.
 */
import type { ExecArgs } from '@medusajs/framework/types'
import { createReportingKey, listReportingKeys, revokeReportingKey } from '../src/lib/reporting/keys'

function flags(args: string[]) {
  const out: Record<string, string> = {}; const rest: string[] = []
  for (let i = 0; i < args.length; i++) {
    const a = args[i]
    if (a.startsWith('--')) { const [k, v] = a.slice(2).split('='); out[k] = v ?? args[++i] ?? '' }
    else if (/^[a-z_]+=/.test(a)) { const j = a.indexOf('='); out[a.slice(0, j)] = a.slice(j + 1) }
    else rest.push(a)
  }
  return { out, rest }
}

export default async function ({ container, args }: ExecArgs) {
  const [cmd, ...more] = args ?? []
  const { out, rest } = flags(more)
  if (cmd === 'create') {
    const k = await createReportingKey(container, {
      name: out.name ?? rest[0], scopes: out.scopes, brands: out.brands ? out.brands.split(',') : null,
      rate_limit_per_minute: out.rate ? Number(out.rate) : undefined, created_by: 'cli',
    })
    console.log(`created reporting key ${k.id} (${k.name}) prefix=${k.key_prefix} scopes=${k.scopes.join(',')} brands=${k.brands?.join(',') ?? 'all'} rate=${k.rate_limit_per_minute}/min`)
    console.log('API KEY (shown once, store it in the consumer now):')
    console.log(k.key)
    return
  }
  if (cmd === 'list') {
    for (const k of await listReportingKeys(container))
      console.log([k.id, k.key_prefix, k.name, k.active ? 'active' : `revoked ${new Date(k.revoked_at as any).toISOString()}`, `scopes=${(k.scopes as any[]).join(',')}`, `brands=${k.brands?.join(',') ?? 'all'}`, `last_used=${k.last_used_at ? new Date(k.last_used_at as any).toISOString() : '-'}`].join('\t'))
    return
  }
  if (cmd === 'revoke') {
    const k = await revokeReportingKey(container, out.id ?? rest[0])
    console.log(`revoked ${k.id} (${k.name}) prefix=${k.key_prefix}`)
    return
  }
  console.log('usage: reporting-keys create <consumer> [scopes=pii] [brands=ritora] [rate=60] | list | revoke <id|prefix>')
  process.exitCode = 1
}
