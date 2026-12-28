-- Build 017.1 — restore reserved stock on cancellation and permit cart owners to inspect their own unavailable items.
create or replace function private.enforce_marketplace_product() returns trigger language plpgsql set search_path='' as $$ begin
 if tg_op='INSERT' then if new.seller_id<>(select auth.uid()) then raise exception 'Products must be created for your own seller account';end if;return new;
 elsif tg_op='UPDATE' then if new.id<>old.id or new.seller_id<>old.seller_id then raise exception 'Product ownership cannot be changed';end if;
 if current_setting('app.marketplace_checkout',true)='on' and new.stock_quantity is distinct from old.stock_quantity and new.stock_quantity>=0 then new.updated_at:=now();return new;end if;
 if old.status='removed' and not private.is_marketplace_moderator() then raise exception 'Removed listings cannot be edited';end if;
 if new.status='removed' and not private.is_marketplace_moderator() then raise exception 'Only marketplace moderators can remove listings';end if;
 if old.seller_id<>(select auth.uid()) and not private.is_marketplace_moderator() then raise exception 'Only the seller can edit this listing';end if;new.updated_at:=now();return new;
 elsif tg_op='DELETE' then if old.seller_id<>(select auth.uid()) and not private.is_marketplace_moderator() then raise exception 'Only the seller or a moderator can delete this listing';end if;return old;end if;return coalesce(new,old);end; $$;
create or replace function private.record_marketplace_order_event() returns trigger language plpgsql security definer set search_path='' as $$ declare i record;begin
 if tg_op='INSERT' then insert into public.marketplace_order_events(order_id,actor_id,from_status,to_status,note) values(new.id,(select auth.uid()),null,new.status,'Order placed');
 elsif new.status is distinct from old.status then insert into public.marketplace_order_events(order_id,actor_id,from_status,to_status,note) values(new.id,(select auth.uid()),old.status,new.status,'Order status updated');
 if new.status='cancelled' then perform set_config('app.marketplace_checkout','on',true);for i in select product_id,quantity from public.marketplace_order_items where order_id=new.id and product_id is not null loop update public.marketplace_products set stock_quantity=stock_quantity+i.quantity,status=case when status='sold' then 'active' else status end where id=i.product_id;end loop;end if;end if;return new;end; $$;
drop policy if exists "Active listings are visible to signed-in users" on public.marketplace_products;
create policy "Active listings and own cart products are visible" on public.marketplace_products for select to authenticated using(status='active' or seller_id=(select auth.uid()) or private.is_marketplace_moderator() or exists(select 1 from public.marketplace_cart_items c where c.product_id=id and c.user_id=(select auth.uid())));
