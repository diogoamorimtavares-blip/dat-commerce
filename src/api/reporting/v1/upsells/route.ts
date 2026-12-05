import { reportingRoute } from '../../../../lib/reporting/http'
import { upsellsEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/upsells — post-purchase offer outcome per acquisition order (offered / accepted / declined). */
export const GET = reportingRoute('upsells', upsellsEndpoint)
