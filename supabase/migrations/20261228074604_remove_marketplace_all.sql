-- Remove all marketplace schema, records, and database routines.
delete from public.notifications
where coalesce(notification_type,'') ilike '%marketplace%'
   or coalesce(target_path,'') ilike '%marketplace%';

drop table if exists
  public.marketplace_delivery_events,
  public.marketplace_payment_transactions,
  public.marketplace_shipments,
  public.marketplace_order_events,
  public.marketplace_order_items,
  public.marketplace_orders,
  public.marketplace_cart_items,
  public.marketplace_product_images,
  public.marketplace_favorites,
  public.marketplace_inquiries,
  public.marketplace_reports,
  public.marketplace_moderators,
  public.marketplace_products,
  public.marketplace_categories,
  public.marketplace_stores
cascade;

do $$
declare f record;
begin
  for f in
    select n.nspname as schema_name, p.proname as function_name,
           pg_get_function_identity_arguments(p.oid) as identity_args
    from pg_proc p
    join pg_namespace n on n.oid = p.pronamespace
    where n.nspname in ('public','private')
      and (p.proname ilike '%marketplace%' or p.proname = 'checkout_marketplace_cart')
  loop
    execute format('drop function if exists %I.%I(%s) cascade',
                   f.schema_name, f.function_name, f.identity_args);
  end loop;
end $$;
