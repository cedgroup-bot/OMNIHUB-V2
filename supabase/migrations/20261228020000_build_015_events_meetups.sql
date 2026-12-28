-- Build 015 — Events & Meetups
alter table public.notification_preferences add column if not exists events_enabled boolean not null default true;
alter table public.notifications drop constraint if exists notifications_notification_type_check;
alter table public.notifications add constraint notifications_notification_type_check check(notification_type=any(array['new_message','reply','mention','follow','follow_request','system','post_comment','post_reply','post_reaction','event_created','event_rsvp','event_comment','event_reply']::text[]));
create table public.community_events(
 id uuid primary key default gen_random_uuid(),community_id uuid not null references public.communities(id) on delete cascade,
 host_id uuid not null references auth.users(id) on delete cascade,
 title text not null check(char_length(btrim(title)) between 3 and 120),
 description text not null default '' check(char_length(description)<=5000),
 location text not null default '' check(char_length(location)<=240),
 starts_at timestamptz not null,ends_at timestamptz not null,timezone text not null default 'Asia/Manila',
 capacity integer check(capacity is null or capacity between 1 and 1000000),
 created_at timestamptz not null default now(),updated_at timestamptz not null default now(),
 constraint community_event_time_valid check(ends_at>starts_at));
create table public.event_rsvps(event_id uuid not null references public.community_events(id) on delete cascade,user_id uuid not null references auth.users(id) on delete cascade,status text not null default 'going' check(status in ('going','interested','cancelled')),created_at timestamptz not null default now(),updated_at timestamptz not null default now(),primary key(event_id,user_id));
create table public.event_comments(id uuid primary key default gen_random_uuid(),event_id uuid not null references public.community_events(id) on delete cascade,author_id uuid not null references auth.users(id) on delete cascade,parent_comment_id uuid references public.event_comments(id) on delete cascade,body text not null check(char_length(btrim(body)) between 1 and 2000),created_at timestamptz not null default now());
create index community_events_community_start_idx on public.community_events(community_id,starts_at);
create index community_events_host_idx on public.community_events(host_id,created_at desc);
create index event_rsvps_user_status_idx on public.event_rsvps(user_id,status,updated_at desc);
create index event_rsvps_event_status_idx on public.event_rsvps(event_id,status,created_at);
create index event_comments_event_created_idx on public.event_comments(event_id,created_at);
create index event_comments_parent_idx on public.event_comments(parent_comment_id);
create or replace function private.can_view_community_event(p_community_id uuid) returns boolean language sql stable security definer set search_path='' as $$ select exists(select 1 from public.communities c where c.id=p_community_id and(not c.is_private or exists(select 1 from public.community_members cm where cm.community_id=c.id and cm.user_id=(select auth.uid()) and cm.status='active'))); $$;
revoke all on function private.can_view_community_event(uuid) from public,anon;
grant execute on function private.can_view_community_event(uuid) to authenticated;
create or replace function private.enforce_community_event() returns trigger language plpgsql set search_path='' as $$
begin
 if tg_op='INSERT' then if new.host_id<>(select auth.uid()) or not private.can_moderate_community(new.community_id) then raise exception 'Only active community moderators can host events as themselves';end if;return new;
 elsif tg_op='UPDATE' then if new.id<>old.id or new.community_id<>old.community_id or new.host_id<>old.host_id then raise exception 'Event identity cannot be changed';end if;if old.host_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the host or community moderators can edit this event';end if;new.updated_at:=now();return new;
 elsif tg_op='DELETE' then if old.host_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the host or community moderators can delete this event';end if;return old;end if;return coalesce(new,old);
end; $$;
revoke all on function private.enforce_community_event() from public,anon,authenticated;
create trigger community_events_enforce before insert or update or delete on public.community_events for each row execute function private.enforce_community_event();
create or replace function private.enforce_event_rsvp() returns trigger language plpgsql security definer set search_path='' as $$
declare v_capacity integer;v_community uuid;v_count integer;
begin
 if tg_op='INSERT' then if new.user_id<>(select auth.uid()) then raise exception 'You can only RSVP for yourself';end if;
 elsif tg_op='UPDATE' then if new.event_id<>old.event_id or new.user_id<>old.user_id or new.user_id<>(select auth.uid()) then raise exception 'RSVP identity cannot be changed';end if;
 else if old.user_id<>(select auth.uid()) then raise exception 'You can only cancel your own RSVP';end if;return old;end if;
 select e.capacity,e.community_id into v_capacity,v_community from public.community_events e where e.id=new.event_id for update;
 if v_community is null or not private.is_community_member(v_community) then raise exception 'Join the community before RSVPing';end if;
 if new.status='going' and v_capacity is not null then select count(*) into v_count from public.event_rsvps r where r.event_id=new.event_id and r.status='going' and r.user_id<>new.user_id;if v_count>=v_capacity then raise exception 'This event has reached its attendee capacity';end if;end if;
 if tg_op='INSERT' then new.created_at:=now();end if;new.updated_at:=now();return new;
end; $$;
revoke all on function private.enforce_event_rsvp() from public,anon,authenticated;
create trigger event_rsvps_enforce before insert or update or delete on public.event_rsvps for each row execute function private.enforce_event_rsvp();
create or replace function private.enforce_event_comment() returns trigger language plpgsql set search_path='' as $$
declare v_parent_event uuid;v_parent_parent uuid;
begin
 if tg_op='INSERT' then if new.author_id<>(select auth.uid()) or not exists(select 1 from public.community_events e where e.id=new.event_id and private.is_community_member(e.community_id)) then raise exception 'Only active community members can comment as themselves';end if;
 if new.parent_comment_id is not null then select c.event_id,c.parent_comment_id into v_parent_event,v_parent_parent from public.event_comments c where c.id=new.parent_comment_id;if v_parent_event is distinct from new.event_id or v_parent_parent is not null then raise exception 'Replies must reference a root comment on the same event';end if;end if;return new;
 elsif tg_op='UPDATE' then if new.id<>old.id or new.event_id<>old.event_id or new.author_id<>old.author_id or new.parent_comment_id is distinct from old.parent_comment_id then raise exception 'Comment identity cannot be changed';end if;if old.author_id<>(select auth.uid()) then raise exception 'Only the comment author can edit this comment';end if;return new;
 elsif tg_op='DELETE' then if old.author_id<>(select auth.uid()) and not exists(select 1 from public.community_events e where e.id=old.event_id and private.can_moderate_community(e.community_id)) then raise exception 'Only the author or community moderators can delete this comment';end if;return old;end if;return coalesce(new,old);
end; $$;
revoke all on function private.enforce_event_comment() from public,anon,authenticated;
create trigger event_comments_enforce before insert or update or delete on public.event_comments for each row execute function private.enforce_event_comment();
create or replace function private.notify_community_event_created() returns trigger language plpgsql security definer set search_path='' as $$
begin insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path) select cm.user_id,new.host_id,'event_created','New community event',new.title,'#event-'||new.id::text from public.community_members cm left join public.notification_preferences np on np.user_id=cm.user_id where cm.community_id=new.community_id and cm.status='active' and cm.user_id<>new.host_id and coalesce(np.events_enabled,true);return new;end; $$;
revoke all on function private.notify_community_event_created() from public,anon,authenticated;
create trigger community_event_created_notification after insert on public.community_events for each row execute function private.notify_community_event_created();
create or replace function private.notify_event_rsvp() returns trigger language plpgsql security definer set search_path='' as $$
declare v_host uuid;v_title text;v_enabled boolean;
begin if new.status not in ('going','interested') or (tg_op='UPDATE' and new.status=old.status) then return new;end if;
 select e.host_id,e.title into v_host,v_title from public.community_events e where e.id=new.event_id;
 select coalesce(np.events_enabled,true) into v_enabled from public.notification_preferences np where np.user_id=v_host;
 if v_host<>new.user_id and coalesce(v_enabled,true) then insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path) values(v_host,new.user_id,'event_rsvp','New event RSVP',v_title,'#event-'||new.event_id::text);end if;return new;end; $$;
revoke all on function private.notify_event_rsvp() from public,anon,authenticated;
create trigger event_rsvp_notification after insert or update on public.event_rsvps for each row execute function private.notify_event_rsvp();
create or replace function private.notify_event_comment() returns trigger language plpgsql security definer set search_path='' as $$
declare v_host uuid;v_target uuid;v_title text;v_recipient uuid;v_enabled boolean;
begin select e.host_id,e.title into v_host,v_title from public.community_events e where e.id=new.event_id;v_recipient:=v_host;
 if new.parent_comment_id is not null then select c.author_id into v_target from public.event_comments c where c.id=new.parent_comment_id;v_recipient:=v_target;end if;
 select coalesce(np.events_enabled,true) into v_enabled from public.notification_preferences np where np.user_id=v_recipient;
 if v_recipient is not null and v_recipient<>new.author_id and coalesce(v_enabled,true) then insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path) values(v_recipient,new.author_id,case when new.parent_comment_id is null then 'event_comment' else 'event_reply' end,case when new.parent_comment_id is null then 'New event discussion' else 'New reply to your event comment' end,v_title,'#event-'||new.event_id::text);end if;return new;end; $$;
revoke all on function private.notify_event_comment() from public,anon,authenticated;
create trigger event_comment_notification after insert on public.event_comments for each row execute function private.notify_event_comment();
alter table public.community_events enable row level security;alter table public.event_rsvps enable row level security;alter table public.event_comments enable row level security;
create policy "Events visible to community members or public" on public.community_events for select to authenticated using(private.can_view_community_event(community_id));
create policy "Community moderators create events" on public.community_events for insert to authenticated with check(host_id=(select auth.uid()) and private.can_moderate_community(community_id));
create policy "Hosts and moderators update events" on public.community_events for update to authenticated using(host_id=(select auth.uid()) or private.can_moderate_community(community_id)) with check(host_id=(select auth.uid()) or private.can_moderate_community(community_id));
create policy "Hosts and moderators delete events" on public.community_events for delete to authenticated using(host_id=(select auth.uid()) or private.can_moderate_community(community_id));
create policy "Attendees visible to event community" on public.event_rsvps for select to authenticated using(exists(select 1 from public.community_events e where e.id=event_id and private.can_view_community_event(e.community_id)));
create policy "Members RSVP as themselves" on public.event_rsvps for insert to authenticated with check(user_id=(select auth.uid()) and exists(select 1 from public.community_events e where e.id=event_id and private.is_community_member(e.community_id)));
create policy "Members update own RSVP" on public.event_rsvps for update to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
create policy "Members delete own RSVP" on public.event_rsvps for delete to authenticated using(user_id=(select auth.uid()));
create policy "Event discussions visible to community" on public.event_comments for select to authenticated using(exists(select 1 from public.community_events e where e.id=event_id and private.can_view_community_event(e.community_id)));
create policy "Members comment on events" on public.event_comments for insert to authenticated with check(author_id=(select auth.uid()) and exists(select 1 from public.community_events e where e.id=event_id and private.is_community_member(e.community_id)));
create policy "Authors edit event comments" on public.event_comments for update to authenticated using(author_id=(select auth.uid())) with check(author_id=(select auth.uid()));
create policy "Authors and moderators delete event comments" on public.event_comments for delete to authenticated using(author_id=(select auth.uid()) or exists(select 1 from public.community_events e where e.id=event_id and private.can_moderate_community(e.community_id)));
create table public.event_reminders(id uuid primary key default gen_random_uuid(),event_id uuid not null references public.community_events(id) on delete cascade,user_id uuid not null references auth.users(id) on delete cascade,remind_at timestamptz not null,delivered_at timestamptz,created_at timestamptz not null default now(),unique(event_id,user_id));
create index event_reminders_due_idx on public.event_reminders(remind_at) where delivered_at is null;
create or replace function private.enforce_event_reminder() returns trigger language plpgsql set search_path='' as $$
declare v_start timestamptz;v_community uuid;
begin if tg_op='INSERT' then if new.user_id<>(select auth.uid()) then raise exception 'You can only create your own event reminder';end if;
elsif tg_op='UPDATE' then if new.id<>old.id or new.event_id<>old.event_id or new.user_id<>old.user_id or new.user_id<>(select auth.uid()) or new.remind_at<>old.remind_at then raise exception 'Reminder identity and schedule cannot be changed';end if;if old.delivered_at is not null then raise exception 'This reminder was already delivered';end if;return new;
else if old.user_id<>(select auth.uid()) then raise exception 'You can only remove your own event reminder';end if;return old;end if;
select e.starts_at,e.community_id into v_start,v_community from public.community_events e where e.id=new.event_id;
if v_start is null or not private.is_community_member(v_community) then raise exception 'Join the community before setting a reminder';end if;
if new.remind_at<=now() or new.remind_at>=v_start then raise exception 'Reminder must be scheduled in the future and before the event';end if;return new;end; $$;
revoke all on function private.enforce_event_reminder() from public,anon,authenticated;
create trigger event_reminders_enforce before insert or update or delete on public.event_reminders for each row execute function private.enforce_event_reminder();
alter table public.event_reminders enable row level security;
create policy "Users manage own event reminders" on public.event_reminders for select to authenticated using(user_id=(select auth.uid()));
create policy "Users create own event reminders" on public.event_reminders for insert to authenticated with check(user_id=(select auth.uid()));
create policy "Users mark own reminders delivered" on public.event_reminders for update to authenticated using(user_id=(select auth.uid())) with check(user_id=(select auth.uid()));
create policy "Users delete own event reminders" on public.event_reminders for delete to authenticated using(user_id=(select auth.uid()));
revoke all on table public.community_events,public.event_rsvps,public.event_comments,public.event_reminders from anon,authenticated,public;
grant select,insert,update,delete on table public.community_events,public.event_rsvps,public.event_comments,public.event_reminders to authenticated;
do $$ begin
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='community_events') then alter publication supabase_realtime add table public.community_events;end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='event_rsvps') then alter publication supabase_realtime add table public.event_rsvps;end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='event_comments') then alter publication supabase_realtime add table public.event_comments;end if;
end $$;

-- Hardening: index comment/reminder owners and prevent capacity reductions below current attendance.
create index if not exists event_comments_author_idx on public.event_comments(author_id,created_at desc);
create index if not exists event_reminders_user_idx on public.event_reminders(user_id,remind_at);
create or replace function private.enforce_community_event() returns trigger language plpgsql set search_path='' as $$
declare v_going integer;
begin
 if tg_op='INSERT' then
  if new.host_id<>(select auth.uid()) or not private.can_moderate_community(new.community_id) then raise exception 'Only active community moderators can host events as themselves';end if;return new;
 elsif tg_op='UPDATE' then
  if new.id<>old.id or new.community_id<>old.community_id or new.host_id<>old.host_id then raise exception 'Event identity cannot be changed';end if;
  if old.host_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the host or community moderators can edit this event';end if;
  if new.capacity is not null then select count(*) into v_going from public.event_rsvps r where r.event_id=old.id and r.status='going';if new.capacity<v_going then raise exception 'Capacity cannot be lower than the current number of going attendees';end if;end if;
  new.updated_at:=now();return new;
 elsif tg_op='DELETE' then
  if old.host_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the host or community moderators can delete this event';end if;return old;
 end if;return coalesce(new,old);
end; $$;
