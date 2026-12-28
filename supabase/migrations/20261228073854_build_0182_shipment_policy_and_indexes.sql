-- Separate shipment SELECT/INSERT/UPDATE policies and index new foreign keys.
drop policy if exists "Seller manages shipment" on public.marketplace_shipments;
create policy "Seller inserts shipment" on public.marketplace_shipments for insert to authenticated
with check(exists(select 1 from public.marketplace_orders o where o.id=order_id and o.seller_id=(select auth.uid())));
create policy "Seller updates shipment" on public.marketplace_shipments for update to authenticated
using(exists(select 1 from public.marketplace_orders o where o.id=order_id and o.seller_id=(select auth.uid())))
with check(exists(select 1 from public.marketplace_orders o where o.id=order_id and o.seller_id=(select auth.uid())));
create index if not exists marketplace_shipments_updated_by_idx on public.marketplace_shipments(updated_by);
create index if not exists marketplace_delivery_events_actor_idx on public.marketplace_delivery_events(actor_id);
create index if not exists marketplace_cart_items_product_idx on public.marketplace_cart_items(product_id);