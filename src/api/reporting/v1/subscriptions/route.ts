import { reportingRoute } from '../../../../lib/reporting/http'
import { subscriptionsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/subscriptions — one row per subscription created (or, with date_field=updated_at, changed) in range. */
export const GET = reportingRoute('subscriptions', subscriptionsEndpoint)
