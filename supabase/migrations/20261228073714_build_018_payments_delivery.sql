-- Build 018: payment transaction records, webhook ingestion, shipping and tracking.
alter table public.marketplace_stores add column if not exists default_shipping_fee numeric(12,2) not null default 0 check(default_shipping_fee>=0 and default_shipping_fee<=1000000);
create table if not exists public.marketplace_payment_transactions (
 id uuid primary key default gen_random_uuid(), order_id uuid not null references public.marketplace_orders(id) on delete cascade,
 provider text not null default 'manual' check(provider in ('manual','cod','paymongo','xendit','maya','other')),
 provider_reference text, provider_event_id text, amount numeric(12,2) not null check(amount>=0), currency text not null,
 status text not null default 'pending' check(status in ('pending','authorized','paid','failed','refunded','partially_refunded')),
 payment_method text not null, receipt_number text not null unique default ('OMNI-'||upper(substr(replace(gen_random_uuid()::text,'-',''),1,12))),
 metadata jsonb not null default '{}'::jsonb, created_at timestamptz not null default now(), updated_at timestamptz not null default now(), unique(provider,provider_event_id)
);
create index if not exists marketplace_payment_transactions_order_idx on public.marketplace_payment_transactions(order_id,created_at desc);
create index if not exists marketplace_payment_transactions_provider_ref_idx on public.marketplace_payment_transactions(provider,provider_reference) where provider_reference is not null;
create table if not exists public.marketplace_shipments (
 id uuid primary key default gen_random_uuid(), order_id uuid not null unique references public.marketplace_orders(id) on delete cascade,
 carrier text not null default '', tracking_number text not null default '', tracking_url text not null default '',
 status text not null default 'pending' check(status in ('pending','ready_for_pickup','picked_up','in_transit','out_for_delivery','delivered','delivery_failed','returned')),
 shipped_at timestamptz, delivered_at timestamptz, estimated_delivery_at timestamptz, updated_by uuid references auth.users(id) on delete set null,
 created_at timestamptz not null default now(), updated_at timestamptz not null default now(), check(tracking_url='' or tracking_url~'^https://')
);
create index if not exists marketplace_shipments_status_idx on public.marketplace_shipments(status,updated_at desc);
create table if not exists public.marketplace_delivery_events (
 id uuid primary key default gen_random_uuid(), shipment_id uuid not null references public.marketplace_shipments(id) on delete cascade,
 status text not null, note text not null default '', location text not null default '', actor_id uuid references auth.users(id) on delete set null, created_at timestamptz not null default now()
);
create index if not exists marketplace_delivery_events_shipment_idx on public.marketplace_delivery_events(shipment_id,created_at);
alter table public.marketplace_payment_transactions enable row level security;
alter table public.marketplace_shipments enable row level security;
alter table public.marketplace_delivery_events enable row level security;
drop policy if exists "Order parties view payment transactions" on public.marketplace_payment_transactions;
create policy "Order parties view payment transactions" on public.marketplace_payment_transactions for select to authenticated using(exists(select 1 from public.marketplace_orders o where o.id=order_id and (o.buyer_id=(select auth.uid()) or o.seller_id=(select auth.uid()))));
drop policy if exists "Order parties view shipments" on public.marketplace_shipments;
create policy "Order parties view shipments" on public.marketplace_shipments for select to authenticated using(exists(select 1 from public.marketplace_orders o where o.id=order_id and (o.buyer_id=(select auth.uid()) or o.seller_id=(select auth.uid()))));
drop policy if exists "Seller manages shipment" on public.marketplace_shipments;
create policy "Seller manages shipment" on public.marketplace_shipments for all to authenticated using(exists(select 1 from public.marketplace_orders o where o.id=order_id and o.seller_id=(select auth.uid()))) with check(exists(select 1 from public.marketplace_orders o where o.id=order_id and o.seller_id=(select auth.uid())));
drop policy if exists "Order parties view delivery events" on public.marketplace_delivery_events;
create policy "Order parties view delivery events" on public.marketplace_delivery_events for select to authenticated using(exists(select 1 from public.marketplace_shipments s join public.marketplace_orders o on o.id=s.order_id where s.id=shipment_id and (o.buyer_id=(select auth.uid()) or o.seller_id=(select auth.uid()))));
drop policy if exists "Seller adds delivery events" on public.marketplace_delivery_events;
create policy "Seller adds delivery events" on public.marketplace_delivery_events for insert to authenticated with check(actor_id=(select auth.uid()) and exists(select 1 from public.marketplace_shipments s join public.marketplace_orders o on o.id=s.order_id where s.id=shipment_id and o.seller_id=(select auth.uid())));
revoke all on public.marketplace_payment_transactions from anon,authenticated; grant select on public.marketplace_payment_transactions to authenticated;
revoke all on public.marketplace_shipments from anon,authenticated; grant select,insert,update on public.marketplace_shipments to authenticated;
revoke all on public.marketplace_delivery_events from anon,authenticated; grant select,insert on public.marketplace_delivery_events to authenticated;
create or replace function public.record_marketplace_payment_event(p_order_id uuid,p_provider text,p_provider_event_id text,p_provider_reference text,p_status text,p_amount numeric,p_currency text,p_payment_method text,p_metadata jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_tx public.marketplace_payment_transactions%rowtype; v_order public.marketplace_orders%rowtype;
begin
 if p_provider not in ('paymongo','xendit','maya','other') or p_status not in ('authorized','paid','failed','refunded','partially_refunded') then raise exception 'Unsupported provider or payment status'; end if;
 if p_provider_event_id is null or length(p_provider_event_id) not between 1 and 200 then raise exception 'A provider event ID is required'; end if;
 select * into v_order from public.marketplace_orders where id=p_order_id for update;
 if not found then raise exception 'Order not found'; end if;
 if p_currency<>v_order.currency or p_amount<>v_order.total then raise exception 'Payment amount or currency does not match the order'; end if;
 insert into public.marketplace_payment_transactions(order_id,provider,provider_reference,provider_event_id,amount,currency,status,payment_method,metadata)
 values(p_order_id,p_provider,p_provider_reference,p_provider_event_id,p_amount,p_currency,p_status,coalesce(p_payment_method,'online'),coalesce(p_metadata,'{}'::jsonb))
 on conflict(provider,provider_event_id) do nothing returning * into v_tx;
 if v_tx.id is null then select * into v_tx from public.marketplace_payment_transactions where provider=p_provider and provider_event_id=p_provider_event_id; return jsonb_build_object('accepted',true,'duplicate',true,'transaction_id',v_tx.id,'status',v_tx.status); end if;
 if p_status='paid' then update public.marketplace_orders set payment_status='paid',updated_at=now() where id=p_order_id and payment_status in ('pending','failed');
 elsif p_status='failed' then update public.marketplace_orders set payment_status='failed',updated_at=now() where id=p_order_id and payment_status='pending';
 elsif p_status='refunded' then update public.marketplace_orders set payment_status='refunded',updated_at=now() where id=p_order_id and payment_status in ('paid','pending'); end if;
 return jsonb_build_object('accepted',true,'duplicate',false,'transaction_id',v_tx.id,'status',v_tx.status);
end; $$;
revoke all on function public.record_marketplace_payment_event(uuid,text,text,text,text,numeric,text,text,jsonb) from public,anon,authenticated;
grant execute on function public.record_marketplace_payment_event(uuid,text,text,text,text,numeric,text,text,jsonb) to service_role;
create or replace function private.checkout_marketplace_cart(p_items jsonb,p_shipping_name text,p_phone text,p_shipping_address text,p_shipping_city text,p_payment_method text,p_buyer_note text default '')
returns jsonb language plpgsql security definer set search_path='' as $$
declare v_uid uuid:=(select auth.uid()); v_seller uuid; v_currency text; v_order uuid; v_item record; v_product public.marketplace_products%rowtype; v_subtotal numeric(12,2); v_shipping_fee numeric(12,2); v_result jsonb:='[]'::jsonb; v_count integer;
begin
 if v_uid is null then raise exception 'Sign in before checkout'; end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>25 then raise exception 'Your cart must contain 1 to 25 products'; end if;
 if char_length(btrim(coalesce(p_shipping_name,''))) not between 2 and 120 or char_length(btrim(coalesce(p_phone,''))) not between 5 and 40 or char_length(btrim(coalesce(p_shipping_address,''))) not between 5 and 500 or char_length(btrim(coalesce(p_shipping_city,''))) not between 2 and 120 then raise exception 'Complete all shipping details'; end if;
 if p_payment_method not in ('cash_on_delivery','manual_transfer') or char_length(coalesce(p_buyer_note,''))>1000 then raise exception 'Invalid payment method or order note'; end if;
 select count(*) into v_count from jsonb_array_elements(p_items);
 if (select count(distinct(x->>'product_id')) from jsonb_array_elements(p_items)x)<>v_count then raise exception 'Remove duplicate products from your cart'; end if;
 perform set_config('app.marketplace_checkout','on',true);
 for v_seller,v_currency in select distinct p.seller_id,p.currency from jsonb_array_elements(p_items)x join public.marketplace_products p on p.id=(x->>'product_id')::uuid order by p.seller_id,p.currency loop
  if v_seller=v_uid then raise exception 'You cannot buy your own listing'; end if;
  select coalesce(default_shipping_fee,0) into v_shipping_fee from public.marketplace_stores where seller_id=v_seller; v_shipping_fee:=coalesce(v_shipping_fee,0);
  insert into public.marketplace_orders(buyer_id,seller_id,payment_method,currency,shipping_name,phone,shipping_address,shipping_city,buyer_note,shipping_fee)
  values(v_uid,v_seller,p_payment_method,v_currency,btrim(p_shipping_name),btrim(p_phone),btrim(p_shipping_address),btrim(p_shipping_city),coalesce(p_buyer_note,''),v_shipping_fee) returning id into v_order;
  v_subtotal:=0;
  for v_item in select(x->>'product_id')::uuid as product_id,(x->>'quantity')::integer as quantity from jsonb_array_elements(p_items)x join public.marketplace_products p on p.id=(x->>'product_id')::uuid where p.seller_id=v_seller and p.currency=v_currency order by p.id loop
   if v_item.quantity not between 1 and 99 then raise exception 'Invalid cart quantity'; end if;
   select * into v_product from public.marketplace_products where id=v_item.product_id for update;
   if not found or v_product.status<>'active' then raise exception 'A product is no longer available'; end if;
   if v_product.stock_quantity<v_item.quantity then raise exception 'Insufficient stock for %',v_product.title; end if;
   update public.marketplace_products set stock_quantity=stock_quantity-v_item.quantity,status=case when stock_quantity-v_item.quantity=0 then 'sold' else status end where id=v_product.id;
   insert into public.marketplace_order_items(order_id,product_id,product_title,unit_price,quantity,line_total) values(v_order,v_product.id,v_product.title,v_product.price,v_item.quantity,v_product.price*v_item.quantity);
   v_subtotal:=v_subtotal+(v_product.price*v_item.quantity);
  end loop;
  update public.marketplace_orders set subtotal=v_subtotal,total=v_subtotal+v_shipping_fee where id=v_order;
  insert into public.marketplace_payment_transactions(order_id,provider,amount,currency,status,payment_method) values(v_order,case when p_payment_method='cash_on_delivery' then 'cod' else 'manual' end,v_subtotal+v_shipping_fee,v_currency,'pending',p_payment_method);
  insert into public.marketplace_shipments(order_id,status) values(v_order,'pending');
  v_result:=v_result||jsonb_build_array(jsonb_build_object('order_id',v_order,'seller_id',v_seller,'subtotal',v_subtotal,'shipping_fee',v_shipping_fee,'total',v_subtotal+v_shipping_fee,'currency',v_currency));
 end loop;
 if jsonb_array_length(v_result)=0 then raise exception 'No valid products found in your cart'; end if;
 delete from public.marketplace_cart_items where user_id=v_uid; return v_result;
end; $$;
