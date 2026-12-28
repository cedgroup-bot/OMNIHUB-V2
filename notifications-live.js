(() => {
  const sb=window.omniSupabase;
  const list=document.getElementById('omniNotificationList');
  if(!sb||!list)return;
  const summary=document.getElementById('omniNotificationSummary');
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  let user=null,channel=null,rows=[];
  const toast=m=>window.toast?.(m);
  function render(){
    const unread=rows.filter(x=>!x.read_at).length;
    summary.textContent=unread+' unread · '+rows.length+' recent notifications';
    list.innerHTML=rows.length?rows.map(n=>'<article class="omni-notification-item '+(n.read_at?'':'unread')+'" data-notification-id="'+n.id+'"><div><b>'+esc(n.title)+'</b><p>'+esc(n.body)+'</p><small>'+new Date(n.created_at).toLocaleString()+'</small></div><div><button type="button" data-notification-open="'+n.id+'">'+(n.read_at?'Open':'Mark read')+'</button></div></article>').join(''):'<div class="empty-state">You have no notifications yet.</div>';
  }
  async function load(){
    if(!user){rows=[];summary.textContent='Sign in to see your activity';list.innerHTML='<div class="empty-state">Sign in to see your notifications.</div>';return;}
    const r=await sb.from('notifications').select('id,actor_id,notification_type,title,body,target_path,created_at,read_at').eq('user_id',user.id).is('archived_at',null).order('created_at',{ascending:false}).limit(100);
    if(r.error)throw r.error;rows=r.data||[];render();
  }
  async function markRead(id){
    const r=await sb.from('notifications').update({read_at:new Date().toISOString()}).eq('id',id).eq('user_id',user.id).is('read_at',null);
    if(r.error)throw r.error;await load();
  }
  document.getElementById('omniMarkAllRead')?.addEventListener('click',async()=>{
    if(!user)return;try{const r=await sb.from('notifications').update({read_at:new Date().toISOString()}).eq('user_id',user.id).is('read_at',null);if(r.error)throw r.error;await load();}catch(e){toast(e.message||'Could not update notifications.');}
  });
  list.addEventListener('click',async e=>{
    const b=e.target.closest('[data-notification-open]');if(!b)return;
    const n=rows.find(x=>x.id===b.dataset.notificationOpen);if(!n)return;
    try{if(!n.read_at)await markRead(n.id);if(n.target_path==='marketplace')window.showView?.('marketplace');}catch(err){toast(err.message||'Could not open notification.');}
  });
  function connect(){
    if(channel)sb.removeChannel(channel);
    channel=sb.channel('omni-user-notifications-'+user.id).on('postgres_changes',{event:'*',schema:'public',table:'notifications',filter:'user_id=eq.'+user.id},()=>load().catch(e=>toast(e.message))).subscribe();
  }
  async function sync(session){
    user=session?.user||null;
    if(user){await load();connect();}else{if(channel){sb.removeChannel(channel);channel=null;}await load();}
  }
  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>sync(session).catch(e=>toast(e.message)),0));
  sb.auth.getSession().then(({data})=>sync(data.session)).catch(e=>toast(e.message));
})();