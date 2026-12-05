import { reportingRoute } from '../../../../lib/reporting/http'
import { refundsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/refunds — one row per refund, dated by refund date. */
export const GET = reportingRoute('refunds', refundsEndpoint)
