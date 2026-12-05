import { reportingRoute } from '../../../../lib/reporting/http'
import { dailySummaryEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/daily_summary — date × brand × market × funnel × offer: orders, subscriptions, renewals, gross, refunds, net, COGS, contribution. */
export const GET = reportingRoute('daily_summary', dailySummaryEndpoint)
