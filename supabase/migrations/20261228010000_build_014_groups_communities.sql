-- Build 014 — Groups & Communities
create schema if not exists private;
create table public.communities (
  id uuid primary key default gen_random_uuid(),
  owner_id uuid not null references auth.users(id) on delete restrict,
  name text not null check (char_length(btrim(name)) between 2 and 80),
  slug text not null unique check (slug ~ '^[a-z0-9]+(?:-[a-z0-9]+)*$' and char_length(slug) between 3 and 64),
  description text not null default '' check (char_length(description) <= 500),
  is_private boolean not null default false,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create table public.community_members (
  community_id uuid not null references public.communities(id) on delete cascade,
  user_id uuid not null references auth.users(id) on delete cascade,
  role text not null default 'member' check (role in ('owner','admin','moderator','member')),
  status text not null default 'active' check (status in ('pending','active','rejected')),
  requested_at timestamptz not null default now(),
  joined_at timestamptz,
  primary key (community_id,user_id),
  constraint community_owner_active check (role <> 'owner' or status = 'active')
);
create table public.community_posts (
  id uuid primary key default gen_random_uuid(),
  community_id uuid not null references public.communities(id) on delete cascade,
  author_id uuid not null references auth.users(id) on delete cascade,
  body text not null check (char_length(btrim(body)) between 1 and 5000),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index communities_created_idx on public.communities(created_at desc);
create index communities_owner_idx on public.communities(owner_id);
create index community_members_user_status_idx on public.community_members(user_id,status,requested_at desc);
create index community_members_community_status_idx on public.community_members(community_id,status,role);
create index community_posts_feed_idx on public.community_posts(community_id,created_at desc);
create index community_posts_author_idx on public.community_posts(author_id,created_at desc);
create or replace function private.is_community_member(p_community_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
select exists(select 1 from public.community_members cm where cm.community_id=p_community_id and cm.user_id=(select auth.uid()) and cm.status='active'); $$;
create or replace function private.can_manage_community_members(p_community_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
select exists(select 1 from public.community_members cm where cm.community_id=p_community_id and cm.user_id=(select auth.uid()) and cm.status='active' and cm.role in ('owner','admin')); $$;
create or replace function private.can_moderate_community(p_community_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
select exists(select 1 from public.community_members cm where cm.community_id=p_community_id and cm.user_id=(select auth.uid()) and cm.status='active' and cm.role in ('owner','admin','moderator')); $$;
create or replace function private.is_public_community(p_community_id uuid) returns boolean language sql stable security definer set search_path = '' as $$
select exists(select 1 from public.communities c where c.id=p_community_id and c.is_private=false); $$;
revoke all on function private.is_community_member(uuid) from public,anon;
revoke all on function private.can_manage_community_members(uuid) from public,anon;
revoke all on function private.can_moderate_community(uuid) from public,anon;
revoke all on function private.is_public_community(uuid) from public,anon;
grant usage on schema private to authenticated;
grant execute on function private.is_community_member(uuid),private.can_manage_community_members(uuid),private.can_moderate_community(uuid),private.is_public_community(uuid) to authenticated;
create or replace function private.bootstrap_community_owner() returns trigger language plpgsql security definer set search_path = '' as $$
begin
 if (select auth.uid()) is null or (select auth.uid())<>new.owner_id then raise exception 'Community owner must be the signed-in user'; end if;
 insert into public.community_members(community_id,user_id,role,status,joined_at) values(new.id,new.owner_id,'owner','active',now());
 return new;
end; $$;
revoke all on function private.bootstrap_community_owner() from public,anon,authenticated;
create trigger communities_bootstrap_owner after insert on public.communities for each row execute function private.bootstrap_community_owner();
create or replace function private.enforce_community_member_changes() returns trigger language plpgsql security definer set search_path = '' as $$
declare v_owner uuid; v_is_admin boolean;
begin
 select c.owner_id into v_owner from public.communities c where c.id=coalesce(new.community_id,old.community_id);
 if tg_op='INSERT' then
  if new.role='owner' then
   if new.user_id<>v_owner or (select auth.uid())<>v_owner then raise exception 'Only the community creator can receive the owner role'; end if;
   new.status:='active';new.joined_at:=coalesce(new.joined_at,now());
  else
   if (select auth.uid()) is null or new.user_id<>(select auth.uid()) then raise exception 'Users can only request their own membership'; end if;
   new.role:='member';
   if exists(select 1 from public.communities c where c.id=new.community_id and c.is_private) then new.status:='pending';new.joined_at:=null;
   else new.status:='active';new.joined_at:=now();end if;
  end if;
  new.requested_at:=now();return new;
 elsif tg_op='UPDATE' then
  if new.community_id<>old.community_id or new.user_id<>old.user_id or old.role='owner' or new.role='owner' then raise exception 'Community ownership and membership identity cannot be changed here';end if;
  v_is_admin:=private.can_manage_community_members(old.community_id);
  if not v_is_admin then raise exception 'Only community owners and admins can update memberships';end if;
  if old.role='admin' and (select auth.uid())<>v_owner then raise exception 'Only the owner can manage admin roles';end if;
  if new.role='admin' and (select auth.uid())<>v_owner then raise exception 'Only the owner can assign admin roles';end if;
  if (select auth.uid())<>v_owner and new.role not in ('moderator','member') then raise exception 'Admins may assign moderator or member roles only';end if;
  if old.status<>'pending' and new.status<>old.status then raise exception 'Only pending membership requests can be decided';end if;
  if old.status='pending' and new.status not in ('active','rejected') then raise exception 'A pending request must be approved or rejected';end if;
  new.joined_at:=case when new.status='active' then coalesce(old.joined_at,now()) else null end;new.requested_at:=old.requested_at;return new;
 elsif tg_op='DELETE' then
  if not exists(select 1 from public.communities c where c.id=old.community_id) then return old;end if;
  if old.role='owner' then raise exception 'The owner cannot leave or be removed; delete the community instead';end if;
  if old.user_id<>(select auth.uid()) and not private.can_manage_community_members(old.community_id) then raise exception 'Only the member or a community owner/admin can remove this membership';end if;
  if old.role='admin' and (select auth.uid())<>v_owner then raise exception 'Only the owner can remove an admin';end if;
  return old;
 end if;
 return coalesce(new,old);
end; $$;
revoke all on function private.enforce_community_member_changes() from public,anon,authenticated;
create trigger community_members_enforce_changes before insert or update or delete on public.community_members for each row execute function private.enforce_community_member_changes();
create or replace function private.enforce_community_post_changes() returns trigger language plpgsql set search_path = '' as $$
begin
 if tg_op='INSERT' then
  if new.author_id<>(select auth.uid()) or not private.is_community_member(new.community_id) then raise exception 'Only active community members can publish as themselves';end if;return new;
 elsif tg_op='UPDATE' then
  if new.id<>old.id or new.community_id<>old.community_id or new.author_id<>old.author_id then raise exception 'Post identity cannot be changed';end if;
  if old.author_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the author or a community moderator can edit this post';end if;
  new.updated_at:=now();return new;
 elsif tg_op='DELETE' then
  if old.author_id<>(select auth.uid()) and not private.can_moderate_community(old.community_id) then raise exception 'Only the author or a community moderator can delete this post';end if;return old;
 end if;return coalesce(new,old);
end; $$;
revoke all on function private.enforce_community_post_changes() from public,anon,authenticated;
create trigger community_posts_enforce_changes before insert or update or delete on public.community_posts for each row execute function private.enforce_community_post_changes();
alter table public.communities enable row level security;
alter table public.community_members enable row level security;
alter table public.community_posts enable row level security;
create policy "Visible communities are public or joined" on public.communities for select to authenticated using(not is_private or exists(select 1 from public.community_members cm where cm.community_id=id and cm.user_id=(select auth.uid())));
create policy "Users create communities as owner" on public.communities for insert to authenticated with check(owner_id=(select auth.uid()));
create policy "Owners update community details" on public.communities for update to authenticated using(owner_id=(select auth.uid())) with check(owner_id=(select auth.uid()));
create policy "Owners delete communities" on public.communities for delete to authenticated using(owner_id=(select auth.uid()));
create policy "Members can view community roster" on public.community_members for select to authenticated using(user_id=(select auth.uid()) or private.is_community_member(community_id) or private.is_public_community(community_id));
create policy "Users request their own community membership" on public.community_members for insert to authenticated with check(user_id=(select auth.uid()) and role='member');
create policy "Owners and admins manage membership" on public.community_members for update to authenticated using(private.can_manage_community_members(community_id)) with check(private.can_manage_community_members(community_id));
create policy "Members leave or admins remove membership" on public.community_members for delete to authenticated using(user_id=(select auth.uid()) or private.can_manage_community_members(community_id));
create policy "Community posts visible to public or members" on public.community_posts for select to authenticated using(private.is_public_community(community_id) or private.is_community_member(community_id));
create policy "Active members publish community posts" on public.community_posts for insert to authenticated with check(author_id=(select auth.uid()) and private.is_community_member(community_id));
create policy "Authors and moderators update community posts" on public.community_posts for update to authenticated using(author_id=(select auth.uid()) or private.can_moderate_community(community_id)) with check(author_id=(select auth.uid()) or private.can_moderate_community(community_id));
create policy "Authors and moderators delete community posts" on public.community_posts for delete to authenticated using(author_id=(select auth.uid()) or private.can_moderate_community(community_id));
revoke all on table public.communities,public.community_members,public.community_posts from anon,authenticated,public;
grant select,insert,update,delete on table public.communities,public.community_members,public.community_posts to authenticated;
do $$ begin
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='communities') then alter publication supabase_realtime add table public.communities;end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='community_members') then alter publication supabase_realtime add table public.community_members;end if;
 if not exists(select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='community_posts') then alter publication supabase_realtime add table public.community_posts;end if;
end $$;
-- Hardening: avoid recursive ownership checks and permit cascade cleanup when a community is deleted.
drop policy if exists "Owners and admins update community details" on public.communities;
drop policy if exists "Owners update community details" on public.communities;
create policy "Owners update community details" on public.communities for update to authenticated using(owner_id=(select auth.uid())) with check(owner_id=(select auth.uid()));
