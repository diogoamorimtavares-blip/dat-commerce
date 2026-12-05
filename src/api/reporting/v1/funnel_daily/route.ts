import { reportingRoute } from '../../../../lib/reporting/http'
import { funnelDailyEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/funnel_daily — checkout funnel per day × brand × market × funnel × checkout × offer × tier × purchase mode × utm. */
export const GET = reportingRoute('funnel_daily', funnelDailyEndpoint)
