import { reportingRoute } from '../../../../lib/reporting/http'
import { renewalsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/dunning — failed renewal charges, recoveries and dunning cancellations only. */
export const GET = reportingRoute('dunning', renewalsEndpoint(['failed', 'recovered', 'cancelled_dunning']))
