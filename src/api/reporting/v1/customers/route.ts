import { reportingRoute } from '../../../../lib/reporting/http'
import { customersEndpoint } from '../../../../lib/reporting/endpoints'
/** GET /reporting/v1/customers — customers whose first order is in range, with lifetime orders / LTV / active subscription. */
export const GET = reportingRoute('customers', customersEndpoint)
