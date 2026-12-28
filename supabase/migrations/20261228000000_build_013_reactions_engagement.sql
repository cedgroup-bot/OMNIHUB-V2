-- Build 013: richer post reactions, threaded comment replies, and engagement notifications.
alter table public.post_likes add column if not exists reaction text not null default 'like';
alter table public.post_likes drop constraint if exists post_likes_reaction_check;
alter table public.post_likes add constraint post_likes_reaction_check check (reaction in ('like','love','laugh','wow','sad','angry'));
grant select, insert, update, delete on public.post_likes to authenticated;
drop policy if exists "Users can update own reactions" on public.post_likes;
create policy "Users can update own reactions" on public.post_likes for update to authenticated
using (user_id = (select auth.uid())) with check (user_id = (select auth.uid()));

alter table public.post_comments add column if not exists parent_comment_id uuid references public.post_comments(id) on delete cascade;
create index if not exists post_comments_parent_idx on public.post_comments(parent_comment_id, created_at);
drop policy if exists "Users can comment on visible posts as themselves" on public.post_comments;
create policy "Users can comment on visible posts as themselves" on public.post_comments for insert to authenticated with check (
  user_id = (select auth.uid())
  and exists (select 1 from public.posts p where p.id = post_comments.post_id)
  and (parent_comment_id is null or exists (
    select 1 from public.post_comments parent where parent.id = post_comments.parent_comment_id
      and parent.post_id = post_comments.post_id and parent.parent_comment_id is null
  ))
);

alter table public.notification_preferences add column if not exists reactions_enabled boolean not null default true;
alter table public.notifications drop constraint if exists notifications_notification_type_check;
alter table public.notifications add constraint notifications_notification_type_check
check (notification_type = any (array['new_message','reply','mention','follow','follow_request','system','post_comment','post_reply','post_reaction']));

create or replace function private.notify_omni_post_engagement()
returns trigger language plpgsql security definer set search_path = ''
as $$
declare
  v_post_author uuid; v_recipient uuid; v_post_id uuid; v_actor uuid;
  v_body text; v_type text; v_title text; v_enabled boolean;
begin
  v_actor := coalesce(auth.uid(), new.user_id);
  v_post_id := new.post_id;
  select p.author_id into v_post_author from public.posts p where p.id = v_post_id;
  v_recipient := v_post_author;
  if tg_table_name = 'post_likes' then
    v_type := 'post_reaction'; v_title := 'New reaction'; v_body := 'Someone reacted to your post.';
    select coalesce(np.reactions_enabled,true) into v_enabled from public.notification_preferences np where np.user_id = v_recipient;
  else
    v_type := 'post_comment'; v_title := 'New comment'; v_body := 'Someone commented on your post.';
    if new.parent_comment_id is not null then
      select c.user_id into v_recipient from public.post_comments c where c.id = new.parent_comment_id;
      v_type := 'post_reply'; v_title := 'New reply'; v_body := 'Someone replied to your comment.';
    end if;
    select coalesce(np.replies_enabled,true) into v_enabled from public.notification_preferences np where np.user_id = v_recipient;
  end if;
  if not found then v_enabled := true; end if;
  if v_recipient is not null and v_recipient <> v_actor and coalesce(v_enabled,true) then
    insert into public.notifications(user_id,actor_id,notification_type,title,body,target_path)
    values(v_recipient,v_actor,v_type,v_title,v_body,'#post-'||v_post_id::text);
  end if;
  return new;
end;
$$;
revoke all on function private.notify_omni_post_engagement() from public, anon, authenticated;
drop trigger if exists post_likes_notify_engagement on public.post_likes;
create trigger post_likes_notify_engagement after insert on public.post_likes for each row execute function private.notify_omni_post_engagement();
drop trigger if exists post_comments_notify_engagement on public.post_comments;
create trigger post_comments_notify_engagement after insert on public.post_comments for each row execute function private.notify_omni_post_engagement();

do $$
begin
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='post_likes') then
    alter publication supabase_realtime add table public.post_likes;
  end if;
  if not exists (select 1 from pg_publication_tables where pubname='supabase_realtime' and schemaname='public' and tablename='post_comments') then
    alter publication supabase_realtime add table public.post_comments;
  end if;
end $$;
