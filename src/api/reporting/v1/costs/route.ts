import { reportingRoute } from '../../../../lib/reporting/http'
import { costsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/costs — per-order COGS, packaging + fulfilment, shipping cost, payment fees and contribution, with the cost source. */
export const GET = reportingRoute('costs', costsEndpoint)
