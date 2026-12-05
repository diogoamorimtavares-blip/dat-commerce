-- Source assumptions (coordinate with Commerce via main; see README):
--  public.dr_event_log(event_id,name,brand,market,order_id,subscription_id,attribution_id,value_minor,occurred_at,payload jsonb)
--      payload = contracts/events.ts LifecycleEvent (customer.id, items[], offer{offer_id,version,tier_id,purchase}, renewal_index).
--      OPTIONAL payload.attribution / payload.experiment (AttributionRecord / ExperimentContext): requested on Order Placed + Checkout Started.
--  public.dr_subscription(... attribution jsonb, experiment jsonb, status, cancelled_at, cancel_reason, renewal_index, created_at ...)
-- Money: value_minor is VAT-inclusive EUR cents; analytics.cost_assumption.vat_rate converts to net (0 = ignored).

create or replace view analytics.v_attribution as
  select s.attribution_id, s.attribution, s.experiment from public.dr_subscription s where s.attribution_id is not null;

-- Parsed ad dimensions from the ad name convention (latest name per ad).
create or replace view analytics.v_ad_dim as
select distinct on (ad_id) ad_id, platform, page_id, market, campaign_id, adset_id, ad_name,
  split_part(ad_name,'|',4) as creative_id, split_part(ad_name,'|',5) as angle, split_part(ad_name,'|',6) as hook,
  split_part(ad_name,'|',7) as format, split_part(ad_name,'|',8) as arm,
  split_part(split_part(ad_name,'|',9),'@',1) as offer_id, nullif(split_part(split_part(ad_name,'|',9),'@',2),'') as offer_version
from analytics.ad_spend_daily order by ad_id, day desc;

-- Every order-bearing event (first orders, one-time orders, renewals) with dims.
create or replace view analytics.v_orders as
select e.event_id, e.order_id, e.subscription_id, e.occurred_at,
  e.payload #>> '{customer,id}' as customer_id, e.market,
  e.name = 'Renewal Succeeded' as is_renewal,
  coalesce((e.payload->>'renewal_index')::int, case when e.name='Renewal Succeeded' then 1 else 0 end) as renewal_index,
  e.value_minor / 100.0 / (1 + (select value from analytics.cost_assumption where key='vat_rate')) as revenue_eur,
  (select coalesce(sum((i->>'qty')::int),0) from jsonb_array_elements(coalesce(e.payload->'items','[]'::jsonb)) i) as pouches,
  e.payload #>> '{offer,offer_id}' as offer_id, (e.payload #>> '{offer,version}')::int as offer_version, e.payload #>> '{offer,tier_id}' as tier_id,
  coalesce(e.payload #>> '{offer,purchase}', case when e.name='Renewal Succeeded' then 'subscription' end) as purchase,
  coalesce(e.payload #>> '{attribution,ad_id}', a.attribution->>'ad_id') as ad_id,
  coalesce(e.payload #>> '{attribution,creative_id}', a.attribution->>'creative_id') as creative_id,
  coalesce(e.payload #>> '{attribution,angle}', a.attribution->>'angle') as angle,
  coalesce(e.payload #>> '{attribution,hook}', a.attribution->>'hook') as hook,
  coalesce(e.payload #>> '{attribution,format}', a.attribution->>'format') as format,
  coalesce(e.payload #>> '{experiment,arm}', a.experiment->>'arm') as arm
from public.dr_event_log e
left join analytics.v_attribution a on a.attribution_id = e.attribution_id
where e.name in ('Order Placed','Renewal Succeeded')
  and not (e.name = 'Order Placed' and coalesce((e.payload->>'renewal_index')::int,0) > 0); -- renewals counted once, from Renewal Succeeded

create or replace view analytics.v_refunds as
select order_id, sum(value_minor)/100.0 / (1 + (select value from analytics.cost_assumption where key='vat_rate')) as refunded_eur, min(occurred_at) as first_refund_at
from public.dr_event_log where name='Order Refunded' and order_id is not null group by order_id;

-- Contribution per order = revenue - refunds - COGS - pack/pick/support - carrier - PSP fees (assumptions in analytics.cost_assumption).
create or replace view analytics.v_order_contribution as
with c as (select key, value from analytics.cost_assumption)
select o.*, coalesce(r.refunded_eur,0) as refunded_eur,
  o.revenue_eur - coalesce(r.refunded_eur,0)
   - (select value from c where key='cogs_per_pouch') * o.pouches
   - (select value from c where key='packaging_per_order') - (select value from c where key='pick_pack_per_order') - (select value from c where key='support_per_order')
   - coalesce((select eur from analytics.carrier_cost cc where cc.pouches <= o.pouches order by cc.pouches desc limit 1), 4.4)
   - (o.revenue_eur * ((select value from c where key='psp_pct') + case when o.is_renewal then (select value from c where key='billing_pct_recurring') else 0 end) + (select value from c where key='psp_fixed'))
   as contribution_eur
from analytics.v_orders o left join analytics.v_refunds r on r.order_id = o.order_id;

-- One row per customer: their first order = acquisition. is_subscriber = first order started a subscription.
create or replace view analytics.v_new_customers as
select distinct on (customer_id) customer_id, order_id as first_order_id, occurred_at as first_order_at, date_trunc('week', occurred_at)::date as cohort_week,
  market, offer_id, tier_id, purchase, (purchase = 'subscription') as is_subscriber, revenue_eur as first_order_revenue_eur,
  ad_id, creative_id, angle, hook, format, arm
from analytics.v_order_contribution where customer_id is not null and not is_renewal
order by customer_id, occurred_at;

-- Per new customer: revenue / contribution within 30/60/90/180 days of the first order (+ maturity flags).
create or replace view analytics.v_customer_ltv as
select n.*,
  d.dim_creative, 
  (now() >= n.first_order_at + interval '30 days') as mature_30, (now() >= n.first_order_at + interval '60 days') as mature_60,
  (now() >= n.first_order_at + interval '90 days') as mature_90, (now() >= n.first_order_at + interval '180 days') as mature_180,
  x.rev_30, x.rev_60, x.rev_90, x.rev_180, x.contrib_30, x.contrib_60, x.contrib_90, x.contrib_180
from analytics.v_new_customers n
left join lateral (select creative_id as dim_creative from analytics.v_ad_dim a where a.ad_id = n.ad_id) d on true
left join lateral (
  select
   sum(o.revenue_eur - o.refunded_eur) filter (where o.occurred_at <= n.first_order_at + interval '30 days') as rev_30,
   sum(o.revenue_eur - o.refunded_eur) filter (where o.occurred_at <= n.first_order_at + interval '60 days') as rev_60,
   sum(o.revenue_eur - o.refunded_eur) filter (where o.occurred_at <= n.first_order_at + interval '90 days') as rev_90,
   sum(o.revenue_eur - o.refunded_eur) filter (where o.occurred_at <= n.first_order_at + interval '180 days') as rev_180,
   sum(o.contribution_eur) filter (where o.occurred_at <= n.first_order_at + interval '30 days') as contrib_30,
   sum(o.contribution_eur) filter (where o.occurred_at <= n.first_order_at + interval '60 days') as contrib_60,
   sum(o.contribution_eur) filter (where o.occurred_at <= n.first_order_at + interval '90 days') as contrib_90,
   sum(o.contribution_eur) filter (where o.occurred_at <= n.first_order_at + interval '180 days') as contrib_180
  from analytics.v_order_contribution o where o.customer_id = n.customer_id) x on true;

-- Spend by week x ad dimensions (the ad name convention).
create or replace view analytics.v_spend_week as
select date_trunc('week', s.day)::date as cohort_week, coalesce(d.market, s.market) as market, d.creative_id, d.angle, d.hook, d.format, d.arm, d.offer_id,
  sum(s.spend_eur) as spend_eur, sum(s.outbound_clicks) as outbound_clicks, sum(s.landing_page_views) as lpv, sum(s.add_to_cart) as atc, sum(s.initiate_checkout) as ic
from analytics.ad_spend_daily s join analytics.v_ad_dim d on d.ad_id = s.ad_id group by 1,2,3,4,5,6,7,8;

-- HEADLINE: weekly cohort acquisition + 30/60/90/180-day contribution ROAS by creative / angle / market / funnel arm / offer.
-- *_d columns are NULL until the whole cohort week is d days old (no extrapolation).
create or replace view analytics.v_cohort_roas as
with cust as (
  select cohort_week, market, creative_id, angle, hook, format, arm, offer_id,
    count(*) as new_customers, count(*) filter (where is_subscriber) as new_subscribers,
    sum(first_order_revenue_eur) as first_order_revenue_eur,
    sum(rev_30) as rev_30, sum(rev_60) as rev_60, sum(rev_90) as rev_90, sum(rev_180) as rev_180,
    sum(contrib_30) as contrib_30, sum(contrib_60) as contrib_60, sum(contrib_90) as contrib_90, sum(contrib_180) as contrib_180
  from analytics.v_customer_ltv group by 1,2,3,4,5,6,7,8)
select coalesce(c.cohort_week, s.cohort_week) as cohort_week, coalesce(c.market,s.market) as market, coalesce(c.creative_id,s.creative_id) as creative_id,
  coalesce(c.angle,s.angle) as angle, coalesce(c.hook,s.hook) as hook, coalesce(c.format,s.format) as format, coalesce(c.arm,s.arm) as arm, coalesce(c.offer_id,s.offer_id) as offer_id,
  coalesce(s.spend_eur,0) as spend_eur, coalesce(c.new_customers,0) as new_customers, coalesce(c.new_subscribers,0) as new_subscribers,
  round(s.spend_eur / nullif(c.new_customers,0), 2) as new_customer_cac,
  round(s.spend_eur / nullif(c.new_subscribers,0), 2) as subscriber_cac,
  round(c.new_subscribers::numeric / nullif(c.new_customers,0), 4) as take_rate,
  round(c.first_order_revenue_eur / nullif(c.new_customers,0), 2) as first_order_aov_eur,
  round(c.first_order_revenue_eur / nullif(s.spend_eur,0), 3) as roas_first_order,
  case when now() >= c.cohort_week + 7 + 30  then round(c.rev_30 / nullif(s.spend_eur,0),3) end as roas_30,
  case when now() >= c.cohort_week + 7 + 60  then round(c.rev_60 / nullif(s.spend_eur,0),3) end as roas_60,
  case when now() >= c.cohort_week + 7 + 90  then round(c.rev_90 / nullif(s.spend_eur,0),3) end as roas_90,
  case when now() >= c.cohort_week + 7 + 30  then round((c.contrib_30  - s.spend_eur)::numeric, 2) end as contribution_after_cac_30,
  case when now() >= c.cohort_week + 7 + 90  then round((c.contrib_90  - s.spend_eur)::numeric, 2) end as contribution_after_cac_90,
  case when now() >= c.cohort_week + 7 + 180 then round((c.contrib_180 - s.spend_eur)::numeric, 2) end as contribution_after_cac_180,
  case when now() >= c.cohort_week + 7 + 90  then round(c.contrib_90 / nullif(c.new_customers,0), 2) end as contribution_ltv_90_per_customer
from cust c full join analytics.v_spend_week s
  on s.cohort_week = c.cohort_week and s.market is not distinct from c.market and s.creative_id is not distinct from c.creative_id and s.angle is not distinct from c.angle
 and s.hook is not distinct from c.hook and s.format is not distinct from c.format and s.arm is not distinct from c.arm and s.offer_id is not distinct from c.offer_id;

-- Daily acquisition KPIs by market x arm x offer (checkout conversion uses Checkout Started events with the same attribution dims).
create or replace view analytics.v_kpi_daily as
with sp as (select s.day, coalesce(d.market,s.market) market, d.arm, d.offer_id, sum(s.spend_eur) spend_eur from analytics.ad_spend_daily s left join analytics.v_ad_dim d using (ad_id) group by 1,2,3,4),
 nc as (select first_order_at::date as day, market, arm, offer_id, count(*) new_customers, count(*) filter (where is_subscriber) subscribers, avg(first_order_revenue_eur) aov from analytics.v_new_customers group by 1,2,3,4),
 ck as (select e.occurred_at::date as day, e.market, coalesce(e.payload #>> '{experiment,arm}', a.experiment->>'arm') arm, e.payload #>> '{offer,offer_id}' offer_id, count(distinct e.payload #>> '{customer,id}') starts
        from public.dr_event_log e left join analytics.v_attribution a on a.attribution_id=e.attribution_id where e.name='Checkout Started' group by 1,2,3,4)
select coalesce(sp.day,nc.day,ck.day) as day, coalesce(sp.market,nc.market,ck.market) as market, coalesce(sp.arm,nc.arm,ck.arm) as arm, coalesce(sp.offer_id,nc.offer_id,ck.offer_id) as offer_id,
  sp.spend_eur, nc.new_customers, nc.subscribers, ck.starts as checkout_starts,
  round(sp.spend_eur/nullif(nc.new_customers,0),2) new_customer_cac, round(sp.spend_eur/nullif(nc.subscribers,0),2) subscriber_cac,
  round(nc.subscribers::numeric/nullif(nc.new_customers,0),4) take_rate, round(nc.aov,2) first_order_aov_eur,
  round(nc.new_customers::numeric/nullif(ck.starts,0),4) checkout_conversion
from sp full join nc on sp.day=nc.day and sp.market is not distinct from nc.market and sp.arm is not distinct from nc.arm and sp.offer_id is not distinct from nc.offer_id
        full join ck on ck.day=coalesce(sp.day,nc.day) and ck.market is not distinct from coalesce(sp.market,nc.market) and ck.arm is not distinct from coalesce(sp.arm,nc.arm) and ck.offer_id is not distinct from coalesce(sp.offer_id,nc.offer_id);

-- Renewal success by cohort month and tier: of subscriptions old enough for renewal k, share that completed it (dr_subscription.renewal_index).
-- renewal_proxy_30 = share still active (not cancelled/expired) 30 days after start = the 30-day proxy used by ritoraPolicy.ts.
create or replace view analytics.v_cohort_renewal as
select date_trunc('month', s.created_at)::date as cohort_month, s.market, s.offer_id, s.tier_id, s.attribution->>'creative_id' as creative_id, s.experiment->>'arm' as arm,
  count(*) as subscriptions,
  count(*) filter (where now() >= s.created_at + make_interval(days => s.cadence_days + 3)) as mature_for_renewal_1,
  count(*) filter (where now() >= s.created_at + make_interval(days => s.cadence_days + 3) and s.renewal_index >= 1) as renewed_1,
  round(count(*) filter (where now() >= s.created_at + make_interval(days => s.cadence_days + 3) and s.renewal_index >= 1)::numeric
        / nullif(count(*) filter (where now() >= s.created_at + make_interval(days => s.cadence_days + 3)),0), 4) as renewal_1_success_rate,
  count(*) filter (where now() >= s.created_at + make_interval(days => 2*s.cadence_days + 3)) as mature_for_renewal_2,
  round(count(*) filter (where now() >= s.created_at + make_interval(days => 2*s.cadence_days + 3) and s.renewal_index >= 2)::numeric
        / nullif(count(*) filter (where now() >= s.created_at + make_interval(days => 2*s.cadence_days + 3)),0), 4) as renewal_2_success_rate,
  count(*) filter (where now() >= s.created_at + interval '30 days') as mature_30,
  round(count(*) filter (where now() >= s.created_at + interval '30 days' and not (s.status in ('cancelled','expired') and s.cancelled_at < s.created_at + interval '30 days'))::numeric
        / nullif(count(*) filter (where now() >= s.created_at + interval '30 days'),0), 4) as renewal_proxy_30
from public.dr_subscription s group by 1,2,3,4,5,6;

-- Churn by cohort month: cumulative cancelled share at 30/60/90 days (mature subscriptions only) + reasons + involuntary (past_due -> cancelled).
create or replace view analytics.v_churn_cohort as
select date_trunc('month', s.created_at)::date as cohort_month, s.market, s.tier_id, count(*) as subscriptions,
  round(count(*) filter (where s.cancelled_at is not null and s.cancelled_at <= s.created_at + interval '30 days')::numeric / nullif(count(*) filter (where now() >= s.created_at + interval '30 days'),0),4) as churn_30,
  round(count(*) filter (where s.cancelled_at is not null and s.cancelled_at <= s.created_at + interval '60 days')::numeric / nullif(count(*) filter (where now() >= s.created_at + interval '60 days'),0),4) as churn_60,
  round(count(*) filter (where s.cancelled_at is not null and s.cancelled_at <= s.created_at + interval '90 days')::numeric / nullif(count(*) filter (where now() >= s.created_at + interval '90 days'),0),4) as churn_90,
  count(*) filter (where s.status='past_due' or s.first_failed_at is not null) as ever_payment_failed,
  count(*) filter (where s.cancel_reason = 'too_much_product') as cancelled_too_much_product,
  count(*) filter (where s.cancel_reason = 'too_expensive') as cancelled_too_expensive
from public.dr_subscription s group by 1,2,3;

-- Refund rate by cohort week x offer tier.
create or replace view analytics.v_refund_rate as
select n.cohort_week, n.market, n.offer_id, n.tier_id, count(*) as first_orders, count(*) filter (where r.order_id is not null) as refunded_first_orders,
  round(count(*) filter (where r.order_id is not null)::numeric / count(*), 4) as first_order_refund_rate, round(sum(coalesce(r.refunded_eur,0)),2) as refunded_eur
from analytics.v_new_customers n left join analytics.v_refunds r on r.order_id = n.first_order_id group by 1,2,3,4;

-- Cash payback: for each cohort week x market x arm, the first day-offset (5-day steps to 180) where cumulative contribution >= spend.
create or replace view analytics.v_cash_payback as
with g as (select n.customer_id, n.cohort_week, n.market, n.arm, n.first_order_at from analytics.v_new_customers n),
 curve as (select g.cohort_week, g.market, g.arm, d.day_offset, sum(o.contribution_eur) filter (where o.occurred_at <= g.first_order_at + make_interval(days => d.day_offset)) as cum_contribution
           from g cross join generate_series(0,180,5) as d(day_offset) join analytics.v_order_contribution o on o.customer_id = g.customer_id group by 1,2,3,4),
 sp as (select cohort_week, market, arm, sum(spend_eur) spend_eur from analytics.v_spend_week group by 1,2,3)
select c.cohort_week, c.market, c.arm, sp.spend_eur, min(c.day_offset) filter (where c.cum_contribution >= sp.spend_eur) as payback_day,
  max(c.cum_contribution) filter (where c.day_offset = 90) as contribution_90, max(c.cum_contribution) filter (where c.day_offset = 180) as contribution_180
from curve c join sp on sp.cohort_week=c.cohort_week and sp.market is not distinct from c.market and sp.arm is not distinct from c.arm
group by 1,2,3,4;
