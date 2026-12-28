(() => {
  const sb = window.omniSupabase;
  const feed = document.getElementById('feed');
  if (!sb || !feed) return;

  const PAGE_SIZE = 15;
  const list = document.getElementById('omniFeedList');
  const more = document.getElementById('omniFeedMore');
  let user = null, channel = null, cursor = null, loading = false, hasMore = true, refreshTimer = null;
  let posts = [];

  const esc = value => String(value ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const toast = message => {
    const el = document.getElementById('toast');
    if (!el) return;
    el.textContent = message; el.classList.add('show');
    setTimeout(() => el.classList.remove('show'), 2400);
  };
  const safeImage = value => {
    try { const u = new URL(value); return ['https:','http:'].includes(u.protocol) ? u.href : ''; }
    catch (_) { return ''; }
  };
  const timeAgo = value => {
    const ms = Math.max(0, Date.now() - new Date(value).getTime());
    const mins = Math.floor(ms / 60000);
    if (mins < 1) return 'Just now';
    if (mins < 60) return mins + 'm ago';
    const hours = Math.floor(mins / 60);
    if (hours < 24) return hours + 'h ago';
    return Math.floor(hours / 24) + 'd ago';
  };
  const initials = name => String(name || 'OmniHub').split(/\s+/).map(x => x[0]).join('').slice(0,2).toUpperCase();

  function modal(title, html, label, callback) {
    const backdrop = document.getElementById('modalBackdrop');
    const body = document.getElementById('modalBody');
    const actions = document.getElementById('modalActions');
    if (!backdrop || !body || !actions) return;
    document.getElementById('modalTitle').textContent = title;
    body.innerHTML = html; actions.replaceChildren();
    const cancel = document.createElement('button');
    cancel.className = 'soft-btn'; cancel.textContent = 'Cancel';
    cancel.onclick = () => backdrop.classList.remove('open');
    const submit = document.createElement('button');
    submit.className = 'primary'; submit.textContent = label;
    submit.onclick = async () => {
      submit.disabled = true;
      try { await callback(); }
      catch (error) { toast(error.message || 'Something went wrong.'); }
      finally { submit.disabled = false; }
    };
    actions.append(cancel, submit); backdrop.classList.add('open');
  }

  function showComposer() {
    if (!user) return toast('Sign in to publish a post.');
    modal('Create a post',
      '<label>What would you like to share?</label><textarea id="omniPostBody" maxlength="5000" placeholder="Share a thought, moment, or update…"></textarea><label>Image URL (optional)</label><input id="omniPostImage" type="url" placeholder="https://…">',
      'Publish', async () => {
        const body = document.getElementById('omniPostBody').value.trim();
        const image = safeImage(document.getElementById('omniPostImage').value.trim());
        if (!body && !image) return toast('Add text or a valid image URL.');
        const { error } = await sb.from('posts').insert({ author_id:user.id, body, image_url:image || null });
        if (error) throw error;
        document.getElementById('modalBackdrop').classList.remove('open');
        toast('Post published.'); await refresh();
      });
  }

  function score(post) {
    const ageHours = Math.max(0, (Date.now() - new Date(post.created_at).getTime()) / 3600000);
    return (post.likeCount * 2) + (post.commentCount * 3) + Math.max(0, 48 - ageHours) / 4;
  }

  function renderPost(post) {
    const author = post.author || {};
    const name = author.display_name || author.username || 'OmniHub user';
    const handle = author.username ? '@' + author.username : '';
    const image = safeImage(post.image_url);
    const original = post.original;
    const originalAuthor = original?.author || {};
    const originalName = originalAuthor.display_name || originalAuthor.username || 'Original author';
    const originalImage = safeImage(original?.image_url);
    const reaction = post.viewerReaction || null;
    const reactionEmoji = {like:'♥',love:'❤️',laugh:'😂',wow:'😮',sad:'😢',angry:'😡'};
    const repostHeader = post.repost_of ? '<div class="omni-repost-label">↻ Reposted by you</div>' : '';
    const originalBlock = post.repost_of ? (
      '<div class="omni-original"><div class="post-head"><div class="avatar">' + esc(initials(originalName)) +
      '</div><div class="meta"><b>' + esc(originalName) + '</b><small>' + esc(originalAuthor.username ? '@'+originalAuthor.username : '') +
      ' · ' + esc(original ? timeAgo(original.created_at) : '') + '</small></div></div>' +
      (originalImage ? '<img class="omni-post-image" src="' + esc(originalImage) + '" alt="Post image" loading="lazy">' : '') +
      '<div class="omni-post-body">' + esc(original?.body || 'Original post') + '</div></div>'
    ) : '';
    const ownContent = post.repost_of ? '' : (
      (image ? '<img class="omni-post-image" src="' + esc(image) + '" alt="Post image" loading="lazy">' : '') +
      (post.body ? '<div class="omni-post-body">' + esc(post.body) + '</div>' : '')
    );
    return '<article class="panel feed-card omni-live-post" data-post-id="' + esc(post.id) + '">' +
      repostHeader +
      '<div class="post-head"><div class="avatar">' + esc(initials(name)) + '</div><div class="meta"><b>' + esc(name) +
      '</b><small>' + esc(handle) + ' · ' + esc(timeAgo(post.created_at)) + '</small></div>' +
      (post.author_id === user.id ? '<button class="dots" data-feed-action="delete" aria-label="Delete post">···</button>' : '') +
      '</div>' + ownContent + originalBlock +
      '<div class="post-actions"><button class="action ' + (reaction ? 'liked' : '') + '" data-feed-action="picker" aria-label="React to post">' +
      (reaction ? reactionEmoji[reaction] : '♡') + '</button><button class="action" data-feed-action="comments" aria-label="Comments">◯</button>' +
      '<button class="action" data-feed-action="repost" aria-label="Repost">↻</button>' +
      '<button class="action" data-feed-action="share" aria-label="Share">↗</button></div>' +
      '<div class="omni-reaction-picker" hidden>' + [['like','♥'],['love','❤️'],['laugh','😂'],['wow','😮'],['sad','😢'],['angry','😡']].map(([key,emoji])=>'<button type="button" data-feed-action="react" data-reaction="'+key+'" aria-label="'+key+'">'+emoji+'</button>').join('') + '</div>' +
      '<div class="post-copy"><b>' + Number(post.likeCount || 0).toLocaleString() + ' reactions</b>' +
      (post.body && !post.repost_of ? '<p>' + esc(name) + ' ' + esc(post.body) + '</p>' : '') +
      '<span class="muted tiny">' + Number(post.commentCount || 0).toLocaleString() + ' comments</span></div></article>';
  }

  async function getFollowingIds() {
    const { data, error } = await sb.from('user_follows').select('following_id')
      .eq('follower_id', user.id).eq('status','accepted');
    if (error) throw error;
    return [...new Set([user.id, ...(data || []).map(x => x.following_id)])];
  }

  async function loadPage(reset) {
    if (!user || loading || (!hasMore && !reset)) return;
    loading = true;
    if (more) { more.disabled = true; more.textContent = 'Loading…'; }
    try {
      const ids = await getFollowingIds();
      let query = sb.from('posts').select('id,author_id,body,image_url,repost_of,created_at,post_likes(count),post_comments(count)')
        .in('author_id', ids).order('created_at', { ascending:false }).limit(PAGE_SIZE);
      if (!reset && cursor) query = query.lt('created_at', cursor);
      const { data, error } = await query;
      if (error) throw error;
      const rows = data || [];
      if (rows.length) {
        cursor = rows[rows.length - 1].created_at;
        hasMore = rows.length === PAGE_SIZE;
        const idsOnPage = rows.map(x => x.id);
        const authorIds = [...new Set(rows.flatMap(x => [x.author_id, x.repost_of ? null : null]).filter(Boolean))];
        const originalIds = [...new Set(rows.map(x => x.repost_of).filter(Boolean))];
        const [profilesResult, likesResult, originalsResult] = await Promise.all([
          sb.from('profiles').select('id,username,display_name,avatar_url').in('id', [...new Set([...authorIds])]),
          sb.from('post_likes').select('post_id,reaction').eq('user_id',user.id).in('post_id',idsOnPage),
          originalIds.length ? sb.from('posts').select('id,author_id,body,image_url,created_at').in('id',originalIds) : Promise.resolve({data:[],error:null})
        ]);
        if (profilesResult.error) throw profilesResult.error;
        if (likesResult.error) throw likesResult.error;
        if (originalsResult.error) throw originalsResult.error;
        const originalAuthorIds = [...new Set((originalsResult.data || []).map(x=>x.author_id))];
        const originalProfiles = originalAuthorIds.length
          ? await sb.from('profiles').select('id,username,display_name,avatar_url').in('id',originalAuthorIds)
          : {data:[],error:null};
        if (originalProfiles.error) throw originalProfiles.error;
        const profileMap = new Map([...(profilesResult.data||[]),...(originalProfiles.data||[])].map(p=>[p.id,p]));
        const originalMap = new Map((originalsResult.data||[]).map(p=>[p.id,{...p,author:profileMap.get(p.author_id)||{}}]));
        const viewerReactions = new Map((likesResult.data||[]).map(x=>[x.post_id,x.reaction]));
        const prepared = rows.map(p=>({
          ...p, author:profileMap.get(p.author_id)||{},
          original:originalMap.get(p.repost_of)||null,
          likeCount:p.post_likes?.[0]?.count||0,
          commentCount:p.post_comments?.[0]?.count||0,
          viewerReaction:viewerReactions.get(p.id)||null
        }));
        prepared.sort((a,b)=>score(b)-score(a));
        posts = reset ? prepared : posts.concat(prepared);
        if (reset) list.replaceChildren();
        list.insertAdjacentHTML('beforeend', prepared.map(renderPost).join(''));
      } else {
        if (reset) { posts=[]; list.innerHTML='<div class="empty-state">No posts from accounts you follow yet. Follow people from your Profile, or publish your first post.</div>'; }
        hasMore = false;
      }
    } catch (error) {
      toast(error.message || 'Could not load the feed.');
      if (reset) list.innerHTML='<div class="empty-state">The feed could not be loaded. Please try again.</div>';
    } finally {
      loading = false;
      if (more) { more.disabled = !hasMore; more.textContent = hasMore ? 'Load more' : 'You’re all caught up'; }
    }
  }

  async function refresh() {
    cursor=null; hasMore=true; posts=[];
    await loadPage(true);
  }

  async function loadComments(postId) {
    const {data,error}=await sb.from('post_comments').select('id,user_id,body,created_at,parent_comment_id').eq('post_id',postId).order('created_at',{ascending:true}).limit(150);
    if(error)throw error;
    const rows=data||[];
    const userIds=[...new Set(rows.map(x=>x.user_id))];
    const people=userIds.length?await sb.from('profiles').select('id,username,display_name').in('id',userIds):{data:[],error:null};
    if(people.error)throw people.error;
    const names=new Map((people.data||[]).map(p=>[p.id,p.display_name||p.username||'OmniHub user']));
    const children=new Map();
    rows.filter(c=>c.parent_comment_id).forEach(c=>children.set(c.parent_comment_id,[...(children.get(c.parent_comment_id)||[]),c]));
    const renderComment=c=>'<div class="comment-row '+(c.parent_comment_id?'omni-comment-reply':'')+'" data-comment-id="'+esc(c.id)+'"><b>'+esc(names.get(c.user_id)||'OmniHub user')+'</b><p>'+esc(c.body)+'</p>'+(c.parent_comment_id?'':'<button type="button" class="omni-reply-link" data-comment-reply="'+esc(c.id)+'">Reply</button>')+'</div>';
    const roots=rows.filter(c=>!c.parent_comment_id);
    let parentId=null;
    modal('Comments','<div id="omniCommentList">'+(roots.length?roots.map(c=>renderComment(c)+(children.get(c.id)||[]).map(renderComment).join('')).join(''):'<div class="empty-state">No comments yet. Be the first.</div>')+'</div><div id="omniReplyingTo" class="omni-replying-to" hidden></div><label>Write a comment</label><textarea id="omniNewComment" maxlength="2000" placeholder="Add a comment or reply…"></textarea>','Post comment',async()=>{
      const body=document.getElementById('omniNewComment').value.trim();
      if(!body)return toast('Write a comment first.');
      const result=await sb.from('post_comments').insert({post_id:postId,user_id:user.id,body,parent_comment_id:parentId});
      if(result.error)throw result.error;
      document.getElementById('modalBackdrop').classList.remove('open');
      toast(parentId?'Reply posted.':'Comment posted.'); await refresh();
    });
    document.getElementById('omniCommentList')?.addEventListener('click',event=>{
      const button=event.target.closest('[data-comment-reply]');
      if(!button)return;
      parentId=button.dataset.commentReply;
      const target=rows.find(c=>c.id===parentId);
      const status=document.getElementById('omniReplyingTo');
      status.hidden=false;
      status.innerHTML='Replying to '+esc(names.get(target?.user_id)||'comment')+' <button type="button" id="omniCancelReply">Cancel</button>';
      document.getElementById('omniNewComment').placeholder='Write your reply…';
      document.getElementById('omniCancelReply').onclick=()=>{parentId=null;status.hidden=true;};
      document.getElementById('omniNewComment').focus();
    });
  }

  async function handleFeedAction(event) {
    const button=event.target.closest('[data-feed-action]');
    if(!button)return;
    event.preventDefault(); event.stopPropagation();
    if(!user)return toast('Sign in to interact with posts.');
    const card=button.closest('[data-post-id]'), postId=card?.dataset.postId;
    if(!postId)return;
    const action=button.dataset.feedAction;
    try {
      if(action==='picker'){
        const picker=card.querySelector('.omni-reaction-picker');
        if(picker)picker.hidden=!picker.hidden;
      } else if(action==='react'){
        const reaction=button.dataset.reaction;
        const {data:existing,error:readError}=await sb.from('post_likes').select('reaction').eq('post_id',postId).eq('user_id',user.id).maybeSingle();
        if(readError)throw readError;
        const result=existing?.reaction===reaction
          ? await sb.from('post_likes').delete().eq('post_id',postId).eq('user_id',user.id)
          : await sb.from('post_likes').upsert({post_id:postId,user_id:user.id,reaction},{onConflict:'post_id,user_id'});
        if(result.error)throw result.error;
        await refresh();
      } else if(action==='comments') {
        await loadComments(postId);
      } else if(action==='repost') {
        const {error}=await sb.from('posts').insert({author_id:user.id,body:'',repost_of:postId});
        if(error)throw error;
        toast('Reposted to your feed.'); await refresh();
      } else if(action==='share') {
        const url=location.origin+location.pathname+'#post-'+postId;
        if(navigator.share) await navigator.share({title:'OmniHub post',url});
        else if(navigator.clipboard?.writeText){await navigator.clipboard.writeText(url);toast('Post link copied.');}
        else toast(url);
      } else if(action==='delete') {
        if(!confirm('Delete this post?'))return;
        const {error}=await sb.from('posts').delete().eq('id',postId);
        if(error)throw error;
        toast('Post deleted.'); await refresh();
      }
    } catch(error) { toast(error.message||'Action failed.'); }
  }

  feed.addEventListener('click',handleFeedAction);
  document.addEventListener('click',event=>{
    const compose=event.target.closest('[data-action="compose"]');
    if(compose){event.preventDefault();event.stopImmediatePropagation();showComposer();}
  },true);
  if(more)more.addEventListener('click',()=>loadPage(false));

  function startRealtime() {
    if(channel)sb.removeChannel(channel);
    channel=sb.channel('omni-feed:'+user.id)
      .on('postgres_changes',{event:'*',schema:'public',table:'posts'},()=>scheduleRefresh())
      .on('postgres_changes',{event:'*',schema:'public',table:'post_likes'},()=>scheduleRefresh())
      .on('postgres_changes',{event:'*',schema:'public',table:'post_comments'},()=>scheduleRefresh())
      .subscribe();
  }
  function scheduleRefresh() {
    clearTimeout(refreshTimer);
    refreshTimer=setTimeout(()=>{if(user)refresh();},700);
  }
  async function syncSession(session) {
    user=session?.user||null;
    if(channel){await sb.removeChannel(channel);channel=null;}
    if(user){await refresh();startRealtime();loadDiscoverPeople().catch(e=>toast(e.message||'Could not load suggestions.'));loadTrendingTopics().catch(e=>toast(e.message||'Could not load trending topics.'));}
    else {
      cursor=null;hasMore=false;posts=[];
      list.innerHTML='<div class="empty-state">Sign in to see posts from the people you follow.</div>';
      if(more){more.disabled=true;more.textContent='Load more';}
    }
  }


  let discoverTab='all';
  let trendingTopics=[];
  const discoverResults=document.getElementById('omniDiscoverResults');
  const discoverPeople=document.getElementById('omniDiscoverPeople');
  const discoverTrends=document.getElementById('omniDiscoverTrends');
  const sidebarPeople=document.getElementById('omniSidebarPeople');
  const sidebarTrends=document.getElementById('omniSidebarTrends');

  function extractTopics(text) {
    return (String(text||'').match(/#[\p{L}\p{N}_]{2,30}/gu)||[]).map(x=>x.toLowerCase());
  }
  function renderTopics(target, topics) {
    if(!target)return;
    target.innerHTML=topics.length?topics.map(t=>'<div class="omni-topic" data-topic="'+esc(t.tag)+'"><b>'+esc(t.tag)+'</b><small>'+Number(t.count).toLocaleString()+' posts · 7 days</small></div>').join(''):'<div class="empty-state">No trending hashtags yet. Add a #hashtag to a post to start a topic.</div>';
  }
  async function loadTrendingTopics() {
    if(!user)return;
    const since=new Date(Date.now()-7*86400000).toISOString();
    const {data,error}=await sb.from('posts').select('body,created_at').gte('created_at',since).order('created_at',{ascending:false}).limit(300);
    if(error)throw error;
    const counts=new Map();
    (data||[]).forEach(p=>extractTopics(p.body).forEach(tag=>counts.set(tag,(counts.get(tag)||0)+1)));
    trendingTopics=[...counts.entries()].map(([tag,count])=>({tag,count})).sort((a,b)=>b.count-a.count||a.tag.localeCompare(b.tag)).slice(0,12);
    renderTopics(discoverTrends,trendingTopics);
    renderTopics(sidebarTrends,trendingTopics.slice(0,5));
  }
  function personMarkup(p, compact=false) {
    const name=p.display_name||p.username||'OmniHub user';
    return '<div class="omni-discover-person"><div class="avatar">'+esc(initials(name))+'</div><div class="meta"><b>'+esc(name)+'</b><small>'+esc(p.username?'@'+p.username:'OmniHub member')+(p.is_private?' · Private':'')+'</small></div><button class="follow" data-discover-follow="'+esc(p.id)+'">'+(p.followStatus==='accepted'?'Following':p.followStatus==='pending'?'Requested':'Follow')+'</button></div>';
  }
  async function loadDiscoverPeople() {
    if(!user)return;
    if(discoverPeople)discoverPeople.innerHTML='<div class="empty-state">Finding people…</div>';
    const [{data:profiles,error:profileError},{data:edges,error:edgeError}]=await Promise.all([
      sb.from('profiles').select('id,username,display_name,avatar_url,is_private,created_at').neq('id',user.id).order('created_at',{ascending:false}).limit(40),
      sb.from('user_follows').select('following_id,status').eq('follower_id',user.id)
    ]);
    if(profileError)throw profileError;if(edgeError)throw edgeError;
    const status=new Map((edges||[]).map(e=>[e.following_id,e.status]));
    const people=(profiles||[]).filter(p=>!status.has(p.id)).slice(0,12);
    const markup=people.length?people.map(p=>personMarkup(p,true)).join(''):'<div class="empty-state">No new people to suggest right now.</div>';
    if(discoverPeople)discoverPeople.innerHTML=markup;
    if(sidebarPeople)sidebarPeople.innerHTML=people.slice(0,4).map(p=>personMarkup(p,true)).join('')||'<div class="muted tiny">No suggestions yet.</div>';
  }
  async function searchDiscover(raw) {
    if(!user)return toast('Sign in to search OmniHub.');
    const q=String(raw||'').trim().replace(/[%_,()]/g,' ').slice(0,80);
    if(!q)return toast('Enter a name, post keyword, or hashtag.');
    if(discoverResults)discoverResults.innerHTML='<div class="empty-state">Searching…</div>';
    const wantsTopic=q.startsWith('#');
    const term=wantsTopic?q.slice(1):q;
    const tab=wantsTopic?'topics':discoverTab;
    const safeTerm=term.replace(/[%_,()]/g,' ').trim();
    try {
      let people=[], foundPosts=[];
      if(tab==='all'||tab==='people') {
        const [byName,byHandle]=await Promise.all([
          sb.from('profiles').select('id,username,display_name,avatar_url,is_private').ilike('display_name','%'+safeTerm+'%').neq('id',user.id).limit(15),
          sb.from('profiles').select('id,username,display_name,avatar_url,is_private').ilike('username','%'+safeTerm.replace(/^@/,'')+'%').neq('id',user.id).limit(15)
        ]);
        if(byName.error)throw byName.error;if(byHandle.error)throw byHandle.error;
        const seen=new Set();people=[...(byName.data||[]),...(byHandle.data||[])].filter(p=>!seen.has(p.id)&&seen.add(p.id));
        const {data:edges,error}=await sb.from('user_follows').select('following_id,status').eq('follower_id',user.id);
        if(error)throw error;
        const statuses=new Map((edges||[]).map(e=>[e.following_id,e.status]));
        people=people.map(p=>({...p,followStatus:statuses.get(p.id)}));
      }
      if(tab==='all'||tab==='posts'||tab==='topics') {
        const pattern=wantsTopic?'%#'+safeTerm.replace(/^#/,'')+'%':'%'+safeTerm+'%';
        const {data,error}=await sb.from('posts').select('id,author_id,body,image_url,repost_of,created_at').ilike('body',pattern).order('created_at',{ascending:false}).limit(30);
        if(error)throw error;
        const rows=data||[];
        const authorIds=[...new Set(rows.map(p=>p.author_id))];
        const {data:authors,error:authorError}=authorIds.length?await sb.from('profiles').select('id,username,display_name').in('id',authorIds):{data:[],error:null};
        if(authorError)throw authorError;
        const authorMap=new Map((authors||[]).map(p=>[p.id,p]));
        foundPosts=rows.map(p=>({...p,author:authorMap.get(p.author_id)||{}}));
      }
      const pieces=[];
      if((tab==='all'||tab==='people')&&people.length)pieces.push('<h3>People</h3>'+people.map(p=>personMarkup(p)).join(''));
      else if(tab==='people'||tab==='all')pieces.push('<div class="empty-state">No matching people found.</div>');
      if((tab==='all'||tab==='posts'||tab==='topics')&&foundPosts.length)pieces.push('<h3>Posts</h3>'+foundPosts.map(p=>'<div class="omni-discover-result"><b>'+esc(p.author.display_name||p.author.username||'OmniHub user')+'</b><small> · '+esc(timeAgo(p.created_at))+'</small><p>'+esc(p.body||'')+'</p>'+(safeImage(p.image_url)?'<img class="omni-post-image" src="'+esc(safeImage(p.image_url))+'" alt="Post image" loading="lazy">':'')+'</div>').join(''));
      else if(tab==='posts'||tab==='topics'||tab==='all')pieces.push('<div class="empty-state">No matching posts found.</div>');
      if(tab==='topics') {
        const topics=trendingTopics.filter(t=>t.tag.includes('#'+safeTerm.replace(/^#/,'').toLowerCase()));
        pieces.push('<h3>Trending topics</h3>'+ (topics.length?topics.map(t=>'<div class="omni-topic" data-topic="'+esc(t.tag)+'"><b>'+esc(t.tag)+'</b><small>'+t.count+' posts this week</small></div>').join(''):'<div class="empty-state">No matching trending topics yet.</div>'));
      }
      if(discoverResults)discoverResults.innerHTML=pieces.join('')||'<div class="empty-state">No results found.</div>';
    } catch(error) {
      if(discoverResults)discoverResults.innerHTML='<div class="empty-state">Search failed. '+esc(error.message||'Please try again.')+'</div>';
    }
  }
  async function followDiscovered(id, button) {
    if(!user)return toast('Sign in to follow people.');
    button.disabled=true;
    try {
      const {error}=await sb.from('user_follows').insert({follower_id:user.id,following_id:id});
      if(error&&error.code!=='23505')throw error;
      button.textContent='Requested';button.disabled=false;
      toast('Follow request sent.');await loadDiscoverPeople();
    } catch(error) {button.disabled=false;toast(error.message||'Could not follow this account.');}
  }
  const discoverQuery=document.getElementById('omniDiscoverQuery');
  document.getElementById('omniDiscoverSubmit')?.addEventListener('click',()=>searchDiscover(discoverQuery?.value));
  discoverQuery?.addEventListener('keydown',e=>{if(e.key==='Enter')searchDiscover(discoverQuery.value);});
  document.getElementById('omniRefreshDiscover')?.addEventListener('click',()=>loadDiscoverPeople().catch(e=>toast(e.message)));
  document.querySelectorAll('[data-discover-tab]').forEach(b=>b.addEventListener('click',()=>{
    discoverTab=b.dataset.discoverTab;
    document.querySelectorAll('[data-discover-tab]').forEach(x=>x.classList.toggle('active',x===b));
    if(discoverQuery?.value.trim())searchDiscover(discoverQuery.value);
  }));
  document.addEventListener('click',e=>{
    const follow=e.target.closest('[data-discover-follow]');
    if(follow){e.preventDefault();followDiscovered(follow.dataset.discoverFollow,follow);return;}
    const topic=e.target.closest('[data-topic]');
    if(topic){
      const tag=topic.dataset.topic;
      document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='discover'));
      document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view==='discover'));
      const title=document.getElementById('pageTitle');if(title)title.textContent='Discover';
      if(discoverQuery){discoverQuery.value=tag;discoverTab='topics';document.querySelectorAll('[data-discover-tab]').forEach(x=>x.classList.toggle('active',x.dataset.discoverTab==='topics'));searchDiscover(tag);}
    }
  });
  document.getElementById('globalSearch')?.addEventListener('keydown',e=>{
    if(e.key!=='Enter')return;
    e.preventDefault();e.stopImmediatePropagation();
    const query=e.target.value.trim();
    document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='discover'));
    document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view==='discover'));
    const title=document.getElementById('pageTitle');if(title)title.textContent='Discover';
    if(discoverQuery)discoverQuery.value=query;
    discoverTab=query.startsWith('#')?'topics':'all';
    document.querySelectorAll('[data-discover-tab]').forEach(x=>x.classList.toggle('active',x.dataset.discoverTab===discoverTab));
    searchDiscover(query);
  },true);

  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>syncSession(session),0));
  sb.auth.getSession().then(({data})=>syncSession(data.session));
  feed.querySelectorAll('.feed-card').forEach(card=>card.remove());
  if(list)list.innerHTML='<div class="empty-state">Connecting your feed…</div>';
})();