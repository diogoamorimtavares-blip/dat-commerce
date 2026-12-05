/**
 * One-off: copy the legacy Ritora pack images off the Shopify CDN into a local folder, to be committed to datsites
 * `public/ritora/products/` (or uploaded to R2). Read-only towards Shopify (public CDN GETs).
 *   npx tsx scripts/rehost-product-images.ts <out-dir>
 */
import { createHash } from 'node:crypto'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { PACK_IMAGE_FILES } from '../src/lib/product-images'

const LEGACY = 'https://cdn.shopify.com/s/files/1/0836/5948/9496/files'
async function main() {
  const out = process.argv[2]
  if (!out) throw new Error('usage: tsx scripts/rehost-product-images.ts <out-dir>')
  mkdirSync(out, { recursive: true })
  for (const f of Object.values(PACK_IMAGE_FILES).flat()) {
    const r = await fetch(`${LEGACY}/${f}`)
    if (!r.ok) throw new Error(`${f}: ${r.status}`)
    const buf = Buffer.from(await r.arrayBuffer())
    writeFileSync(join(out, f), buf)
    console.log(`${f}\t${buf.length}\tsha256:${createHash('sha256').update(buf).digest('hex')}`)
  }
}
main().catch(e => { console.error(e); process.exit(1) })
