-- Stub of the two Medusa tables (columns used by the views) + a tiny dataset. Test only: never run against Medusa.
insert into analytics.ad_spend_daily (day,platform,account_id,ad_id,ad_name,market,spend,spend_eur,outbound_clicks,landing_page_views,add_to_cart,initiate_checkout)
 select (now() - interval '40 days')::date + g, 'meta','act1','ad1','RIT|ES|RLX|RIT-RLX-ES-01|evening-ritual|H01|NAT|D|ritora-relax@3','es', 100,100, 50,40,10,5 from generate_series(0,0) g;
-- 3 customers acquired ~38 days ago via ad1: c1 subscriber (2+1) renews once, c2 one-time, c3 subscriber cancels in 10 days
do $$ declare t0 timestamptz := now() - interval '38 days'; begin
 insert into public.dr_subscription values ('s1','es','ritora-relax','2+1','active',30,1,t0,null,null,null,'a1','{"ad_id":"ad1","creative_id":"RIT-RLX-ES-01","angle":"evening-ritual","hook":"H01","format":"NAT"}','{"arm":"D"}'),
   ('s3','es','ritora-relax','1x','cancelled',30,0,t0,t0+interval '10 days','too_much_product',null,'a3','{"ad_id":"ad1","creative_id":"RIT-RLX-ES-01"}','{"arm":"D"}');
 insert into public.dr_event_log (event_id,name,market,order_id,subscription_id,attribution_id,value_minor,occurred_at,payload) values
 ('e1','Order Placed','es','o1','s1','a1',4999,t0,'{"customer":{"id":"c1"},"items":[{"sku":"x","qty":3}],"offer":{"offer_id":"ritora-relax","version":3,"tier_id":"2+1","purchase":"subscription"},"renewal_index":0}'),
 ('e2','Order Placed','es','o2',null,null,7499,t0,'{"customer":{"id":"c2"},"items":[{"sku":"x","qty":3}],"offer":{"offer_id":"ritora-relax","version":3,"tier_id":"2+1","purchase":"one_time"},"attribution":{"ad_id":"ad1","creative_id":"RIT-RLX-ES-01","angle":"evening-ritual","hook":"H01","format":"NAT"},"experiment":{"arm":"D"}}'),
 ('e3','Order Placed','es','o3','s3','a3',3299,t0,'{"customer":{"id":"c3"},"items":[{"sku":"x","qty":1}],"offer":{"offer_id":"ritora-relax","version":3,"tier_id":"1x","purchase":"subscription"}}'),
 ('e4','Renewal Succeeded','es','o4','s1','a1',6999,t0+interval '30 days','{"customer":{"id":"c1"},"items":[{"sku":"x","qty":3}],"renewal_index":1}'),
 ('e5','Order Refunded','es','o3',null,null,3299,t0+interval '5 days','{}'),
 ('e6','Checkout Started','es',null,null,'a1',null,t0,'{"customer":{"id":"c1"},"offer":{"offer_id":"ritora-relax"},"experiment":{"arm":"D"}}'),
 ('e7','Checkout Started','es',null,null,null,null,t0,'{"customer":{"id":"c9"},"offer":{"offer_id":"ritora-relax"},"experiment":{"arm":"D"}}');
end $$;
