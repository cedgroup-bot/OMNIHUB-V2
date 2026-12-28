-- Build 019: marketplace activity notifications and seller analytics support.
create or replace function private.notify_marketplace_activity()
returns trigger
language plpgsql
security definer
set search_path=''
as $$
declare
 v_actor uuid;
 v_recipient uuid;
 v_title text;
 v_body text;
 v_type text;
begin
 if tg_table_name='marketplace_orders' then
  if tg_op='INSERT' then
   insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path)
   values(new.seller_id,new.buyer_id,'marketplace_order','New marketplace order','A buyer placed order #'||left(new.id::text,8)||'.','marketplace');
   return new;
  end if;
  if new.status is distinct from old.status then
   v_actor:=coalesce((select auth.uid()),new.seller_id);
   v_recipient:=case when v_actor=new.buyer_id then new.seller_id else new.buyer_id end;
   insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path)
   values(v_recipient,v_actor,'marketplace_order_update','Order status updated','Order #'||left(new.id::text,8)||' is now '||replace(new.status,'_',' ')||'.','marketplace');
  end if;
  if new.payment_status is distinct from old.payment_status then
   v_actor:=coalesce((select auth.uid()),new.buyer_id);
   v_recipient:=case when v_actor=new.buyer_id then new.seller_id else new.buyer_id end;
   insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path)
   values(v_recipient,v_actor,'marketplace_payment','Payment status updated','Payment for order #'||left(new.id::text,8)||' is '||replace(new.payment_status,'_',' ')||'.','marketplace');
  end if;
  return new;
 elsif tg_table_name='marketplace_shipments' then
  select buyer_id into v_recipient from public.marketplace_orders where id=new.order_id;
  if v_recipient is not null and new.status is distinct from old.status then
   insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path)
   select v_recipient,coalesce((select auth.uid()),o.seller_id),'marketplace_delivery','Delivery update','Your order #'||left(new.order_id::text,8)||' is '||replace(new.status,'_',' ')||'.','marketplace'
   from public.marketplace_orders o where o.id=new.order_id;
  end if;
  return new;
 end if;
 return new;
end;
$$;
revoke all on function private.notify_marketplace_activity() from public,anon,authenticated;
drop trigger if exists marketplace_order_notifications on public.marketplace_orders;
create trigger marketplace_order_notifications after insert or update of status,payment_status on public.marketplace_orders
for each row execute function private.notify_marketplace_activity();
drop trigger if exists marketplace_shipment_notifications on public.marketplace_shipments;
create trigger marketplace_shipment_notifications after update of status on public.marketplace_shipments
for each row execute function private.notify_marketplace_activity();
do $$
begin
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='notifications') then
  alter publication supabase_realtime add table public.notifications;
 end if;
end $$;
