(() => {
  const sb = window.omniSupabase;
  const root = document.getElementById('communities');
  if (!sb || !root) return;

  const listEl = document.getElementById('omniCommunityList');
  const detailEl = document.getElementById('omniCommunityDetail');
  const searchEl = document.getElementById('omniCommunitySearch');
  const countEl = document.getElementById('omniCommunityCount');
  let user = null, communities = [], memberships = new Map(), selectedId = null, realtime = null;

  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const notify = msg => { if (typeof window.toast === 'function') window.toast(msg); };
  const openModal = (title, body, actionLabel, onSubmit) => {
    const back = document.getElementById('modalBackdrop'), titleEl = document.getElementById('modalTitle');
    const bodyEl = document.getElementById('modalBody'), actions = document.getElementById('modalActions');
    if (!back || !titleEl || !bodyEl || !actions) return;
    titleEl.textContent = title; bodyEl.innerHTML = body; actions.replaceChildren();
    const cancel = document.createElement('button'); cancel.className='soft-btn'; cancel.textContent='Cancel';
    cancel.onclick=()=>back.classList.remove('open');
    const submit=document.createElement('button'); submit.className='primary'; submit.textContent=actionLabel;
    submit.onclick=async()=>{submit.disabled=true;try{await onSubmit();}catch(e){notify(e.message||'Action failed.');}finally{submit.disabled=false;}};
    actions.append(cancel,submit); back.classList.add('open');
  };
  const getMembership = id => memberships.get(id) || null;
  const isManager = m => !!m && m.status==='active' && ['owner','admin'].includes(m.role);
  const isModerator = m => !!m && m.status==='active' && ['owner','admin','moderator'].includes(m.role);

  async function load() {
    if (!user) {
      listEl.innerHTML='<div class="empty-state">Sign in to explore communities.</div>';
      detailEl.innerHTML='<div class="empty-state">Your communities will appear here after sign-in.</div>';
      countEl.textContent='Sign in required'; return;
    }
    const [cRes,mRes] = await Promise.all([
      sb.from('communities').select('id,owner_id,name,slug,description,is_private,created_at').order('created_at',{ascending:false}).limit(100),
      sb.from('community_members').select('community_id,user_id,role,status,joined_at').eq('user_id',user.id)
    ]);
    if (cRes.error) throw cRes.error;
    if (mRes.error) throw mRes.error;
    communities=cRes.data||[];
    memberships=new Map((mRes.data||[]).map(m=>[m.community_id,m]));
    countEl.textContent=communities.length+' communities';
    renderList();
    if (selectedId && communities.some(c=>c.id===selectedId)) await openCommunity(selectedId);
    else if (communities.length) await openCommunity(communities[0].id);
    else detailEl.innerHTML='<div class="empty-state">No communities are visible yet. Create one to start a space for your people.</div>';
  }

  function renderList() {
    const q=(searchEl.value||'').trim().toLowerCase();
    const rows=communities.filter(c=>(c.name+' '+c.description).toLowerCase().includes(q));
    listEl.innerHTML=rows.length?rows.map(c=>{
      const m=getMembership(c.id);
      const state=m?.status==='pending'?'Request pending':m?.status==='active'?m.role:'Not joined';
      return '<button type="button" class="omni-community-item '+(selectedId===c.id?'active':'')+'" data-community-open="'+c.id+'"><b>'+esc(c.name)+'</b><small>'+(c.is_private?'Private':'Public')+' · '+esc(state)+'</small><small>'+esc(c.description||'No description yet.')+'</small></button>';
    }).join(''):'<div class="empty-state">No matching communities.</div>';
  }

  async function openCommunity(id) {
    selectedId=id; renderList();
    const c=communities.find(x=>x.id===id); if(!c)return;
    detailEl.innerHTML='<div class="empty-state">Loading community…</div>';
    const m=getMembership(id);
    const [postsRes,rosterRes]=await Promise.all([
      sb.from('community_posts').select('id,author_id,body,created_at,updated_at').eq('community_id',id).order('created_at',{ascending:false}).limit(40),
      sb.from('community_members').select('community_id,user_id,role,status,requested_at,joined_at').eq('community_id',id).order('requested_at',{ascending:true}).limit(100)
    ]);
    if(postsRes.error)throw postsRes.error;
    if(rosterRes.error)throw rosterRes.error;
    const posts=postsRes.data||[], roster=rosterRes.data||[];
    const ids=[...new Set([...posts.map(p=>p.author_id),...roster.filter(x=>x.status==='active').map(x=>x.user_id)])];
    const pRes=ids.length?await sb.from('profiles').select('id,username,display_name').in('id',ids):{data:[],error:null};
    if(pRes.error)throw pRes.error;
    const people=new Map((pRes.data||[]).map(p=>[p.id,p]));
    const active=roster.filter(x=>x.status==='active');
    const pending=roster.filter(x=>x.status==='pending');
    const joinAction=!m?'<button type="button" data-community-join="'+id+'">'+(c.is_private?'Request to join':'Join community')+'</button>':m.status==='pending'?'<span class="omni-community-badge">Request pending</span>':m.status==='rejected'?'<span class="omni-community-badge">Request declined</span>':(m.role!=='owner'?'<button type="button" data-community-leave="'+id+'">Leave community</button>':'');
    const composer=m?.status==='active'?'<div class="omni-community-actions"><button type="button" data-community-post="'+id+'">＋ Start a discussion</button></div>':'';
    const postHtml=posts.length?posts.map(p=>{
      const author=people.get(p.author_id)||{};
      return '<article class="omni-community-post"><header><b>'+esc(author.display_name||author.username||'OmniHub member')+'</b><small>'+esc(new Date(p.created_at).toLocaleString())+'</small></header><p>'+esc(p.body)+'</p>'+(p.author_id===user.id||isModerator(m)?'<div class="omni-community-actions"><button type="button" data-community-delete-post="'+p.id+'">Delete</button></div>':'')+'</article>';
    }).join(''):'<div class="empty-state">No discussions yet. Be the first to start one.</div>';
    const memberHtml=active.map(x=>{
      const person=people.get(x.user_id)||{};
      let roleControl='';
      if(isManager(m)&&x.role!=='owner'&&x.user_id!==user.id){
        const options=m.role==='owner'?['member','moderator','admin']:['member','moderator'];
        roleControl='<select data-community-role="'+x.user_id+'" aria-label="Change member role">'+options.map(r=>'<option value="'+r+'" '+(x.role===r?'selected':'')+'>'+r+'</option>').join('')+'</select>';
      } else roleControl='<small>'+esc(x.role)+'</small>';
      return '<div class="omni-community-member"><div class="meta"><b>'+esc(person.display_name||person.username||'OmniHub member')+'</b><small>@'+esc(person.username||'member')+'</small></div>'+roleControl+'</div>';
    }).join('');
    const requestHtml=isManager(m)&&pending.length?'<h4 class="omni-community-section-title">Membership requests ('+pending.length+')</h4>'+pending.map(x=>{
      const person=people.get(x.user_id)||{};
      return '<div class="omni-community-request"><div class="meta"><b>'+esc(person.display_name||person.username||'OmniHub user')+'</b><small>Requested '+esc(new Date(x.requested_at).toLocaleDateString())+'</small></div><button type="button" data-community-request="approve" data-user="'+x.user_id+'">Approve</button><button type="button" data-community-request="reject" data-user="'+x.user_id+'">Decline</button></div>';
    }).join(''):'';
    detailEl.innerHTML='<div class="omni-community-hero"><h3>'+esc(c.name)+(c.is_private?'<span class="omni-community-badge">Private</span>':'<span class="omni-community-badge">Public</span>')+'</h3><p>'+esc(c.description||'A community on OmniHub.')+'</p><div class="omni-community-actions">'+joinAction+'<span class="muted tiny">'+active.length+' members</span></div>'+composer+'</div>'+
      (m?.status==='active'?'<h4 class="omni-community-section-title">Discussions</h4>'+postHtml:'<div class="empty-state">'+(m?.status==='pending'?'Your request is waiting for an admin.':'Join this community to participate in discussions.')+'</div>')+
      '<h4 class="omni-community-section-title">Members ('+active.length+')</h4><div class="omni-community-members">'+(memberHtml||'<div class="empty-state">No members listed.</div>')+'</div>'+requestHtml;
  }

  async function createCommunity() {
    if(!user)return notify('Sign in to create a community.');
    openModal('Create a community','<label>Community name</label><input id="omniCommunityName" maxlength="80" placeholder="e.g. Design Collective"><label>Short description</label><textarea id="omniCommunityDescription" maxlength="500" placeholder="What is this community about?"></textarea><label>Privacy</label><select id="omniCommunityPrivacy"><option value="false">Public — anyone can join</option><option value="true">Private — approval required</option></select>','Create',async()=>{
      const name=document.getElementById('omniCommunityName').value.trim();
      const description=document.getElementById('omniCommunityDescription').value.trim();
      const is_private=document.getElementById('omniCommunityPrivacy').value==='true';
      if(name.length<2)throw new Error('Community names must be at least 2 characters.');
      const base=name.toLowerCase().normalize('NFKD').replace(/[\u0300-\u036f]/g,'').replace(/[^a-z0-9]+/g,'-').replace(/^-|-$/g,'').slice(0,52)||'community';
      const slug=base+'-'+Math.random().toString(36).slice(2,7);
      const {data,error}=await sb.from('communities').insert({owner_id:user.id,name,slug,description,is_private}).select('id').single();
      if(error)throw error;
      document.getElementById('modalBackdrop').classList.remove('open');
      selectedId=data.id;notify('Community created. You are the owner.');await load();
    });
  }

  async function joinCommunity(id) {
    const {error}=await sb.from('community_members').insert({community_id:id,user_id:user.id});
    if(error&&error.code!=='23505')throw error;
    notify('Private community request sent, or membership activated.');
    await load();await openCommunity(id);
  }

  async function createPost(id) {
    openModal('Start a discussion','<label>Your message</label><textarea id="omniCommunityPostBody" maxlength="5000" placeholder="Share an update with this community…"></textarea>','Publish',async()=>{
      const body=document.getElementById('omniCommunityPostBody').value.trim();
      if(!body)throw new Error('Write a message before publishing.');
      const {error}=await sb.from('community_posts').insert({community_id:id,author_id:user.id,body});
      if(error)throw error;
      document.getElementById('modalBackdrop').classList.remove('open');notify('Discussion published.');await openCommunity(id);
    });
  }

  root.addEventListener('click',async e=>{
    const open=e.target.closest('[data-community-open]'); if(open){try{await openCommunity(open.dataset.communityOpen);}catch(err){notify(err.message);}return;}
    const join=e.target.closest('[data-community-join]'); if(join){join.disabled=true;try{await joinCommunity(join.dataset.communityJoin);}catch(err){join.disabled=false;notify(err.message);}return;}
    const leave=e.target.closest('[data-community-leave]'); if(leave){try{const {error}=await sb.from('community_members').delete().eq('community_id',leave.dataset.communityLeave).eq('user_id',user.id);if(error)throw error;selectedId=null;notify('You left the community.');await load();}catch(err){notify(err.message);}return;}
    const post=e.target.closest('[data-community-post]'); if(post){createPost(post.dataset.communityPost);return;}
    const del=e.target.closest('[data-community-delete-post]'); if(del){try{const {error}=await sb.from('community_posts').delete().eq('id',del.dataset.communityDeletePost);if(error)throw error;notify('Discussion deleted.');await openCommunity(selectedId);}catch(err){notify(err.message);}return;}
    const request=e.target.closest('[data-community-request]'); if(request){try{const {error}=await sb.from('community_members').update({status:request.dataset.communityRequest==='approve'?'active':'rejected'}).eq('community_id',selectedId).eq('user_id',request.dataset.user);if(error)throw error;notify(request.dataset.communityRequest==='approve'?'Member approved.':'Request declined.');await openCommunity(selectedId);}catch(err){notify(err.message);}return;}
  });
  root.addEventListener('change',async e=>{
    const role=e.target.closest('[data-community-role]');if(!role)return;
    try{const {error}=await sb.from('community_members').update({role:role.value}).eq('community_id',selectedId).eq('user_id',role.dataset.communityRole);if(error)throw error;notify('Member role updated.');await openCommunity(selectedId);}catch(err){notify(err.message);await openCommunity(selectedId);}
  });
  searchEl?.addEventListener('input',renderList);
  document.getElementById('omniCommunityCreate')?.addEventListener('click',createCommunity);

  function connectRealtime() {
    if(realtime)sb.removeChannel(realtime);
    realtime=sb.channel('omni-communities-live')
      .on('postgres_changes',{event:'*',schema:'public',table:'communities'},()=>load().catch(e=>notify(e.message)))
      .on('postgres_changes',{event:'*',schema:'public',table:'community_members'},()=>load().catch(e=>notify(e.message)))
      .on('postgres_changes',{event:'*',schema:'public',table:'community_posts'},()=>{if(selectedId)openCommunity(selectedId).catch(e=>notify(e.message));})
      .subscribe();
  }
  async function sync(session) {
    user=session?.user||null;
    if(!user){communities=[];memberships.clear();selectedId=null;await load();return;}
    await load();connectRealtime();
  }
  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>sync(session).catch(e=>notify(e.message)),0));
  sb.auth.getSession().then(({data})=>sync(data.session)).catch(e=>notify(e.message));
})();