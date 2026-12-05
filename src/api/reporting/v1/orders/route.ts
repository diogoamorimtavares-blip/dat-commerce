import { reportingRoute } from '../../../../lib/reporting/http'
import { ordersEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/orders — one row per order (first orders, renewals, post-purchase upsells each their own row). */
export const GET = reportingRoute('orders', ordersEndpoint)
