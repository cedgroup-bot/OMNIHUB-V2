-- Harden payment ingestion: reject payment events for cancelled orders.
create or replace function public.record_marketplace_payment_event(p_order_id uuid,p_provider text,p_provider_event_id text,p_provider_reference text,p_status text,p_amount numeric,p_currency text,p_payment_method text,p_metadata jsonb default '{}'::jsonb)
returns jsonb language plpgsql security invoker set search_path='' as $$
declare v_tx public.marketplace_payment_transactions%rowtype; v_order public.marketplace_orders%rowtype;
begin
 if p_provider not in ('paymongo','xendit','maya','other') or p_status not in ('authorized','paid','failed','refunded','partially_refunded') then raise exception 'Unsupported provider or payment status'; end if;
 if p_provider_event_id is null or length(p_provider_event_id) not between 1 and 200 then raise exception 'A provider event ID is required'; end if;
 select * into v_order from public.marketplace_orders where id=p_order_id for update;
 if not found then raise exception 'Order not found'; end if;
 if v_order.status='cancelled' then raise exception 'Cancelled orders cannot be paid'; end if;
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