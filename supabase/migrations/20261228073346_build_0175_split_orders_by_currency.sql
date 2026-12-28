-- Build 017.5 — split seller orders by currency so an order total never mixes currencies.
create or replace function private.checkout_marketplace_cart(p_items jsonb,p_shipping_name text,p_phone text,p_shipping_address text,p_shipping_city text,p_payment_method text,p_buyer_note text default '') returns jsonb language plpgsql security definer set search_path='' as $$
declare u uuid := (select auth.uid());seller uuid;currency_code text;oid uuid;item record;product public.marketplace_products%rowtype;v_subtotal numeric(12,2);result jsonb:='[]'::jsonb;n integer;
begin
 if u is null then raise exception 'Sign in before checkout';end if;
 if jsonb_typeof(p_items)<>'array' or jsonb_array_length(p_items)<1 or jsonb_array_length(p_items)>25 then raise exception 'Cart must contain 1 to 25 products';end if;
 if char_length(btrim(coalesce(p_shipping_name,''))) not between 2 and 120 or char_length(btrim(coalesce(p_phone,''))) not between 5 and 40 or char_length(btrim(coalesce(p_shipping_address,''))) not between 5 and 500 or char_length(btrim(coalesce(p_shipping_city,''))) not between 2 and 120 then raise exception 'Complete all shipping details';end if;
 if p_payment_method not in ('cash_on_delivery','manual_transfer') or char_length(coalesce(p_buyer_note,''))>1000 then raise exception 'Invalid payment method or order note';end if;
 select count(*) into n from jsonb_array_elements(p_items);if (select count(distinct x->>'product_id') from jsonb_array_elements(p_items) x)<>n then raise exception 'Duplicate products in cart';end if;
 perform set_config('app.marketplace_checkout','on',true);
 for seller,currency_code in select distinct p.seller_id,p.currency from jsonb_array_elements(p_items) x join public.marketplace_products p on p.id=(x->>'product_id')::uuid order by p.seller_id,p.currency loop
 if seller=u then raise exception 'Cannot buy your own listing';end if;
 insert into public.marketplace_orders(buyer_id,seller_id,payment_method,currency,shipping_name,phone,shipping_address,shipping_city,buyer_note) values(u,seller,p_payment_method,currency_code,btrim(p_shipping_name),btrim(p_phone),btrim(p_shipping_address),btrim(p_shipping_city),coalesce(p_buyer_note,'')) returning id into oid;
 v_subtotal:=0;
 for item in select (x->>'product_id')::uuid product_id,(x->>'quantity')::integer quantity from jsonb_array_elements(p_items) x join public.marketplace_products p on p.id=(x->>'product_id')::uuid where p.seller_id=seller and p.currency=currency_code order by p.id loop
 if item.quantity not between 1 and 99 then raise exception 'Invalid cart quantity';end if;
 select * into product from public.marketplace_products where id=item.product_id for update;
 if not found or product.status<>'active' then raise exception 'Product unavailable';end if;
 if product.stock_quantity<item.quantity then raise exception 'Insufficient stock for %',product.title;end if;
 update public.marketplace_products set stock_quantity=stock_quantity-item.quantity,status=case when stock_quantity-item.quantity=0 then 'sold' else status end where id=product.id;
 insert into public.marketplace_order_items(order_id,product_id,product_title,unit_price,quantity,line_total) values(oid,product.id,product.title,product.price,item.quantity,product.price*item.quantity);
 v_subtotal:=v_subtotal+product.price*item.quantity;end loop;
 update public.marketplace_orders set subtotal=v_subtotal,total=v_subtotal where id=oid;
 result:=result||jsonb_build_array(jsonb_build_object('order_id',oid,'seller_id',seller,'total',v_subtotal,'currency',currency_code));end loop;
 if jsonb_array_length(result)=0 then raise exception 'No valid products';end if;
 delete from public.marketplace_cart_items where user_id=u;return result;end; $$;
revoke all on function private.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) from public,anon;
grant execute on function private.checkout_marketplace_cart(jsonb,text,text,text,text,text,text) to authenticated;
