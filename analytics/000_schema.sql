-- DAT Commerce analytics (Growth stream). Read-only views over the Medusa Postgres + two small tables this folder owns.
-- Apply: psql "$DATABASE_URL" -f 000_schema.sql -f 010_views.sql   (idempotent; never alters Medusa tables).
-- Reportslayer / dashboards CONSUME these views; they are not the source of truth (Medusa tables + dr_event_log are).
create schema if not exists analytics;

-- Contract: one row per ad per day, loaded by a Meta/TikTok API job (Growth scripts, not Medusa). PK = (day, platform, ad_id).
create table if not exists analytics.ad_spend_daily (
  day            date        not null,
  platform       text        not null check (platform in ('meta','tiktok')),
  account_id     text        not null,
  campaign_id    text,
  adset_id       text,
  ad_id          text        not null,
  campaign_name  text,
  adset_name     text,
  ad_name        text,                       -- RIT|ES|RLX|RIT-RLX-ES-01|angle|H01|NAT|D|ritora-relax@3 (campaign/structure.json)
  page_id        text,                       -- publishing identity
  market         text check (market in ('es','fr')),
  spend          numeric(12,4) not null,     -- account currency
  currency       text not null default 'EUR',
  spend_eur      numeric(12,4) not null,     -- converted at load time (fx stored)
  fx_to_eur      numeric(12,6) not null default 1,
  impressions    bigint, clicks bigint, outbound_clicks bigint, landing_page_views bigint,
  add_to_cart    integer, initiate_checkout integer,
  purchases_reported integer, purchase_value_reported numeric(12,2),   -- platform-reported, diagnostics only
  loaded_at      timestamptz not null default now(),
  primary key (day, platform, ad_id)
);
create index if not exists ad_spend_daily_ad on analytics.ad_spend_daily (ad_id);

-- Assumed unit costs (replace rows with actuals from datgummyos Finance / PSP exports). Same defaults as economics/inputs.json.
create table if not exists analytics.cost_assumption (key text primary key, value numeric not null, note text);
insert into analytics.cost_assumption (key, value, note) values
  ('cogs_per_pouch', 2.00, 'owner-stated'),
  ('packaging_per_order', 0.60, 'assumed'), ('pick_pack_per_order', 1.80, 'assumed'), ('support_per_order', 0.25, 'assumed'),
  ('psp_pct', 0.0225, 'assumed blended card/PayPal %'), ('psp_fixed', 0.27, 'assumed blended fixed fee'), ('billing_pct_recurring', 0.007, 'assumed'),
  ('vat_rate', 0.0, 'owner 2026-12-05: ignore VAT for now; set to the confirmed blended rate later')
on conflict (key) do nothing;
create table if not exists analytics.carrier_cost (pouches int primary key, eur numeric not null);
insert into analytics.carrier_cost values (1,3.6),(2,3.7),(3,3.8),(4,3.9),(5,4.0),(6,4.0),(10,4.4) on conflict do nothing;
