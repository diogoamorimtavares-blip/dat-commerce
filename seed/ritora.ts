import type { ExecArgs } from '@medusajs/framework/types'
import { seedRitora } from '../src/lib/seed-ritora'
export default async function seed({ container }: ExecArgs) {
  await seedRitora(container)
}
