#!/usr/bin/env bash
# Applies schema + views to a throwaway database with stub Medusa tables and checks the headline numbers. Needs local Postgres (superuser).
set -euo pipefail
cd "$(dirname "$0")/.."
DB=growth_analytics_test
PSQL="su postgres -c"
$PSQL "psql -qc 'drop database if exists $DB'" ; $PSQL "psql -qc 'create database $DB'"
run() { su postgres -c "psql -q -v ON_ERROR_STOP=1 -d $DB -f $PWD/$1" ; }
run tests/stubs.sql; run 000_schema.sql; run 010_views.sql; run tests/fixture.sql
q() { su postgres -c "psql -At -d $DB -c \"$1\""; }
echo "cohort row:"; q "select new_customers,new_subscribers,spend_eur,new_customer_cac,subscriber_cac,take_rate,roas_30,roas_90 from analytics.v_cohort_roas where new_customers>0"
echo "payback/renewal/churn/refund:"; q "select payback_day from analytics.v_cash_payback"; q "select subscriptions,renewal_1_success_rate,renewal_proxy_30 from analytics.v_cohort_renewal"; q "select churn_30 from analytics.v_churn_cohort"; q "select first_order_refund_rate from analytics.v_refund_rate"; q "select count(*), sum(new_customers) from analytics.v_kpi_daily"
$PSQL "psql -qc 'drop database $DB'"
