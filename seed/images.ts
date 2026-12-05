import type { ExecArgs } from '@medusajs/framework/types'
import { attachPackImages } from '../src/lib/seed-ritora'
// Run on an already-seeded DB (the seed itself is skipped when data exists):  npm run seed:images
export default async function seedImages({ container }: ExecArgs) { await attachPackImages(container) }
