import { reportingRoute } from '../../../../lib/reporting/http'
import { renewalsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/renewals — renewal charges and dunning attempts (?outcome=succeeded,failed,recovered,cancelled_dunning). */
export const GET = reportingRoute('renewals', renewalsEndpoint())
