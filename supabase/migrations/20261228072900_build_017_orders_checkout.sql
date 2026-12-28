-- Build 017 — Orders & Checkout
alter table public.marketplace_products add column if not exists stock_quantity integer not null default 1 check(stock_quantity between 0 and 100000);
create table public.marketplace_cart_items(user_id uuid not null references auth.users(id) on delete cascade,product_id uuid not null references public.marketplace_products(id) on delete cascade,quantity integer not null default 1 check(quantity between 1 and 99),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),primary key(user_id,product_id));
create table public.marketplace_orders(id uuid primary key default gen_random_uuid(),buyer_id uuid not null references auth.users(id) on delete restrict,seller_id uuid not null references auth.users(id) on delete restrict,status text not null default 'pending' check(status in ('pending','confirmed','processing','shipped','completed','cancelled','refund_requested','refunded')),payment_method text not null check(payment_method in ('cash_on_delivery','manual_transfer')),payment_status text not null default 'pending' check(payment_status in ('pending','paid','failed','refunded')),currency text not null check(currency in ('PHP','USD')),subtotal numeric(12,2) not null default 0 check(subtotal>=0),shipping_fee numeric(12,2) not null default 0 check(shipping_fee>=0),total numeric(12,2) not null default 0 check(total>=0),shipping_name text not null check(char_length(btrim(shipping_name)) between 2 and 120),phone text not null check(char_length(btrim(phone)) between 5 and 40),shipping_address text not null check(char_length(btrim(shipping_address)) between 5 and 500),shipping_city text not null check(char_length(btrim(shipping_city)) between 2 and 120),buyer_note text not null default '' check(char_length(buyer_note)<=1000),seller_note text not null default '' check(char_length(seller_note)<=1000),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),check(buyer_id<>seller_id));
create table public.marketplace_order_items(id uuid primary key default gen_random_uuid(),order_id uuid not null references public.marketplace_orders(id) on delete cascade,product_id uuid references public.marketplace_products(id) on delete set null,product_title text not null,unit_price numeric(12,2) not null check(unit_price>=0),quantity integer not null check(quantity between 1 and 99),line_total numeric(12,2) not null check(line_total>=0),created_at timestamptz not null default now());
create table public.marketplace_order_events(id uuid primary key default gen_random_uuid(),order_id uuid not null references public.marketplace_orders(id) on delete cascade,actor_id uuid references auth.users(id) on delete set null,from_status text,to_status text not null,note text not null default '' check(char_length(note)<=1000),created_at timestamptz not null default now());
create index marketplace_cart_user_updated_idx on public.marketplace_cart_items(user_id,updated_at desc);
create index marketplace_orders_buyer_idx on public.marketplace_orders(buyer_id,created_at desc);
create index marketplace_orders_seller_idx on public.marketplace_orders(seller_id,status,created_at desc);
create index marketplace_order_items_order_idx on public.marketplace_order_items(order_id);
create index marketplace_order_events_order_idx on public.marketplace_order_events(order_id,created_at);
create or replace function private.enforce_marketplace_product() returns trigger language plpgsql set search_path='' as $$ begin
 if tg_op='INSERT' then if new.seller_id<>(select auth.uid()) then raise exception 'Products must be created for your own seller account';end if;return new;
 elsif tg_op='UPDATE' then if new.id<>old.id or new.seller_id<>old.seller_id then raise exception 'Product ownership cannot be changed';end if;
 if old.status='removed' and not private.is_marketplace_moderator() then raise exception 'Removed listings cannot be edited';end if;
 if new.status='removed' and not private.is_marketplace_moderator() then raise exception 'Only marketplace moderators can remove listings';end if;
 if old.seller_id<>(select auth.uid()) and not private.is_marketplace_moderator() then raise exception 'Only the seller can edit this listing';end if;new.updated_at:=now();return new;
 elsif tg_op='DELETE' then if old.seller_id<>(select auth.uid()) and not private.is_marketplace_moderator() then raise exception 'Only the seller or a moderator can delete this listing';end if;return old;end if;return coalesce(new,old);end; $$;
create or replace function private.record_marketplace_order_event() returns trigger language plpgsql security definer set search_path='' as $$ begin
 if tg_op='INSERT' then insert into public.marketplace_order_events(order_id,actor_id,from_status,to_status,note) values(new.id,(select auth.uid()),null,new.status,'Order placed');
 elsif new.status is distinct from old.status then insert into public.marketplace_order_events(order_id,actor_id,from_status,to_status,note) values(new.id,(select auth.uid()),old.status,new.status,'Order status updated');end if;return new;end; $$;
revoke all on function private.record_marketplace_order_event() from public,anon,authenticated;
create trigger marketplace_order_events_record after insert or update of status on public.marketplace_orders for each row execute function private.record_marketplace_order_event();
create or replace function private.enforce_marketplace_order_update() returns trigger language plpgsql set search_path='' as $$ declare u uuid := (select auth.uid());begin
 if new.id<>old.id or new.buyer_id<>old.buyer_id or new.seller_id<>old.seller_id or new.payment_method<>old.payment_method or new.currency<>old.currency or new.subtotal<>old.subtotal or new.shipping_fee<>old.shipping_fee or new.total<>old.total or new.shipping_name<>old.shipping_name or new.phone<>old.phone or new.shipping_address<>old.shipping_address or new.shipping_city<>old.shipping_city then raise exception 'Order details cannot be changed';end if;
 if new.status is distinct from old.status then
 if u=old.seller_id then if not ((old.status='pending' and new.status in ('confirmed','cancelled')) or (old.status='confirmed' and new.status in ('processing','cancelled')) or (old.status='processing' and new.status='shipped')) then raise exception 'Invalid seller order status transition';end if;
 elsif u=old.buyer_id then if not ((old.status='pending' and new.status='cancelled') or (old.status='shipped' and new.status='completed') or (old.status='completed' and new.status='refund_requested')) then raise exception 'Invalid buyer order status transition';end if;else raise exception 'Only order participants can update an order';end if;end if;
 if new.payment_status is distinct from old.payment_status and (u<>old.seller_id or not ((old.payment_status='pending' and new.payment_status in ('paid','failed')) or (old.payment_status='paid' and new.payment_status='refunded'))) then raise exception 'Invalid payment status transition';end if;
 new.updated_at:=now();return new;end; $$;
revoke all on function private.enforce_marketplace_order_update() from public,anon,authenticated;
create trigger marketplace_orders_enforce_update before update on public.marketplace_orders for each row execute function private.enforce_marketplace_order_update();
create or replace function private.checkout_marketplace_cart(p_items jsonb,p_shipping_name text,p_phone text,p_shipping_address text,p_shipping_city text,p_payment_method text,p_buyer_note text default '') returns jsonb language plpgsql security definer set search_path='' as $$ declare
 u uuid := (select auth.uid()); seller uuid; oid uuid; item record; product public.marketplace_products%rowtype; v_subtotal numeric(12,2); result jsonb := '[]'::jsonb; n integer;
begin
 if u is null then raise exception 'Sign in before checkout';end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>25 then raise exception 'Cart must contain 1 to 25 products';end if;
 if char_length(btrim(coalesce(p_shipping_name,''))) not between 2 and 120 or char_length(btrim(coalesce(p_phone,''))) not between 5 and 40 or char_length(btrim(coalesce(p_shipping_address,''))) not between 5 and 500 or char_length(btrim(coalesce(p_shipping_city,''))) not between 2 and 120 then raise exception 'Complete all shipping details';end if;
 if p_payment_method not in ('cash_on_delivery','manual_transfer') or char_length(coalesce(p_buyer_note,''))>1000 then raise exception 'Invalid payment method or order note';end if;
 select count(*) into n from jsonb_array_elements(p_items);if (select count(distinct x->>'product_id') from jsonb_array_elements(p_items) x)<>n then raise exception 'Duplicate products in cart';end if;
 perform set_config('app.marketplace_checkout','on',true);
 for seller in select distinct p.seller_id from jsonb_array_elements(p_items) x join public.marketplace_products p on p.id=(x->>'product_id')::uuid order by p.seller_id loop
 if seller=u then raise exception 'Cannot buy your own listing';end if;
 insert into public.marketplace_orders(buyer_id,seller_id,payment_method,currency,shipping_name,phone,shipping_address,shipping_city,buyer_note) values(u,seller,p_payment_method,'PHP',btrim(p_shipping_name),btrim(p_phone),btrim(p_shipping_address),btrim(p_shipping_city),coalesce(p_buyer_note,'')) returning id into oid;
 v_subtotal:=0;
 for item in select (x->>'product_id')::uuid product_id,(x->>'quantity')::integer quantity from jsonb_array_elements(p_items) x join public.marketplace_products p on p.id=(x->>'product_id')::uuid where p.seller_id=seller order by p.id loop
 if item.quantity not between 1 and 99 then raise exception 'Invalid cart quantity';end if;
 select * into product from public.marketplace_products where id=item.product_id for update;
 if not found or product.status<>'active' then raise exception 'Product is unavailable';end if;
 if product.stock_quantity<item.quantity then raise exception 'Insufficient stock for %',product.title;end if;
 update public.marketplace_products set stock_quantity=stock_quantity-item.quantity,status=case when stock_quantity-item.quantity=0 then 'sold' else status end where id=product.id;
 insert into public.marketplace_order_items(order_id,product_id,product_title,unit_price,quantity,line_total) values(oid,product.id,product.title,product.price,item.quantity,product.price*item.quantity);
 v_subtotal:=v_subtotal+product.price*item.quantity;end loop;
 update public.marketplace_orders set subtotal=v_subtotal,total=v_subtotal where id=oid;
 result:=result||jsonb_build_array(jsonb_build_object('order_id',oid,'seller_id',seller,'total',subtotal));end loop;
 if jsonb_array_length(result)=0 then raise exception 'No valid products';end if;
 delete from public.marketplace_cart_items where user_id=u;return result;end; $$;
revoke all on function private.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) from public,anon;
grant execute on function private.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) to authenticated;
create or replace function public.checkout_marketplace_cart(p_items jsonb,p_shipping_name text,p_phone text,p_shipping_address text,p_shipping_city text,p_payment_method text,p_buyer_note text default '') returns jsonb language sql security invoker set search_path='' as $$ select private.checkout_marketplace_cart(p_items,p_shipping_name,p_phone,p_shipping_address,p_shipping_city,p_payment_method,p_buyer_note); $$;
revoke all on function public.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) from public,anon;
grant execute on function public.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) to authenticated;
alter table public.marketplace_cart_items enable row level security;alter table public.marketplace_orders enable row level security;alter table public.marketplace_order_items enable row level security;alter table public.marketplace_order_events enable row level security;
create policy "Users manage own marketplace cart" on public.marketplace_cart_items for all to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()) and exists(select 1 from public.marketplace_products p where p.id=product_id and p.status='active' and p.seller_id<>(select auth.uid())));
create policy "Buyers and sellers view their orders" on public.marketplace_orders for select to authenticated using(buyer_id=(select auth.uid()) or seller_id=(select auth.uid()));
create policy "Order participants update permitted order states" on public.marketplace_orders for update to authenticated using(buyer_id=(select auth.uid()) or seller_id=(select auth.uid())) with check(buyer_id=(select auth.uid()) or seller_id=(select auth.uid()));
create policy "Order participants view order items" on public.marketplace_order_items for select to authenticated using(exists(select 1 from public.marketplace_orders o where o.id=order_id and (o.buyer_id=(select auth.uid()) or o.seller_id=(select auth.uid()))));
create policy "Order participants view order events" on public.marketplace_order_events for select to authenticated using(exists(select 1 from public.marketplace_orders o where o.id=order_id and (o.buyer_id=(select auth.uid()) or o.seller_id=(select auth.uid()))));
revoke all on table public.marketplace_cart_items,public.marketplace_orders,public.marketplace_order_items,public.marketplace_order_events from anon,authenticated,public;
grant select,insert,update,delete on public.marketplace_cart_items to authenticated;grant select,update on public.marketplace_orders to authenticated;grant select on public.marketplace_order_items,public.marketplace_order_events to authenticated;
do $$ begin if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='marketplace_orders') then alter publication supabase_realtime add table public.marketplace_orders;end if;if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='marketplace_cart_items') then alter publication supabase_realtime add table public.marketplace_cart_items;end if;end $$;
