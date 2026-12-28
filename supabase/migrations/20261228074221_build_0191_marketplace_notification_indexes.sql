-- Build 019.1: cover remaining foreign-key lookups for notifications and marketplace history.
create index if not exists notifications_actor_id_idx on public.notifications(actor_id);
create index if not exists notifications_conversation_id_idx on public.notifications(conversation_id);
create index if not exists notifications_message_id_idx on public.notifications(message_id);
create index if not exists marketplace_order_events_actor_id_idx on public.marketplace_order_events(actor_id);
create index if not exists marketplace_order_items_product_id_idx on public.marketplace_order_items(product_id);