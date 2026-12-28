(() => {
  const sb = window.omniSupabase;
  const tray = document.getElementById('omniStories');
  if (!sb || !tray) return;
  let user = null, channel = null, stories = [], signed = new Map(), active = [], activeIndex = 0;
  const esc = v => String(v ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const initials = v => String(v || 'OmniHub').split(/\s+/).map(x => x[0]).join('').slice(0,2).toUpperCase();
  const toast = msg => { const el=document.getElementById('toast'); if(el){el.textContent=msg;el.classList.add('show');setTimeout(()=>el.classList.remove('show'),2400);} };
  const modalOpen = (title, body, actions='') => {
    document.getElementById('modalTitle').textContent=title;
    document.getElementById('modalBody').innerHTML=body;
    document.getElementById('modalActions').innerHTML=actions;
    document.getElementById('modalBackdrop').classList.add('open');
  };
  const closeModal = () => document.getElementById('modalBackdrop').classList.remove('open');
  document.getElementById('modalClose')?.addEventListener('click',closeModal);
  async function signedUrl(path) {
    if(!path)return '';
    if(signed.has(path))return signed.get(path);
    const {data,error}=await sb.storage.from('story-media').createSignedUrl(path,900);
    if(error)throw error;
    signed.set(path,data.signedUrl);return data.signedUrl;
  }
  function renderTray() {
    const groups=[];
    for(const s of stories){
      let g=groups.find(x=>x.author_id===s.author_id);
      if(!g){g={author_id:s.author_id,author:s.author,items:[]};groups.push(g);}
      g.items.push(s);
    }
    tray.innerHTML='<button class="story add" data-story-compose><div class="story-ring"><div class="avatar">＋</div></div>Your story</button>'+
      groups.map(g=>'<button class="story" data-story-author="'+esc(g.author_id)+'"><div class="story-ring"><div class="avatar">'+esc(initials(g.author?.display_name||g.author?.username))+'</div></div>'+esc(g.author_id===user?.id?'Your story':g.author?.display_name||g.author?.username||'OmniHub')+'</button>').join('')+
      (groups.length?'':'<span class="muted tiny" style="align-self:center">Stories from people you follow will appear here.</span>');
  }
  async function loadStories() {
    if(!user){stories=[];renderTray();return;}
    const {data,error}=await sb.from('stories').select('id,author_id,body,image_path,audience,created_at,expires_at').gt('expires_at',new Date().toISOString()).order('created_at',{ascending:true}).limit(200);
    if(error)throw error;
    const rows=data||[], ids=[...new Set(rows.map(s=>s.author_id))];
    const [profiles,views]=await Promise.all([
      ids.length?sb.from('profiles').select('id,username,display_name,avatar_url').in('id',ids):Promise.resolve({data:[],error:null}),
      rows.length?sb.from('story_views').select('story_id,viewer_id').in('story_id',rows.map(s=>s.id)):Promise.resolve({data:[],error:null})
    ]);
    if(profiles.error)throw profiles.error;if(views.error)throw views.error;
    const pm=new Map((profiles.data||[]).map(p=>[p.id,p]));
    const vm=new Map();(views.data||[]).forEach(v=>vm.set(v.story_id,(vm.get(v.story_id)||0)+1));
    stories=rows.map(s=>({...s,author:pm.get(s.author_id)||{},viewCount:vm.get(s.id)||0}));
    renderTray();
  }
  function compose() {
    if(!user)return toast('Sign in to share a story.');
    modalOpen('Create a story',
      '<label>Photo (optional, up to 10 MB)</label><input id="omniStoryFile" type="file" accept="image/jpeg,image/png,image/webp,image/gif"><label>Text</label><textarea id="omniStoryBody" maxlength="1000" placeholder="Share a moment…"></textarea><label>Who can see this?</label><select id="omniStoryAudience"><option value="followers">Accepted followers</option><option value="public">Everyone (public profile only)</option></select><p class="muted tiny">Stories expire automatically after 24 hours.</p>',
      '<button class="soft-btn" id="omniStoryCancel">Cancel</button><button class="primary" id="omniStoryPublish">Share story</button>');
    document.getElementById('omniStoryCancel').onclick=closeModal;
    document.getElementById('omniStoryPublish').onclick=publish;
  }
  async function publish() {
    const button=document.getElementById('omniStoryPublish');button.disabled=true;
    let path=null;
    try {
      const body=document.getElementById('omniStoryBody').value.trim();
      const audience=document.getElementById('omniStoryAudience').value;
      const file=document.getElementById('omniStoryFile').files[0];
      if(!body&&!file)throw new Error('Add text or choose a photo.');
      if(file){
        if(!/^image\/(jpeg|png|webp|gif)$/.test(file.type)||file.size>10*1024*1024)throw new Error('Choose a JPG, PNG, WebP, or GIF up to 10 MB.');
        const ext=({ 'image/jpeg':'jpg','image/png':'png','image/webp':'webp','image/gif':'gif'})[file.type];
        path=user.id+'/'+crypto.randomUUID()+'.'+ext;
        const {error}=await sb.storage.from('story-media').upload(path,file,{contentType:file.type,upsert:false});
        if(error)throw error;
      }
      const {error}=await sb.from('stories').insert({author_id:user.id,body,image_path:path,audience});
      if(error)throw error;
      closeModal();toast('Story shared.');await loadStories();
    } catch(e) {
      if(path)await sb.storage.from('story-media').remove([path]).catch(()=>{});
      toast(e.message||'Could not publish story.');
    } finally {button.disabled=false;}
  }
  async function showStory(story) {
    active=stories.filter(s=>s.author_id===story.author_id);activeIndex=active.findIndex(s=>s.id===story.id);
    await renderViewer();
  }
  async function renderViewer() {
    const s=active[activeIndex];if(!s)return closeModal();
    let media='';
    try {const url=await signedUrl(s.image_path);if(url)media='<img class="omni-story-photo" src="'+esc(url)+'" alt="Story photo">';}catch(e){toast('Could not load story image.');}
    const mine=s.author_id===user.id;
    const {data:views,error}=mine?await sb.from('story_views').select('viewer_id,viewed_at').eq('story_id',s.id).order('viewed_at',{ascending:false}):{data:[],error:null};
    let viewerLine='';
    if(mine&&!error){
      const ids=[...new Set((views||[]).map(v=>v.viewer_id))];
      const people=ids.length?await sb.from('profiles').select('id,username,display_name').in('id',ids):{data:[],error:null};
      const names=new Map((people.data||[]).map(p=>[p.id,p.display_name||p.username||'OmniHub user']));
      viewerLine='<div class="omni-story-seen">Seen by '+(views||[]).length+(ids.length?'<div>'+(views||[]).map(v=>esc(names.get(v.viewer_id)||'OmniHub user')).join(' · ')+'</div>':'')+'</div>';
    }
    modalOpen('Story · '+esc(s.author?.display_name||s.author?.username||'OmniHub'),'<div class="omni-story-viewer">'+media+(s.body?'<div class="omni-story-caption">'+esc(s.body)+'</div>':'')+'<div class="omni-story-meta">'+(activeIndex+1)+' of '+active.length+' · expires '+new Date(s.expires_at).toLocaleString()+'</div>'+viewerLine+'</div>',
      '<button class="soft-btn" id="omniStoryPrev">‹</button><button class="soft-btn" id="omniStoryNext">›</button>'+(mine?'<button class="soft-btn" id="omniStoryDelete">Delete</button>':'')+'<button class="primary" id="omniStoryDone">Done</button>');
    document.getElementById('omniStoryDone').onclick=closeModal;
    document.getElementById('omniStoryPrev').onclick=()=>{activeIndex=(activeIndex-1+active.length)%active.length;renderViewer();};
    document.getElementById('omniStoryNext').onclick=()=>{activeIndex=(activeIndex+1)%active.length;renderViewer();};
    document.getElementById('omniStoryDelete')?.addEventListener('click',async()=>{
      if(!confirm('Delete this story?'))return;
      const {error}=await sb.from('stories').delete().eq('id',s.id);if(error){toast(error.message);return;}
      if(s.image_path)await sb.storage.from('story-media').remove([s.image_path]);
      closeModal();toast('Story deleted.');await loadStories();
    });
    if(!mine){
      const {error:viewError}=await sb.from('story_views').upsert({story_id:s.id,viewer_id:user.id},{onConflict:'story_id,viewer_id',ignoreDuplicates:true});
      if(viewError)toast('Could not record story view.');
      else {s.viewCount=(s.viewCount||0)+1;}
    }
  }
  tray.addEventListener('click',e=>{
    const add=e.target.closest('[data-story-compose]');if(add){compose();return;}
    const item=e.target.closest('[data-story-author]');if(item){
      const group=stories.filter(s=>s.author_id===item.dataset.storyAuthor);
      if(group.length)showStory(group[0]).catch(err=>toast(err.message));
    }
  });
  function realtime(){
    if(channel)sb.removeChannel(channel);
    channel=sb.channel('omni-stories:'+user.id)
      .on('postgres_changes',{event:'*',schema:'public',table:'stories'},()=>loadStories().catch(e=>toast(e.message)))
      .on('postgres_changes',{event:'*',schema:'public',table:'story_views'},()=>loadStories().catch(()=>{}))
      .subscribe();
  }
  async function sync(session){
    user=session?.user||null;
    if(channel){await sb.removeChannel(channel);channel=null;}
    if(user){await loadStories();realtime();}
    else{stories=[];renderTray();}
  }
  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>sync(session),0));
  sb.auth.getSession().then(({data})=>sync(data.session));
})();
