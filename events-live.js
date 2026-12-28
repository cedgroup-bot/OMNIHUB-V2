(() => {
  const sb=window.omniSupabase, root=document.getElementById('events');
  if(!sb||!root)return;
  const listEl=document.getElementById('omniEventList'),detailEl=document.getElementById('omniEventDetail');
  const searchEl=document.getElementById('omniEventSearch'),countEl=document.getElementById('omniEventCount');
  let user=null,events=[],communities=[],roles=new Map(),selectedId=null,channel=null,reminderPoll=null,replyTo=null;
  const esc=v=>String(v??'').replace(/[&<>"']/g,c=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const toast=m=>{if(typeof window.toast==='function')window.toast(m);};
  const fmt=(v,tz)=>{try{return new Intl.DateTimeFormat(undefined,{dateStyle:'medium',timeStyle:'short',timeZone:tz||'Asia/Manila'}).format(new Date(v));}catch{return new Date(v).toLocaleString();}};
  const activeRole=id=>roles.get(id);
  const canHost=id=>['owner','admin','moderator'].includes(activeRole(id));
  function modal(title,body,label,submit){
    const back=document.getElementById('modalBackdrop'),titleEl=document.getElementById('modalTitle'),bodyEl=document.getElementById('modalBody'),actions=document.getElementById('modalActions');
    if(!back||!titleEl||!bodyEl||!actions)return;
    titleEl.textContent=title;bodyEl.innerHTML=body;actions.replaceChildren();
    const cancel=document.createElement('button');cancel.className='soft-btn';cancel.textContent='Cancel';cancel.onclick=()=>back.classList.remove('open');
    const ok=document.createElement('button');ok.className='primary';ok.textContent=label;ok.onclick=async()=>{ok.disabled=true;try{await submit();}catch(e){toast(e.message||'Action failed.');}finally{ok.disabled=false;}};
    actions.append(cancel,ok);back.classList.add('open');
  }
  async function load(){
    if(!user){events=[];communities=[];roles.clear();countEl.textContent='Sign in required';listEl.innerHTML='<div class="empty-state">Sign in to browse events.</div>';detailEl.innerHTML='<div class="empty-state">Your community events will appear here.</div>';return;}
    const [ev,members]=await Promise.all([
      sb.from('community_events').select('id,community_id,host_id,title,description,location,starts_at,ends_at,timezone,capacity,created_at').order('starts_at',{ascending:true}).limit(150),
      sb.from('community_members').select('community_id,role,status').eq('user_id',user.id).eq('status','active')
    ]);
    if(ev.error)throw ev.error;if(members.error)throw members.error;
    events=ev.data||[];roles=new Map((members.data||[]).map(x=>[x.community_id,x.role]));
    const ids=[...new Set([...events.map(x=>x.community_id),...(members.data||[]).map(x=>x.community_id)])];
    const cr=ids.length?await sb.from('communities').select('id,name,is_private').in('id',ids):{data:[],error:null};
    if(cr.error)throw cr.error;communities=cr.data||[];
    countEl.textContent=events.length+' events';renderList();
    if(selectedId&&events.some(x=>x.id===selectedId))await openEvent(selectedId);
    else if(events.length)await openEvent(events[0].id);
    else detailEl.innerHTML='<div class="empty-state">No events found. Create one from a community where you are an owner, admin, or moderator.</div>';
  }
  function renderList(){
    const q=(searchEl.value||'').trim().toLowerCase();
    const rows=events.filter(e=>{const c=communities.find(x=>x.id===e.community_id);return (e.title+' '+e.location+' '+(c?.name||'')).toLowerCase().includes(q);});
    listEl.innerHTML=rows.length?rows.map(e=>{
      const c=communities.find(x=>x.id===e.community_id);
      return '<button type="button" class="omni-event-item '+(selectedId===e.id?'active':'')+'" data-event-open="'+e.id+'"><b>'+esc(e.title)+'</b><small>'+esc(c?.name||'Community')+' · '+esc(fmt(e.starts_at,e.timezone))+'</small><small>'+esc(e.location||'Location to be announced')+'</small></button>';
    }).join(''):'<div class="empty-state">No matching events.</div>';
  }
  async function openEvent(id){
    selectedId=id;replyTo=null;renderList();
    const e=events.find(x=>x.id===id);if(!e)return;
    detailEl.innerHTML='<div class="empty-state">Loading event…</div>';
    const [rsvps,comments,myReminder]=await Promise.all([
      sb.from('event_rsvps').select('user_id,status,created_at').eq('event_id',id).in('status',['going','interested']).order('created_at',{ascending:true}),
      sb.from('event_comments').select('id,event_id,author_id,parent_comment_id,body,created_at').eq('event_id',id).order('created_at',{ascending:true}).limit(100),
      sb.from('event_reminders').select('id,remind_at,delivered_at').eq('event_id',id).eq('user_id',user.id).maybeSingle()
    ]);
    if(rsvps.error)throw rsvps.error;if(comments.error)throw comments.error;if(myReminder.error)throw myReminder.error;
    const rsvpRows=rsvps.data||[],commentRows=comments.data||[],myStatus=(await sb.from('event_rsvps').select('status').eq('event_id',id).eq('user_id',user.id).maybeSingle());
    if(myStatus.error)throw myStatus.error;
    const ids=[...new Set([...rsvpRows.map(x=>x.user_id),...commentRows.map(x=>x.author_id),e.host_id])];
    const pr=ids.length?await sb.from('profiles').select('id,username,display_name').in('id',ids):{data:[],error:null};
    if(pr.error)throw pr.error;const people=new Map((pr.data||[]).map(x=>[x.id,x]));
    const c=communities.find(x=>x.id===e.community_id),going=rsvpRows.filter(x=>x.status==='going'),interested=rsvpRows.filter(x=>x.status==='interested');
    const status=myStatus.data?.status||'';
    const host=people.get(e.host_id)||{};
    const member=roles.has(e.community_id);
    const canManage=canHost(e.community_id)||e.host_id===user.id;
    const full=e.capacity!==null&&going.length>=e.capacity&&status!=='going';
    const rsvpButtons=!member?'<button type="button" data-event-join-community="'+e.community_id+'">Join community to RSVP</button>':status==='going'||status==='interested'
      ?'<button type="button" data-event-rsvp="cancel">Cancel RSVP</button>'
      :'<button type="button" class="primary" data-event-rsvp="going" '+(full?'disabled':'')+'>RSVP · Going</button><button type="button" data-event-rsvp="interested">Interested</button>';
    const reminder=myReminder.data;
    const reminderText=reminder&&!reminder.delivered_at?'Reminder set for '+fmt(reminder.remind_at,e.timezone):'No reminder set';
    const reminderControls=member?'<select id="omniEventReminderChoice" aria-label="Reminder time"><option value="60">1 hour before</option><option value="1440">1 day before</option><option value="15">15 minutes before</option></select><button type="button" data-event-reminder="set">Set reminder</button>'+(reminder&&!reminder.delivered_at?'<button type="button" data-event-reminder="remove">Remove reminder</button>':''):'<small class="muted">Join this community to set a reminder.</small>';
    const attendees=rsvpRows.map(x=>{const p=people.get(x.user_id)||{};return '<span class="omni-event-attendee">'+esc(p.display_name||p.username||'OmniHub member')+' · '+esc(x.status)+'</span>';}).join('');
    const commentHtml=commentRows.map(x=>{
      const p=people.get(x.author_id)||{};
      return '<article class="omni-event-comment '+(x.parent_comment_id?'reply':'')+'"><b>'+esc(p.display_name||p.username||'OmniHub member')+'</b><small>'+esc(fmt(x.created_at,e.timezone))+'</small><p>'+esc(x.body)+'</p>'+(x.parent_comment_id?'':'<button type="button" data-event-reply="'+x.id+'">Reply</button>')+(x.author_id===user.id||canManage?'<button type="button" data-event-comment-delete="'+x.id+'">Delete</button>':'')+'</article>';
    }).join('');
    const communityLabel=c?.is_private?'Private community':'Public community';
    detailEl.innerHTML='<div class="omni-event-hero"><h3>'+esc(e.title)+'<span class="omni-event-badge">'+esc(communityLabel)+'</span></h3><p>'+esc(e.description||'No event description provided.')+'</p><div class="omni-event-meta"><span>▣ '+esc(c?.name||'Community')+'</span><span>◷ '+esc(fmt(e.starts_at,e.timezone))+' – '+esc(fmt(e.ends_at,e.timezone))+'</span><span>⌖ '+esc(e.location||'Location to be announced')+'</span><span>Hosted by '+esc(host.display_name||host.username||'Community member')+'</span><span>♙ '+going.length+' going · '+interested.length+' interested'+(e.capacity?' · '+e.capacity+' capacity':'')+'</span></div><div class="omni-event-actions">'+rsvpButtons+'</div><div class="omni-event-actions">'+reminderControls+'</div><small class="muted">'+esc(reminderText)+' · Reminders are checked while OmniHub is open.</small>'+(canManage?'<div class="omni-event-actions"><button type="button" data-event-edit="'+id+'">Edit event</button><button type="button" data-event-delete="'+id+'">Delete event</button></div>':'')+'</div>'+
      '<h4 class="omni-event-section-title">Attendees ('+rsvpRows.length+')</h4><div class="omni-event-attendees">'+(attendees||'<span class="muted tiny">No RSVPs yet.</span>')+'</div>'+
      '<h4 class="omni-event-section-title">Event discussion</h4><div id="omniEventComments">'+(commentHtml||'<div class="empty-state">No discussion yet. Start the conversation.</div>')+'</div>'+(member?'<div class="omni-event-composer">'+(replyTo?'<small class="muted">Replying to a comment · <button type="button" data-event-reply-cancel>Cancel</button></small>':'')+'<textarea id="omniEventCommentBody" maxlength="2000" placeholder="Ask a question or share an update…"></textarea><button type="button" class="primary" data-event-comment-send>Post comment</button></div>':'<small class="muted">Join this community to join the discussion.</small>');
  }
  function createEvent(){
    const eligible=communities.filter(c=>canHost(c.id));
    if(!eligible.length){toast('You need an owner, admin, or moderator role in a community to create an event.');return;}
    const options=eligible.map(c=>'<option value="'+c.id+'">'+esc(c.name)+'</option>').join('');
    const now=new Date(Date.now()+3600000),end=new Date(now.getTime()+3600000);
    const local=d=>new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);
    modal('Create a community event','<label>Community</label><select id="omniEventCommunity">'+options+'</select><label>Event title</label><input id="omniEventTitle" maxlength="120" placeholder="Community meetup"><label>Description</label><textarea id="omniEventDescription" maxlength="5000" placeholder="What will happen at this event?"></textarea><label>Location or meeting link</label><input id="omniEventLocation" maxlength="240" placeholder="Venue or online meeting link"><label>Starts</label><input id="omniEventStart" type="datetime-local" value="'+local(now)+'"><label>Ends</label><input id="omniEventEnd" type="datetime-local" value="'+local(end)+'"><label>Timezone</label><input id="omniEventTimezone" maxlength="64" value="Asia/Manila"><label>Attendee capacity (optional)</label><input id="omniEventCapacity" type="number" min="1" max="1000000" placeholder="Unlimited">','Create event',async()=>{
      const community_id=document.getElementById('omniEventCommunity').value,title=document.getElementById('omniEventTitle').value.trim();
      const description=document.getElementById('omniEventDescription').value.trim(),location=document.getElementById('omniEventLocation').value.trim();
      const starts_at=new Date(document.getElementById('omniEventStart').value).toISOString(),ends_at=new Date(document.getElementById('omniEventEnd').value).toISOString();
      const timezone=document.getElementById('omniEventTimezone').value.trim()||'Asia/Manila',cap=document.getElementById('omniEventCapacity').value;
      if(title.length<3)throw new Error('Event title must be at least 3 characters.');
      if(new Date(ends_at)<=new Date(starts_at))throw new Error('End time must be after start time.');
      const payload={community_id,host_id:user.id,title,description,location,starts_at,ends_at,timezone,capacity:cap?Number(cap):null};
      const {data,error}=await sb.from('community_events').insert(payload).select('id').single();if(error)throw error;
      document.getElementById('modalBackdrop').classList.remove('open');selectedId=data.id;toast('Event created. Community members have been notified.');await load();
    });
  }
  async function editEvent(id){
    const e=events.find(x=>x.id===id);if(!e)return;
    const local=v=>{const d=new Date(v);return new Date(d.getTime()-d.getTimezoneOffset()*60000).toISOString().slice(0,16);};
    modal('Edit event','<label>Title</label><input id="omniEventTitle" maxlength="120" value="'+esc(e.title)+'"><label>Description</label><textarea id="omniEventDescription" maxlength="5000">'+esc(e.description)+'</textarea><label>Location</label><input id="omniEventLocation" maxlength="240" value="'+esc(e.location)+'"><label>Starts</label><input id="omniEventStart" type="datetime-local" value="'+local(e.starts_at)+'"><label>Ends</label><input id="omniEventEnd" type="datetime-local" value="'+local(e.ends_at)+'"><label>Timezone</label><input id="omniEventTimezone" maxlength="64" value="'+esc(e.timezone)+'"><label>Capacity</label><input id="omniEventCapacity" type="number" min="1" max="1000000" value="'+(e.capacity||'')+'">','Save changes',async()=>{
      const title=document.getElementById('omniEventTitle').value.trim(),description=document.getElementById('omniEventDescription').value.trim(),location=document.getElementById('omniEventLocation').value.trim();
      const starts_at=new Date(document.getElementById('omniEventStart').value).toISOString(),ends_at=new Date(document.getElementById('omniEventEnd').value).toISOString(),timezone=document.getElementById('omniEventTimezone').value.trim()||'Asia/Manila',cap=document.getElementById('omniEventCapacity').value;
      if(title.length<3||new Date(ends_at)<=new Date(starts_at))throw new Error('Check the title and event times.');
      const {error}=await sb.from('community_events').update({title,description,location,starts_at,ends_at,timezone,capacity:cap?Number(cap):null}).eq('id',id);if(error)throw error;
      document.getElementById('modalBackdrop').classList.remove('open');toast('Event updated.');await load();
    });
  }
  async function pollReminders(){
    if(!user)return;
    const {data,error}=await sb.from('event_reminders').select('id,event_id,remind_at').is('delivered_at',null).lte('remind_at',new Date().toISOString()).limit(30);
    if(error)return;
    for(const r of data||[]){
      const ev=events.find(x=>x.id===r.event_id);
      const title=ev?.title||'Your community event';
      if('Notification' in window&&Notification.permission==='granted')new Notification('Event reminder',{body:title+' is coming up.'});
      else toast('Reminder: '+title);
      await sb.from('event_reminders').update({delivered_at:new Date().toISOString()}).eq('id',r.id);
    }
  }
  async function setReminder(){
    const e=events.find(x=>x.id===selectedId);if(!e)return;
    const minutes=Number(document.getElementById('omniEventReminderChoice').value);
    const remindAt=new Date(new Date(e.starts_at).getTime()-minutes*60000);
    if(remindAt<=new Date())throw new Error('This reminder time has already passed.');
    if('Notification' in window&&Notification.permission==='default')await Notification.requestPermission();
    const existing=await sb.from('event_reminders').delete().eq('event_id',e.id).eq('user_id',user.id);
    if(existing.error)throw existing.error;
    const {error}=await sb.from('event_reminders').insert({event_id:e.id,user_id:user.id,remind_at:remindAt.toISOString()});
    if(error)throw error;toast('Reminder scheduled. Keep OmniHub open for in-app delivery.');await openEvent(e.id);
  }
  root.addEventListener('click',async ev=>{
    const open=ev.target.closest('[data-event-open]');if(open){try{await openEvent(open.dataset.eventOpen);}catch(e){toast(e.message);}return;}
    if(ev.target.closest('#omniEventCreate')){createEvent();return;}
    const join=ev.target.closest('[data-event-join-community]');if(join){try{const {error}=await sb.from('community_members').insert({community_id:join.dataset.eventJoinCommunity,user_id:user.id});if(error&&error.code!=='23505')throw error;toast('You joined the community.');await load();await openEvent(selectedId);}catch(e){toast(e.message);}return;}
    const rsvp=ev.target.closest('[data-event-rsvp]');if(rsvp){try{const status=rsvp.dataset.eventRsvp==='cancel'?'cancelled':rsvp.dataset.eventRsvp;const {error}=await sb.from('event_rsvps').upsert({event_id:selectedId,user_id:user.id,status},{onConflict:'event_id,user_id'});if(error)throw error;toast(status==='cancelled'?'RSVP cancelled.':'Your RSVP is saved.');await openEvent(selectedId);}catch(e){toast(e.message);}return;}
    const reminder=ev.target.closest('[data-event-reminder]');if(reminder){try{if(reminder.dataset.eventReminder==='set')await setReminder();else{const {error}=await sb.from('event_reminders').delete().eq('event_id',selectedId).eq('user_id',user.id);if(error)throw error;toast('Reminder removed.');await openEvent(selectedId);}}catch(e){toast(e.message);}return;}
    const send=ev.target.closest('[data-event-comment-send]');if(send){try{const body=document.getElementById('omniEventCommentBody').value.trim();if(!body)throw new Error('Write a comment first.');const {error}=await sb.from('event_comments').insert({event_id:selectedId,author_id:user.id,parent_comment_id:replyTo,body});if(error)throw error;replyTo=null;await openEvent(selectedId);}catch(e){toast(e.message);}return;}
    const reply=ev.target.closest('[data-event-reply]');if(reply){replyTo=reply.dataset.eventReply;document.getElementById('omniEventCommentBody')?.focus();detailEl.querySelector('.omni-event-composer')?.scrollIntoView({behavior:'smooth',block:'center'});return;}
    if(ev.target.closest('[data-event-reply-cancel]')){replyTo=null;await openEvent(selectedId);return;}
    const delComment=ev.target.closest('[data-event-comment-delete]');if(delComment){try{const {error}=await sb.from('event_comments').delete().eq('id',delComment.dataset.eventCommentDelete);if(error)throw error;await openEvent(selectedId);}catch(e){toast(e.message);}return;}
    const edit=ev.target.closest('[data-event-edit]');if(edit){editEvent(edit.dataset.eventEdit);return;}
    const del=ev.target.closest('[data-event-delete]');if(del){if(!confirm('Delete this event and its RSVPs, reminders, and discussion?'))return;try{const {error}=await sb.from('community_events').delete().eq('id',del.dataset.eventDelete);if(error)throw error;selectedId=null;toast('Event deleted.');await load();}catch(e){toast(e.message);}return;}
  });
  searchEl?.addEventListener('input',renderList);
  function connect(){
    if(channel)sb.removeChannel(channel);
    channel=sb.channel('omni-events-live')
      .on('postgres_changes',{event:'*',schema:'public',table:'community_events'},()=>load().catch(e=>toast(e.message)))
      .on('postgres_changes',{event:'*',schema:'public',table:'event_rsvps'},()=>{if(selectedId)openEvent(selectedId).catch(e=>toast(e.message));})
      .on('postgres_changes',{event:'*',schema:'public',table:'event_comments'},()=>{if(selectedId)openEvent(selectedId).catch(e=>toast(e.message));})
      .subscribe();
  }
  async function sync(session){
    user=session?.user||null;
    if(channel){sb.removeChannel(channel);channel=null;}
    if(reminderPoll){clearInterval(reminderPoll);reminderPoll=null;}
    await load();
    if(user){connect();await pollReminders();reminderPoll=setInterval(pollReminders,60000);}
  }
  sb.auth.onAuthStateChange((_event,session)=>setTimeout(()=>sync(session).catch(e=>toast(e.message)),0));
  sb.auth.getSession().then(({data})=>sync(data.session)).catch(e=>toast(e.message));
})();