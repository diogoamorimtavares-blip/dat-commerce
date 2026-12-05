import { reportingRoute } from '../../../../../lib/reporting/http'
import { costConfigEndpoint } from '../../../../../lib/reporting/endpoints'
/** GET /reporting/v1/costs/config — the versioned unit-cost table (placeholder flag + source on every row). */
export const GET = reportingRoute('costs_config', costConfigEndpoint)
