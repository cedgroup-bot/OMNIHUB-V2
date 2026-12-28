(() => {
  const sb = window.omniSupabase;
  const $ = (s, root=document) => root.querySelector(s);
  const esc = s => String(s ?? '').replace(/[&<>"']/g, c => ({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[c]));
  const chatView = $('#chats');
  const list = $('.chat-list');
  const messageBox = $('#messages');
  const form = $('#messageForm');
  if (!sb || !chatView || !list || !messageBox || !form) return;

  let user = null, activeConversation = null, realtime = null, knownMessages = new Set(), authMode = 'signin';
  let conversations = [];
  let messageCache = new Map();
  let replyTarget = null;
  let selectedFiles = [];
  let conversationMemberIds = [];
  let receiptCache = new Map();
  let typingTimer = null;
  let isTyping = false;
  let presenceChannel = null;
  let remoteTyping = new Map();
  const MEDIA_BUCKET = 'chat-media';
  const MAX_FILE_BYTES = 50 * 1024 * 1024;
  const MAX_ATTACHMENTS = 10;

  const say = message => {
    const toast = $('#toast');
    if (!toast) return;
    toast.textContent = message;
    toast.classList.add('show');
    setTimeout(() => toast.classList.remove('show'), 2600);
  };

  const authStrip = document.createElement('section');
  authStrip.className = 'auth-strip';
  authStrip.id = 'omniAuthStrip';
  chatView.prepend(authStrip);

  function renderAuth() {
    if (user) {
      authStrip.innerHTML = '<div class="auth-copy"><b>Connected to OmniHub</b><p>Signed in as ' + esc(user.email || user.id) + '. Your chats sync through your account.</p></div><div class="auth-controls"><button type="button" id="omniSignOut">Sign out</button></div>';
      $('#omniSignOut').onclick = async () => {
        const { error } = await sb.auth.signOut();
        if (error) say(error.message);
      };
      return;
    }
    authStrip.innerHTML = '<div class="auth-copy"><b>' + (authMode === 'signin' ? 'Sign in to your chats' : 'Create your OmniHub account') + '</b><p>Use an email and password to access real conversations across devices.</p></div><form class="auth-controls" id="omniAuthForm">' +
      (authMode === 'signup' ? '<input id="omniDisplayName" placeholder="Display name" autocomplete="name" required>' : '') +
      '<input id="omniEmail" type="email" placeholder="Email address" autocomplete="email" required>' +
      '<input id="omniPassword" type="password" placeholder="Password (6+ characters)" autocomplete="' + (authMode === 'signin' ? 'current-password' : 'new-password') + '" minlength="6" required>' +
      '<button class="primary" type="submit">' + (authMode === 'signin' ? 'Sign in' : 'Create account') + '</button>' +
      '<button type="button" id="omniAuthSwitch">' + (authMode === 'signin' ? 'Create account' : 'I have an account') + '</button></form>';
    $('#omniAuthSwitch').onclick = () => { authMode = authMode === 'signin' ? 'signup' : 'signin'; renderAuth(); };
    $('#omniAuthForm').onsubmit = async e => {
      e.preventDefault();
      const email = $('#omniEmail').value.trim();
      const password = $('#omniPassword').value;
      const display_name = $('#omniDisplayName')?.value.trim() || email.split('@')[0];
      const submit = e.currentTarget.querySelector('[type=submit]');
      submit.disabled = true; submit.textContent = 'Please wait…';
      let result;
      if (authMode === 'signin') result = await sb.auth.signInWithPassword({ email, password });
      else result = await sb.auth.signUp({ email, password, options: { data: { display_name } } });
      submit.disabled = false; submit.textContent = authMode === 'signin' ? 'Sign in' : 'Create account';
      if (result.error) { say(result.error.message); return; }
      if (authMode === 'signup' && !result.data.session) say('Account created. Check your email to confirm, then sign in.');
      else say('Welcome to OmniHub.');
    };
  }

  function setChatPlaceholder(message) {
    messageBox.innerHTML = '<div class="chat-empty">' + esc(message) + '</div>';
  }

  function stopRealtime() {
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = null;
    isTyping = false;
    if (realtime) sb.removeChannel(realtime);
    realtime = null;
    presenceChannel = null;
    remoteTyping = new Map();
    knownMessages = new Set();
    receiptCache = new Map();
    conversationMemberIds = [];
  }

  function receiptLabel(messageId) {
    const rows = receiptCache.get(messageId) || [];
    const total = Math.max(0, conversationMemberIds.filter(id => id !== user?.id).length);
    if (!total) return 'Sent';
    const read = rows.filter(r => r.user_id !== user?.id && r.read_at).length;
    const delivered = rows.filter(r => r.user_id !== user?.id && r.delivered_at).length;
    if (read >= total) return 'Seen by everyone';
    if (read) return 'Seen by ' + read + '/' + total;
    if (delivered) return 'Delivered to ' + delivered + '/' + total;
    return 'Sent';
  }

  function refreshReceiptLabel(messageId) {
    const bubble = messageBox.querySelector('[data-message-id="' + messageId + '"]');
    const meta = bubble?.querySelector('.live-bubble-meta');
    const message = messageCache.get(messageId);
    if (!meta || !message || message.sender_id !== user?.id) return;
    const base = (meta.dataset.baseText || meta.textContent.split(' · ').filter(x => !/^(Sent|Delivered to|Seen by)/.test(x)).join(' · '));
    meta.dataset.baseText = base;
    meta.textContent = base + ' · ' + receiptLabel(messageId);
  }

  async function recordReceipts(messages, readNow = true) {
    if (!user || !activeConversation) return;
    const rows = (messages || []).filter(m => m.sender_id !== user.id && !m.deleted_at);
    if (!rows.length) return;
    const stamp = new Date().toISOString();
    const payload = rows.map(m => ({
      message_id:m.id, conversation_id:activeConversation.id, user_id:user.id,
      delivered_at:stamp, ...(readNow ? {read_at:stamp} : {})
    }));
    const { error } = await sb.from('message_receipts').upsert(payload,{onConflict:'message_id,user_id'});
    if (error) console.warn('Receipt update failed:',error.message);
  }

  async function refreshReceipts(messageIds) {
    if (!messageIds?.length) return;
    const { data, error } = await sb.from('message_receipts')
      .select('message_id,user_id,delivered_at,read_at')
      .in('message_id',messageIds);
    if (error) return;
    receiptCache = new Map();
    (data || []).forEach(row => {
      if (!receiptCache.has(row.message_id)) receiptCache.set(row.message_id,[]);
      receiptCache.get(row.message_id).push(row);
    });
    messageIds.forEach(refreshReceiptLabel);
  }

  function updatePresenceLabel() {
    const small = $('.chat-top small');
    if (!small || !realtime) return;
    const state = realtime.presenceState();
    const online = Object.values(state).flat().filter(p => p.user_id && p.user_id !== user?.id);
    const unique = [...new Set(online.map(p => p.user_id))];
    const names = [...new Set(online.map(p => p.display_name).filter(Boolean))];
    const typing = [...new Set([...remoteTyping.values()])];
    const base = activeConversation?.kind === 'channel' ? 'Channel' : activeConversation?.kind === 'group' ? 'Group conversation' : 'Direct message';
    small.textContent = typing.length ? typing.join(', ') + (typing.length === 1 ? ' is typing…' : ' are typing…') : unique.length ? names.slice(0,3).join(', ') + (unique.length > 3 ? ' +' + (unique.length-3) : '') + ' online' : base + ' · You are here';
    const indicator = $('#omniTypingIndicator');
    if (indicator) indicator.textContent = typing.length ? typing.join(', ') + (typing.length === 1 ? ' is typing…' : ' are typing…') : '';
  }

  function sendTypingState(typing) {
    if (!realtime || !user || isTyping === typing) return;
    isTyping = typing;
    realtime.send({type:'broadcast',event:'typing',payload:{user_id:user.id,display_name:user.user_metadata?.display_name || user.email?.split('@')[0] || 'Member',typing}});
  }

  function handleTypingInput() {
    if (!user || !activeConversation) return;
    sendTypingState(true);
    if (typingTimer) clearTimeout(typingTimer);
    typingTimer = setTimeout(() => sendTypingState(false),1300);
  }

  async function showMediaGallery(conversation) {
    const idsResult = await sb.from('messages').select('id').eq('conversation_id',conversation.id).order('created_at',{ascending:false}).limit(500);
    if (idsResult.error) return say(idsResult.error.message);
    const ids = (idsResult.data || []).map(x => x.id);
    if (!ids.length) return say('No shared media yet.');
    const {data,error} = await sb.from('message_attachments')
      .select('id,message_id,bucket_id,object_path,file_name,mime_type,byte_size,created_at')
      .in('message_id',ids).order('created_at',{ascending:false});
    if (error) return say(error.message);
    if (!data?.length) return say('No shared media yet.');
    let modal = $('#omniMediaGallery');
    if (!modal) {
      modal = document.createElement('div');
      modal.id = 'omniMediaGallery';
      modal.className = 'omni-gallery-backdrop';
      modal.innerHTML = '<section class="omni-gallery" role="dialog" aria-modal="true" aria-label="Shared media"><header><b>Shared media</b><button type="button" aria-label="Close">✕</button></header><div class="omni-gallery-grid"></div></section>';
      chatView.appendChild(modal);
      modal.querySelector('header button').onclick = () => modal.classList.remove('open');
      modal.addEventListener('click',e=>{if(e.target===modal)modal.classList.remove('open');});
    }
    const grid = modal.querySelector('.omni-gallery-grid');
    grid.replaceChildren();
    for (const item of data) {
      const signed = await sb.storage.from(item.bucket_id).createSignedUrl(item.object_path,3600);
      if (signed.error || !signed.data?.signedUrl) continue;
      const card=document.createElement('a'); card.className='omni-gallery-item';
      card.href=signed.data.signedUrl; card.target='_blank'; card.rel='noopener noreferrer';
      const mime=item.mime_type || '';
      if(mime.startsWith('image/')) { const img=document.createElement('img'); img.src=signed.data.signedUrl; img.alt=item.file_name; img.loading='lazy'; card.appendChild(img); }
      else { const icon=document.createElement('span'); icon.className='omni-gallery-file-icon'; icon.textContent=mime.startsWith('video/')?'▶':mime.startsWith('audio/')?'♫':'▤'; card.appendChild(icon); }
      const name=document.createElement('small'); name.textContent=item.file_name; card.appendChild(name);
      grid.appendChild(card);
    }
    modal.classList.add('open');
  }

  function actionButton(action, label, message) {
    const button = document.createElement('button');
    button.type = 'button';
    button.className = 'omni-message-action';
    button.dataset.msgAction = action;
    button.dataset.messageId = message.id;
    button.textContent = label;
    return button;
  }


  async function renderAttachmentRows(rows, container) {
    if (!container) return;
    container.replaceChildren();
    for (const attachment of rows || []) {
      const { data: signed, error: signedError } = await sb.storage
        .from(attachment.bucket_id).createSignedUrl(attachment.object_path, 3600);
      if (signedError || !signed?.signedUrl) continue;
      const url = signed.signedUrl;
      const card = document.createElement('div');
      card.className = 'omni-attachment';
      const mime = attachment.mime_type || '';
      const name = attachment.file_name || 'Attachment';
      if (mime.startsWith('image/')) {
        const previewLink = document.createElement('a');
        previewLink.href = url; previewLink.target = '_blank'; previewLink.rel = 'noopener noreferrer';
        const image = document.createElement('img');
        image.src = url; image.alt = name; image.loading = 'lazy';
        previewLink.appendChild(image); card.appendChild(previewLink);
      } else if (mime.startsWith('video/')) {
        const video = document.createElement('video');
        video.src = url; video.controls = true; video.preload = 'metadata'; video.playsInline = true;
        card.appendChild(video);
      } else if (mime.startsWith('audio/')) {
        const audio = document.createElement('audio');
        audio.src = url; audio.controls = true; audio.preload = 'metadata';
        card.appendChild(audio);
      }
      const link = document.createElement('a');
      link.href = url; link.target = '_blank'; link.rel = 'noopener noreferrer';
      link.textContent = name; link.className = 'omni-attachment-link';
      card.appendChild(link);
      const size = document.createElement('small');
      size.textContent = formatFileSize(attachment.byte_size);
      card.appendChild(size);
      container.appendChild(card);
    }
    if (!container.children.length) container.remove();
  }

  async function renderMessageAttachments(messageId, container) {
    if (!container) return;
    if (container.dataset.loading === 'true') {
      container.dataset.refresh = 'true';
      return;
    }
    container.dataset.loading = 'true';
    const { data, error } = await sb.from('message_attachments')
      .select('id,bucket_id,object_path,file_name,mime_type,byte_size')
      .eq('message_id', messageId)
      .order('created_at', { ascending: true });
    container.dataset.loading = 'false';
    if (container.dataset.refresh === 'true') {
      delete container.dataset.refresh;
      return renderMessageAttachments(messageId, container);
    }
    if (error) { container.textContent = 'Attachments could not be loaded.'; return; }
    await renderAttachmentRows(data || [], container);
  }

  function formatFileSize(bytes) {
    const size = Number(bytes || 0);
    if (size < 1024) return size + ' B';
    if (size < 1024 * 1024) return (size / 1024).toFixed(1) + ' KB';
    return (size / (1024 * 1024)).toFixed(1) + ' MB';
  }

  function renderMessage(message, senderName, reactions = [], attachmentsData = null) {
    if (knownMessages.has(message.id)) return;
    knownMessages.add(message.id);
    messageCache.set(message.id, message);
    const el = document.createElement('div');
    el.className = 'bubble' + (message.sender_id === user?.id ? ' mine' : '');
    el.dataset.messageId = message.id;
    const body = document.createElement('div');
    body.className = 'omni-message-body';
    if (message.reply_to) {
      const parent = messageCache.get(message.reply_to);
      const quote = document.createElement('div');
      quote.className = 'omni-reply-quote';
      quote.textContent = parent ? '↳ ' + (parent.body || 'Message') : '↳ Replied message';
      el.appendChild(quote);
    }
    if (message.forwarded_from) {
      const forwarded = document.createElement('small');
      forwarded.className = 'omni-forwarded-label';
      forwarded.textContent = 'Forwarded';
      el.appendChild(forwarded);
    }
    body.textContent = message.deleted_at ? 'This message was deleted' : (message.body || '');
    el.appendChild(body);
    if (!message.deleted_at && message.message_type !== 'text') {
      const attachments = document.createElement('div');
      attachments.className = 'omni-attachments';
      el.appendChild(attachments);
      if (Array.isArray(attachmentsData)) renderAttachmentRows(attachmentsData, attachments);
      else renderMessageAttachments(message.id, attachments);
    }
    const meta = document.createElement('span');
    meta.className = 'live-bubble-meta';
    meta.textContent = (senderName || (message.sender_id === user?.id ? 'You' : 'Member')) +
      ' · ' + new Date(message.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) +
      (message.edited_at && !message.deleted_at ? ' · edited' : '') +
      (message.pinned_at ? ' · 📌 pinned' : '');
    if (message.sender_id === user?.id) meta.dataset.baseText = meta.textContent;
    el.appendChild(meta);
    if (message.sender_id === user?.id) refreshReceiptLabel(message.id);
    const reactionLine = document.createElement('div');
    reactionLine.className = 'omni-reaction-line';
    reactionLine.dataset.reactionsFor = message.id;
    renderReactionLine(reactionLine, reactions);
    el.appendChild(reactionLine);
    if (!message.deleted_at) {
      const actions = document.createElement('div');
      actions.className = 'omni-message-actions';
      actions.append(actionButton('reply','↩ Reply',message), actionButton('react','☺ React',message), actionButton('forward','↗ Forward',message));
      if (message.sender_id === user?.id) {
        actions.append(actionButton('edit','Edit',message), actionButton('delete','Delete',message), actionButton('pin',message.pinned_at ? 'Unpin' : 'Pin',message));
      }
      el.appendChild(actions);
    }
    messageBox.appendChild(el);
    messageBox.scrollTop = messageBox.scrollHeight;
  }

  function renderReactionLine(container, reactions) {
    container.innerHTML = '';
    const counts = {};
    (reactions || []).forEach(r => { counts[r.emoji] = (counts[r.emoji] || 0) + 1; });
    Object.entries(counts).forEach(([emoji,count]) => {
      const item = document.createElement('span');
      item.textContent = emoji + ' ' + count;
      container.appendChild(item);
    });
  }

  async function refreshReactions(messageId) {
    if (!messageCache.has(messageId)) return;
    const { data } = await sb.from('message_reactions').select('message_id,user_id,emoji').eq('message_id',messageId);
    const line = messageBox.querySelector('[data-reactions-for="' + messageId + '"]');
    if (line) renderReactionLine(line, data || []);
  }

  function setReplyTarget(message) {
    replyTarget = message || null;
    let banner = $('#omniReplyBanner');
    if (!banner) {
      banner = document.createElement('div');
      banner.id = 'omniReplyBanner';
      banner.className = 'omni-reply-banner';
      form.insertAdjacentElement('beforebegin', banner);
    }
    banner.innerHTML = '';
    if (!replyTarget) { banner.style.display = 'none'; return; }
    banner.style.display = 'flex';
    const label = document.createElement('span');
    label.textContent = 'Replying to: ' + String(replyTarget.body || '').slice(0,100);
    const close = document.createElement('button');
    close.type = 'button'; close.textContent = 'Cancel';
    close.onclick = () => setReplyTarget(null);
    banner.append(label, close);
    $('#messageInput').focus();
  }

  async function handleMessageAction(action, message) {
    if (!message || !activeConversation) return;
    if (action === 'reply') return setReplyTarget(message);
    if (action === 'react') {
      const emoji = (prompt('Choose a reaction emoji:', '❤️') || '').trim();
      if (!emoji) return;
      const existing = await sb.from('message_reactions').select('message_id').eq('message_id',message.id).eq('user_id',user.id).eq('emoji',emoji).maybeSingle();
      if (existing.data) {
        const removed = await sb.from('message_reactions').delete().eq('message_id',message.id).eq('user_id',user.id).eq('emoji',emoji);
        if (removed.error) return say(removed.error.message);
      } else {
        const added = await sb.from('message_reactions').insert({message_id:message.id,user_id:user.id,emoji});
        if (added.error) return say(added.error.message);
      }
      return refreshReactions(message.id);
    }
    if (action === 'edit') {
      if (message.sender_id !== user.id || message.deleted_at) return;
      const body = prompt('Edit your message:', message.body);
      if (body === null || !body.trim()) return;
      const { error } = await sb.from('messages').update({body:body.trim().slice(0,20000),edited_at:new Date().toISOString()}).eq('id',message.id);
      if (error) say(error.message); else { say('Message edited.'); await showConversation(activeConversation); }
      return;
    }
    if (action === 'delete') {
      if (message.sender_id !== user.id || message.deleted_at) return;
      if (!confirm('Delete this message for everyone?')) return;
      const { error } = await sb.from('messages').update({body:'',deleted_at:new Date().toISOString()}).eq('id',message.id);
      if (error) say(error.message); else { say('Message deleted.'); await showConversation(activeConversation); }
      return;
    }
    if (action === 'pin') {
      if (message.sender_id !== user.id) return;
      const { error } = await sb.from('messages').update({pinned_at:message.pinned_at ? null : new Date().toISOString()}).eq('id',message.id);
      if (error) say(error.message); else { say(message.pinned_at ? 'Message unpinned.' : 'Message pinned.'); await showConversation(activeConversation); }
      return;
    }
    if (action === 'forward') {
      const targets = conversations.filter(c => c.id !== activeConversation.id && (c.kind !== 'channel' || ['owner','admin'].includes(c.role)));
      if (!targets.length) return say('Create another conversation before forwarding.');
      const choices = targets.map((c,i) => (i+1) + '. ' + c.displayTitle + ' (' + c.kind + ')').join('\n');
      const choice = Number(prompt('Forward to which conversation? Enter its number:\n' + choices));
      const target = targets[choice - 1];
      if (!target) return;
      const { error } = await sb.from('messages').insert({
        conversation_id:target.id,sender_id:user.id,body:message.body,message_type:message.message_type || 'text',forwarded_from:message.id
      });
      if (error) say(error.message); else say('Message forwarded.');
    }
  }

  messageBox.addEventListener('click', e => {
    const button = e.target.closest('[data-msg-action]');
    if (!button) return;
    const message = messageCache.get(button.dataset.messageId);
    handleMessageAction(button.dataset.msgAction, message);
  });

  async function showConversation(conversation) {
    activeConversation = conversation;
    stopRealtime();
    $('#chatName').textContent = conversation.displayTitle;
    $('#chatAvatar').textContent = conversation.avatar || 'OH';
    const sub = conversation.kind === 'group' ? 'Group conversation' : conversation.kind === 'channel' ? 'Channel · ' + (conversation.role === 'owner' || conversation.role === 'admin' ? 'You can publish' : 'Read-only') : 'OmniHub direct message';
    $('.chat-top small').textContent = sub;
    const composerInput = $('#messageInput');
    const composerSend = form.querySelector('.send');
    const canPost = conversation.kind !== 'channel' || ['owner','admin'].includes(conversation.role);
    composerInput.disabled = !canPost;
    composerInput.placeholder = canPost ? 'Write a message...' : 'Only channel admins can publish';
    composerSend.disabled = !canPost;
    let tools = $('#omniConversationTools');
    if (!tools) {
      tools = document.createElement('div');
      tools.id = 'omniConversationTools';
      tools.style.cssText = 'display:flex;gap:6px;align-items:center;margin-left:auto';
      $('.chat-top').appendChild(tools);
    }
    tools.innerHTML = '<button type="button" class="icon-btn" id="omniMembersBtn" title="View members">Members</button><button type="button" class="icon-btn" id="omniMediaBtn" title="Browse shared media">Media</button>' +
      (conversation.kind !== 'direct' && ['owner','admin'].includes(conversation.role) ? '<button type="button" class="icon-btn" id="omniAddMembersBtn" title="Add members">＋ Add</button>' : '');
    $('#omniMediaBtn').onclick = () => showMediaGallery(conversation);
    $('#omniMembersBtn').onclick = () => viewMembers(conversation);
    if ($('#omniAddMembersBtn')) $('#omniAddMembersBtn').onclick = () => addMembers(conversation);
    let typingIndicator = $('#omniTypingIndicator');
    if (!typingIndicator) { typingIndicator = document.createElement('div'); typingIndicator.id = 'omniTypingIndicator'; typingIndicator.className = 'omni-typing-indicator'; form.insertAdjacentElement('beforebegin',typingIndicator); }
    typingIndicator.textContent = '';
    setChatPlaceholder('Loading messages…');
    messageCache = new Map();
    setReplyTarget(null);
    const { data, error } = await sb.from('messages')
      .select('id,conversation_id,sender_id,body,message_type,created_at,deleted_at,edited_at,pinned_at,reply_to,forwarded_from')
      .eq('conversation_id', conversation.id)
      .order('created_at', { ascending: true })
      .limit(100);
    if (error) { setChatPlaceholder(error.message); return; }
    messageBox.innerHTML = '';
    const senderIds = [...new Set((data || []).map(m => m.sender_id))];
    let profiles = {};
    if (senderIds.length) {
      const result = await sb.from('profiles').select('id,display_name').in('id', senderIds);
      (result.data || []).forEach(p => profiles[p.id] = p.display_name);
    }
    (data || []).forEach(m => messageCache.set(m.id,m));
    const memberResult = await sb.from('conversation_members').select('user_id').eq('conversation_id',conversation.id);
    conversationMemberIds = (memberResult.data || []).map(x => x.user_id);
    await refreshReceipts((data || []).filter(m=>m.sender_id===user.id).map(m=>m.id));
    await recordReceipts(data || [], document.visibilityState === 'visible');
    const messageIds = (data || []).map(m => m.id);
    let reactionRows = [];
    if (messageIds.length) {
      const rr = await sb.from('message_reactions').select('message_id,user_id,emoji').in('message_id',messageIds);
      reactionRows = rr.data || [];
    }
    let attachmentRows = [];
    if (messageIds.length) {
      const ar = await sb.from('message_attachments')
        .select('id,message_id,bucket_id,object_path,file_name,mime_type,byte_size,created_at')
        .in('message_id', messageIds).order('created_at', { ascending: true });
      attachmentRows = ar.data || [];
    }
    const attachmentsByMessage = new Map();
    attachmentRows.forEach(a => {
      if (!attachmentsByMessage.has(a.message_id)) attachmentsByMessage.set(a.message_id, []);
      attachmentsByMessage.get(a.message_id).push(a);
    });
    (data || []).forEach(m => renderMessage(m, profiles[m.sender_id], reactionRows.filter(r => r.message_id === m.id), attachmentsByMessage.get(m.id) || []));
    if (!data?.length) setChatPlaceholder('This conversation is ready. Send the first message.');
    realtime = sb.channel('omni-chat:' + conversation.id,{config:{private:true,presence:{key:user.id}}})
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + conversation.id }, async payload => {
        if (payload.eventType === 'INSERT') {
          const m = payload.new;
          if (!messageBox.querySelector('.bubble') && messageBox.querySelector('.chat-empty')) messageBox.innerHTML = '';
          let name = m.sender_id === user.id ? 'You' : 'Member';
          if (m.sender_id !== user.id) {
            const p = await sb.from('profiles').select('display_name').eq('id', m.sender_id).maybeSingle();
            name = p.data?.display_name || name;
          }
          const parent = m.reply_to ? await sb.from('messages').select('id,body').eq('id',m.reply_to).maybeSingle() : null;
          if (parent?.data) messageCache.set(parent.data.id,parent.data);
          renderMessage(m, name);
          if (m.sender_id !== user.id && document.visibilityState === 'visible') recordReceipts([m],true);
          else if (m.sender_id !== user.id) recordReceipts([m],false);
        } else if (payload.eventType === 'UPDATE') {
          const m = payload.new;
          const old = messageBox.querySelector('[data-message-id="' + m.id + '"]');
          if (old) {
            messageCache.set(m.id,m);
            const body = old.querySelector('.omni-message-body');
            if (body) body.textContent = m.deleted_at ? 'This message was deleted' : m.body;
            const meta = old.querySelector('.live-bubble-meta');
            if (meta) meta.textContent = (m.sender_id === user.id ? 'You' : 'Member') + ' · ' + new Date(m.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'}) + (m.edited_at && !m.deleted_at ? ' · edited' : '') + (m.pinned_at ? ' · 📌 pinned' : '');
            const pin = old.querySelector('[data-msg-action="pin"]');
            if (pin) pin.textContent = m.pinned_at ? 'Unpin' : 'Pin';
            if (m.deleted_at) old.querySelector('.omni-message-actions')?.remove();
          }
        }
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_reactions' }, payload => {
        const reaction = payload.new || payload.old;
        if (reaction?.message_id) refreshReactions(reaction.message_id);
      })
      .on('postgres_changes', { event: '*', schema: 'public', table: 'message_receipts', filter:'conversation_id=eq.' + conversation.id }, payload => {
        const row = payload.new || payload.old;
        if (!row?.message_id) return;
        if (!receiptCache.has(row.message_id)) receiptCache.set(row.message_id,[]);
        const rows = receiptCache.get(row.message_id);
        const index = rows.findIndex(x=>x.user_id===row.user_id);
        if (payload.eventType==='DELETE') { if(index>=0) rows.splice(index,1); }
        else if(index>=0) rows[index]=row; else rows.push(row);
        refreshReceiptLabel(row.message_id);
      })
      .on('presence',{event:'sync'},updatePresenceLabel)
      .on('broadcast',{event:'typing'},payload=>{
        const info=payload.payload || {};
        if(!info.user_id || info.user_id===user.id) return;
        if(info.typing) {
          remoteTyping.set(info.user_id,info.display_name || 'Someone');
          setTimeout(()=>{remoteTyping.delete(info.user_id);updatePresenceLabel();},2600);
        } else remoteTyping.delete(info.user_id);
        updatePresenceLabel();
      })
      .on('postgres_changes', { event: 'INSERT', schema: 'public', table: 'message_attachments' }, payload => {
        const messageId = payload.new?.message_id;
        if (!messageId || !messageCache.has(messageId)) return;
        const bubble = messageBox.querySelector('[data-message-id="' + messageId + '"]');
        if (!bubble) return;
        let target = bubble.querySelector('.omni-attachments');
        if (!target) {
          target = document.createElement('div');
          target.className = 'omni-attachments';
          bubble.appendChild(target);
        }
        renderMessageAttachments(messageId, target);
      }).subscribe(async status => {
        if(status==='SUBSCRIBED') {
          await realtime.track({user_id:user.id,display_name:user.user_metadata?.display_name || user.email?.split('@')[0] || 'Member',typing:false,online_at:new Date().toISOString()});
          updatePresenceLabel();
        }
      });
  }

  async function loadConversations() {
    if (!user) {
      conversations = [];
      list.querySelectorAll('[data-chat], [data-chat-id], .chat-empty').forEach(el => el.remove());
      setChatPlaceholder('Sign in above to load your conversations.');
      $('#chatName').textContent = 'Your chats';
      $('.chat-top small').textContent = 'Sign in to get started';
      return;
    }
    const { data, error } = await sb.from('conversation_members')
      .select('conversation_id,role,conversations(id,kind,title,created_at)')
      .eq('user_id', user.id)
      .order('joined_at', { ascending: false });
    if (error) { say(error.message); return; }
    const rows = data || [];
    conversations = [];
    for (const row of rows) {
      const c = row.conversations;
      if (!c) continue;
      let title = c.title || (c.kind === 'direct' ? 'Direct message' : 'Untitled conversation');
      let avatar = title.split(/\s+/).map(x => x[0]).join('').slice(0,2).toUpperCase();
      let otherId = null;
      if (c.kind === 'direct') {
        const members = await sb.from('conversation_members').select('user_id').eq('conversation_id', c.id);
        otherId = (members.data || []).map(m => m.user_id).find(id => id !== user.id) || null;
        if (otherId) {
          const p = await sb.from('profiles').select('display_name,username').eq('id', otherId).maybeSingle();
          if (p.data) { title = p.data.display_name; avatar = title.split(/\s+/).map(x => x[0]).join('').slice(0,2).toUpperCase(); }
        }
      }
      conversations.push({ id:c.id, kind:c.kind, title, displayTitle:title, avatar, role:row.role, otherUserId: c.kind === 'direct' ? otherId : null, created_at:c.created_at });
    }
    list.querySelectorAll('[data-chat], [data-chat-id], .chat-empty').forEach(el => el.remove());
    const search = $('#omniChatSearch');
    const tools = $('.chat-tools');
    if (!search) {
      const input = document.createElement('input');
      input.className = 'search chat-list-search'; input.id = 'omniChatSearch'; input.placeholder = 'Search chats…';
      tools?.insertAdjacentElement('afterend', input);
      input.addEventListener('input', () => filterRows(input.value));
    }
    if (!conversations.length) {
      const empty = document.createElement('div');
      empty.className = 'chat-empty'; empty.textContent = 'No conversations yet. Start a chat with someone by username.';
      list.appendChild(empty);
    }
    conversations.forEach(c => {
      const row = document.createElement('div');
      row.className = 'chat-row'; row.dataset.chatId = c.id;
      row.innerHTML = '<div class="avatar">' + esc(c.avatar) + '</div><div class="meta"><b>' + esc(c.displayTitle) + '</b><p>' + (c.kind === 'group' ? 'Group' : c.kind === 'channel' ? 'Channel' : 'Direct message') + '</p></div><time>' + esc(c.kind) + '</time>';
      row.addEventListener('click', () => {
        list.querySelectorAll('.chat-row').forEach(x => x.classList.toggle('selected', x === row));
        showConversation(c);
      });
      list.appendChild(row);
    });
    if (conversations.length) {
      const selected = conversations.find(c => c.id === activeConversation?.id) || conversations[0];
      const row = list.querySelector('[data-chat-id="' + selected.id + '"]');
      row?.classList.add('selected');
      await showConversation(selected);
    } else {
      stopRealtime(); activeConversation = null; setChatPlaceholder('Start a new chat using the + New chat button.');
    }
  }

  function filterRows(query) {
    const q = query.toLowerCase();
    list.querySelectorAll('.chat-row').forEach(row => row.style.display = row.textContent.toLowerCase().includes(q) ? '' : 'none');
  }

  async function findProfilesFromPrompt(label) {
    const raw = prompt(label);
    if (raw === null) return null;
    if (!raw.trim()) return [];
    const usernames = [...new Set(raw.split(',').map(x => x.trim().replace(/^@/, '').toLowerCase()).filter(Boolean))];
    if (!usernames.length) return null;
    const { data, error } = await sb.from('profiles').select('id,username,display_name').in('username', usernames);
    if (error) { say(error.message); return null; }
    const found = data || [];
    const missing = usernames.filter(name => !found.some(p => p.username?.toLowerCase() === name));
    if (missing.length) { say('Username not found: ' + missing.join(', ')); return null; }
    return found.filter(p => p.id !== user.id);
  }

  async function createCommunity(kind) {
    if (!user) return say('Sign in before creating a group or channel.');
    const title = prompt(kind === 'group' ? 'Group name:' : 'Channel name:');
    if (!title?.trim()) return;
    const description = prompt('Description (optional):') || '';
    const invitees = await findProfilesFromPrompt('Invite usernames separated by commas (optional):');
    if (invitees === null) return;
    const { data: convo, error } = await sb.from('conversations')
      .insert({ kind, title: title.trim().slice(0,80), description: description.trim().slice(0,500), created_by:user.id, is_public:false })
      .select().single();
    if (error) return say(error.message);
    const owner = await sb.from('conversation_members').insert({ conversation_id:convo.id, user_id:user.id, role:'owner' });
    if (owner.error) { await sb.from('conversations').delete().eq('id',convo.id); return say(owner.error.message); }
    if (invitees.length) {
      const added = await sb.from('conversation_members').insert(invitees.map(p => ({conversation_id:convo.id,user_id:p.id,role:'member'})));
      if (added.error) {
        say('Created, but some invitations could not be added: ' + added.error.message);
      } else say(kind === 'group' ? 'Group created and members invited.' : 'Private channel created and members invited.');
    } else say(kind === 'group' ? 'Group created.' : 'Private channel created.');
    await loadConversations();
  }

  async function viewMembers(conversation) {
    const { data, error } = await sb.from('conversation_members').select('user_id,role').eq('conversation_id',conversation.id).order('joined_at');
    if (error) return say(error.message);
    const ids = (data || []).map(m => m.user_id);
    const profilesResult = ids.length ? await sb.from('profiles').select('id,username,display_name').in('id',ids) : {data:[]};
    const profiles = profilesResult.data || [];
    const lines = (data || []).map(m => {
      const p = profiles.find(x => x.id === m.user_id);
      return (p?.display_name || 'Member') + ' · @' + (p?.username || 'unknown') + ' · ' + m.role;
    });
    alert((conversation.displayTitle || 'Conversation') + '\\n\\n' + lines.join('\\n'));
    if (['owner','admin'].includes(conversation.role)) {
      const removeName = prompt('Remove a member by username? Leave blank to keep everyone:');
      if (removeName?.trim()) {
        const target = profiles.find(p => p.username?.toLowerCase() === removeName.trim().replace(/^@/,'').toLowerCase());
        if (!target) return say('That username is not in this conversation.');
        const member = (data || []).find(m => m.user_id === target.id);
        if (!member) return say('That user is not a member.');
        if (member.role === 'owner') return say('The owner cannot be removed here.');
        const removed = await sb.from('conversation_members').delete().eq('conversation_id',conversation.id).eq('user_id',target.id);
        if (removed.error) return say(removed.error.message);
        say('Member removed.');
        await loadConversations();
      }
    }
  }

  async function addMembers(conversation) {
    if (!['owner','admin'].includes(conversation.role)) return say('Only group or channel admins can invite members.');
    const invitees = await findProfilesFromPrompt('Add usernames separated by commas:');
    if (!invitees?.length) return;
    const existing = await sb.from('conversation_members').select('user_id').eq('conversation_id',conversation.id);
    const already = new Set((existing.data || []).map(x => x.user_id));
    const newMembers = invitees.filter(p => !already.has(p.id));
    if (!newMembers.length) return say('Those users are already members.');
    const { error } = await sb.from('conversation_members').insert(newMembers.map(p => ({conversation_id:conversation.id,user_id:p.id,role:'member'})));
    if (error) return say(error.message);
    say(newMembers.length + ' member(s) added.');
    await loadConversations();
  }


  let notificationChannel = null;
  let notificationUnreadCount = 0;

  function formatNotificationTime(value) {
    const date = new Date(value);
    const seconds = Math.max(0,Math.floor((Date.now()-date.getTime())/1000));
    if(seconds<60)return 'Just now';
    if(seconds<3600)return Math.floor(seconds/60)+'m ago';
    if(seconds<86400)return Math.floor(seconds/3600)+'h ago';
    return date.toLocaleDateString();
  }

  function updateNotificationBadges(count) {
    notificationUnreadCount = count;
    document.querySelectorAll('[data-action="notifications"]').forEach(button => {
      let badge = button.querySelector('.omni-notification-badge');
      if(count>0) {
        if(!badge){badge=document.createElement('span');badge.className='omni-notification-badge';button.appendChild(badge);}
        badge.textContent=count>99?'99+':String(count);
      } else if(badge) badge.remove();
    });
  }

  async function refreshNotificationCount() {
    if(!user)return updateNotificationBadges(0);
    const {count,error}=await sb.from('notifications').select('id',{count:'exact',head:true}).is('read_at',null).is('archived_at',null);
    if(!error)updateNotificationBadges(count||0);
  }

  function openNotificationsView() {
    document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='notifications'));
    document.querySelectorAll('[data-view]').forEach(x=>x.classList.remove('active'));
    const title=$('#pageTitle'); if(title)title.textContent='Notifications';
    loadNotificationCenter();
  }

  async function loadNotificationPreferences() {
    if(!user)return;
    const {data,error}=await sb.from('notification_preferences').select('*').eq('user_id',user.id).maybeSingle();
    if(error)return;
    const values=data||{messages_enabled:true,replies_enabled:true,mentions_enabled:true,follows_enabled:true,reactions_enabled:true,events_enabled:true};
    document.querySelectorAll('[data-pref]').forEach(input=>{input.checked=values[input.dataset.pref]!==false;});
  }

  async function loadNotificationCenter() {
    const list=$('#omniNotificationList');
    if(!list)return;
    if(!user){list.innerHTML='<div class="empty-state">Sign in to see your notifications.</div>';return;}
    list.innerHTML='<div class="empty-state">Loading activity…</div>';
    const {data,error}=await sb.from('notifications')
      .select('id,actor_id,conversation_id,message_id,notification_type,title,body,created_at,read_at')
      .is('archived_at',null).order('created_at',{ascending:false}).limit(100);
    if(error){list.textContent='Could not load notifications: '+error.message;return;}
    const actorIds=[...new Set((data||[]).map(x=>x.actor_id).filter(Boolean))];
    let actors={};
    if(actorIds.length){
      const result=await sb.from('profiles').select('id,display_name,username').in('id',actorIds);
      (result.data||[]).forEach(p=>actors[p.id]=p);
    }
    list.replaceChildren();
    const unread=(data||[]).filter(x=>!x.read_at).length;
    const summary=$('#omniNotificationSummary');
    if(summary)summary.textContent=unread+' unread · '+(data||[]).length+' recent';
    if(!data?.length){list.innerHTML='<div class="empty-state">You are all caught up. New messages and mentions will appear here.</div>';}
    for(const item of data||[]){
      const row=document.createElement('article');row.className='omni-notification-row'+(!item.read_at?' unread':'');
      const icon=document.createElement('div');icon.className='omni-notification-icon';
      icon.textContent=item.notification_type==='mention'?'@':item.notification_type==='reply'||item.notification_type==='post_reply'?'↩':item.notification_type==='post_reaction'?'♥':item.notification_type==='post_comment'?'◯':item.notification_type.startsWith('event_')?'▣':item.notification_type==='follow'||item.notification_type==='follow_request'?'＋':item.notification_type==='system'?'✦':'✉';
      const copy=document.createElement('div');copy.className='omni-notification-copy';
      const actor=actors[item.actor_id];
      const heading=document.createElement('b');heading.textContent=(actor?.display_name?actor.display_name+' · ':'')+item.title;
      const body=document.createElement('p');body.textContent=item.body||'';
      const time=document.createElement('time');time.textContent=formatNotificationTime(item.created_at);
      copy.append(heading,body,time);
      row.append(icon,copy);
      if(!item.read_at){
        const mark=document.createElement('button');mark.type='button';mark.textContent='Mark read';
        mark.onclick=()=>markNotificationRead(item.id);
        row.appendChild(mark);
      }
      row.addEventListener('click',e=>{
        if(e.target.closest('button'))return;
        if(item.conversation_id){
          const conversation=conversations.find(c=>c.id===item.conversation_id);
          if(conversation){showConversation(conversation);document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='chats'));document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view==='chats'));if(item.message_id)setTimeout(()=>messageBox.querySelector('[data-message-id="'+item.message_id+'"]')?.scrollIntoView({block:'center',behavior:'smooth'}),350);}
        }
        if(!item.read_at)markNotificationRead(item.id);
      });
      list.appendChild(row);
    }
    await refreshNotificationCount();
    await loadNotificationPreferences();
  }

  async function markNotificationRead(id) {
    const {error}=await sb.from('notifications').update({read_at:new Date().toISOString()}).eq('id',id).is('read_at',null);
    if(error)return say(error.message);
    await loadNotificationCenter();
  }

  async function markAllNotificationsRead() {
    if(!user)return;
    const {error}=await sb.from('notifications').update({read_at:new Date().toISOString()}).is('read_at',null);
    if(error)return say(error.message);
    say('All notifications marked as read.');
    await loadNotificationCenter();
  }

  async function saveNotificationPreferences() {
    if(!user)return say('Sign in to change notification preferences.');
    const preferences={user_id:user.id,updated_at:new Date().toISOString()};
    document.querySelectorAll('[data-pref]').forEach(input=>preferences[input.dataset.pref]=input.checked);
    const {error}=await sb.from('notification_preferences').upsert(preferences,{onConflict:'user_id'});
    if(error)return say(error.message);
    say('Notification preferences saved.');
  }

  function startNotificationRealtime() {
    if(notificationChannel)sb.removeChannel(notificationChannel);
    notificationChannel=null;
    if(!user)return;
    notificationChannel=sb.channel('omni-notifications:'+user.id)
      .on('postgres_changes',{event:'*',schema:'public',table:'notifications',filter:'user_id=eq.'+user.id},async payload=>{
        await refreshNotificationCount();
        if($('#notifications')?.classList.contains('active'))loadNotificationCenter();
        else if(payload.eventType==='INSERT')say(payload.new?.title||'New notification');
      }).subscribe();
    refreshNotificationCount();
  }

  document.addEventListener('click',event=>{
    const button=event.target.closest('[data-action="notifications"]');
    if(!button)return;
    event.preventDefault();event.stopImmediatePropagation();
    openNotificationsView();
  },true);
  $('#omniMarkAllRead')?.addEventListener('click',markAllNotificationsRead);
  $('#omniNotificationSettings')?.addEventListener('click',()=>{
    const panel=$('#omniNotificationPreferences');
    if(panel)panel.hidden=!panel.hidden;
  });
  $('#omniSaveNotificationPreferences')?.addEventListener('click',saveNotificationPreferences);


  // Build 009 — authenticated social graph
  const socialToast = message => say(message);
  async function loadSocialOverview() {
    const results=await Promise.all([
      sb.from('user_follows').select('id',{count:'exact',head:true}).eq('following_id',user.id).eq('status','accepted'),
      sb.from('user_follows').select('id',{count:'exact',head:true}).eq('follower_id',user.id).eq('status','accepted'),
      sb.from('user_follows').select('id',{count:'exact',head:true}).eq('following_id',user.id).eq('status','pending'),
      sb.from('profiles').select('is_private').eq('id',user.id).maybeSingle()
    ]);
    if(results[0].error||results[1].error||results[2].error)return;
    $('#omniFollowersCount').textContent=results[0].count||0;
    $('#omniFollowingCount').textContent=results[1].count||0;
    $('#omniRequestsCount').textContent=results[2].count||0;
    $('#omniPrivateProfile').checked=!!results[3].data?.is_private;
  }
  function personRow(profile, actionLabel, action) {
    const row=document.createElement('div');row.className='omni-person-row';
    const avatar=document.createElement('div');avatar.className='avatar';avatar.textContent=(profile.display_name||profile.username||'?').split(/\\s+/).map(x=>x[0]).join('').slice(0,2).toUpperCase();
    const meta=document.createElement('div');meta.className='meta';
    const name=document.createElement('b');name.textContent=profile.display_name||'OmniHub member';
    const handle=document.createElement('small');handle.textContent='@'+(profile.username||'member')+(profile.is_private?' · Private':'');
    meta.append(name,handle);row.append(avatar,meta);
    if(actionLabel){const button=document.createElement('button');button.type='button';button.textContent=actionLabel;button.onclick=action;row.append(button);}
    return row;
  }
  async function searchSocialPeople() {
    const target=$('#omniPeopleResults');const q=$('#omniPeopleSearch').value.trim().replace(/^@/,'');
    if(!user)return socialToast('Sign in to find people.');
    if(q.length<2)return socialToast('Enter at least two characters.');
    target.replaceChildren(document.createTextNode('Searching…'));
    const {data,error}=await sb.from('profiles').select('id,username,display_name,avatar_url,is_private')
      .neq('id',user.id).or('username.ilike.%'+q+'%,display_name.ilike.%'+q+'%').limit(20);
    if(error){target.textContent=error.message;return;}
    target.replaceChildren();
    if(!data?.length){target.textContent='No matching profiles found.';return;}
    for(const p of data){
      const [mine,theirs]=await Promise.all([
        sb.from('user_follows').select('id,status').eq('follower_id',user.id).eq('following_id',p.id).maybeSingle(),
        sb.from('user_follows').select('id,status').eq('follower_id',p.id).eq('following_id',user.id).maybeSingle()
      ]);
      let label='Follow';
      if(mine.data?.status==='accepted')label='Following';
      else if(mine.data?.status==='pending')label='Requested';
      else if(theirs.data?.status==='pending')label='Follow back';
      const row=personRow(p,label,async()=>{
        if(mine.data?.status==='accepted'||mine.data?.status==='pending'){
          const {error}=await sb.from('user_follows').delete().eq('id',mine.data.id);
          if(error)return socialToast(error.message);
        }else{
          const {error}=await sb.from('user_follows').insert({follower_id:user.id,following_id:p.id});
          if(error)return socialToast(error.code==='23505'?'A follow request already exists.':error.message);
        }
        await loadSocialOverview();await searchSocialPeople();
      });
      target.append(row);
    }
  }
  async function loadSocialList(kind) {
    const target=$('#omniSocialList');const requests=$('#omniFollowRequests');
    requests.hidden=true;target.hidden=false;target.replaceChildren(document.createTextNode('Loading…'));
    const column=kind==='followers'?'following_id':'follower_id';
    const {data,error}=await sb.from('user_follows').select('follower_id,following_id')
      .eq(column,user.id).eq('status','accepted').order('created_at',{ascending:false});
    if(error){target.textContent=error.message;return;}
    const ids=(data||[]).map(x=>kind==='followers'?x.follower_id:x.following_id);
    if(!ids.length){target.textContent=kind==='followers'?'No followers yet.':'Not following anyone yet.';return;}
    const people=await sb.from('profiles').select('id,username,display_name,is_private').in('id',ids);
    target.replaceChildren();
    (people.data||[]).forEach(p=>target.append(personRow(p,null,null)));
  }
  async function loadFollowRequests() {
    const target=$('#omniFollowRequests');$('#omniSocialList').hidden=true;target.hidden=false;target.replaceChildren(document.createTextNode('Loading requests…'));
    const {data,error}=await sb.from('user_follows').select('id,follower_id,created_at').eq('following_id',user.id).eq('status','pending').order('created_at',{ascending:false});
    if(error){target.textContent=error.message;return;}
    if(!data?.length){target.textContent='No pending follow requests.';return;}
    const people=await sb.from('profiles').select('id,username,display_name,is_private').in('id',data.map(x=>x.follower_id));
    target.replaceChildren();
    for(const edge of data){
      const p=(people.data||[]).find(x=>x.id===edge.follower_id);if(!p)continue;
      const row=personRow(p,'Approve',async()=>{
        const {error}=await sb.from('user_follows').update({status:'accepted'}).eq('id',edge.id);
        if(error)return socialToast(error.message);
        await loadSocialOverview();await loadFollowRequests();
      });
      const reject=document.createElement('button');reject.type='button';reject.textContent='Decline';
      reject.onclick=async()=>{const {error}=await sb.from('user_follows').update({status:'rejected'}).eq('id',edge.id);if(error)return socialToast(error.message);await loadSocialOverview();await loadFollowRequests();};
      row.append(reject);target.append(row);
    }
  }

  document.addEventListener('click',event=>{
    const demoFollow=event.target.closest('.friend .follow');
    if(!demoFollow)return;
    event.preventDefault();event.stopImmediatePropagation();
    if(!user)return say('Sign in to follow members.');
    const friendName=demoFollow.closest('.friend')?.querySelector('b')?.textContent||'';
    document.querySelectorAll('.view').forEach(x=>x.classList.toggle('active',x.id==='profile'));
    document.querySelectorAll('[data-view]').forEach(x=>x.classList.toggle('active',x.dataset.view==='profile'));
    const title=$('#pageTitle');if(title)title.textContent='Profile';
    $('#omniPeopleSearch').value=friendName;
    searchSocialPeople();
  },true);
  $('#omniSearchPeople')?.addEventListener('click',searchSocialPeople);
  $('#omniPeopleSearch')?.addEventListener('keydown',e=>{if(e.key==='Enter')searchSocialPeople();});
  $('#omniFollowersButton')?.addEventListener('click',()=>loadSocialList('followers'));
  $('#omniFollowingButton')?.addEventListener('click',()=>loadSocialList('following'));
  $('#omniRequestsButton')?.addEventListener('click',loadFollowRequests);
  $('#omniPrivateProfile')?.addEventListener('change',async e=>{
    if(!user){e.target.checked=false;return socialToast('Sign in to change privacy.');}
    const {error}=await sb.from('profiles').update({is_private:e.target.checked}).eq('id',user.id);
    if(error){e.target.checked=!e.target.checked;return socialToast(error.message);}
    socialToast(e.target.checked?'Private profile enabled.':'Your profile is public.');
  });
  async function startSocialConnections() {
    if(!user){$('#omniPeopleResults').textContent='Sign in to discover and follow people.';return;}
    await loadSocialOverview();
  }

  async function createCommunityButtons() {
    const groupButton = document.createElement('button');
    groupButton.type = 'button'; groupButton.textContent = '＋ Group';
    groupButton.onclick = () => createCommunity('group');
    const channelButton = document.createElement('button');
    channelButton.type = 'button'; channelButton.textContent = '＋ Channel';
    channelButton.onclick = () => createCommunity('channel');
    const newChat = $('#omniNewChat');
    newChat?.parentElement?.append(groupButton, channelButton);
  }

  async function startDirectChat() {
    if (!user) return say('Sign in before starting a chat.');
    const username = prompt('Enter the exact OmniHub username (without @):');
    if (!username) return;
    const { data: target, error } = await sb.from('profiles')
      .select('id,username,display_name').eq('username', username.replace(/^@/, '').trim()).maybeSingle();
    if (error || !target) return say(error?.message || 'No account found with that username.');
    if (target.id === user.id) return say('You cannot start a chat with yourself.');
    const existing = conversations.find(c => c.kind === 'direct' && c.otherUserId === target.id);
    if (existing) return showConversation(existing);
    const { data: convo, error: createError } = await sb.from('conversations')
      .insert({ kind:'direct', created_by:user.id }).select().single();
    if (createError) return say(createError.message);
    const first = await sb.from('conversation_members').insert({ conversation_id:convo.id, user_id:user.id, role:'owner' });
    if (first.error) return say(first.error.message);
    const second = await sb.from('conversation_members').insert({ conversation_id:convo.id, user_id:target.id, role:'member' });
    if (second.error) return say(second.error.message);
    say('Chat created with ' + target.display_name);
    await loadConversations();
  }


  $('#messageInput').addEventListener('input',handleTypingInput);
  document.addEventListener('visibilitychange',()=>{
    if(document.visibilityState==='visible' && activeConversation && messageCache.size) recordReceipts([...messageCache.values()],true);
  });

  const attachButton = form.querySelector('[data-action="attach"]');
  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.multiple = true; fileInput.hidden = true;
  fileInput.accept = 'image/jpeg,image/png,image/webp,image/gif,video/mp4,audio/mpeg,audio/ogg,audio/webm,application/pdf,text/plain,text/csv,application/rtf,application/msword,application/vnd.openxmlformats-officedocument.wordprocessingml.document,application/vnd.ms-excel,application/vnd.openxmlformats-officedocument.spreadsheetml.sheet,application/vnd.ms-powerpoint,application/vnd.openxmlformats-officedocument.presentationml.presentation';
  form.appendChild(fileInput);
  const attachmentQueue = document.createElement('div');
  attachmentQueue.id = 'omniAttachmentQueue';
  attachmentQueue.className = 'omni-attachment-queue';
  attachmentQueue.hidden = true;
  form.insertAdjacentElement('beforebegin', attachmentQueue);

  const extensionMime = {
    jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',
    mp4:'video/mp4',mp3:'audio/mpeg',ogg:'audio/ogg',webm:'audio/webm',
    pdf:'application/pdf',txt:'text/plain',csv:'text/csv',rtf:'application/rtf',
    doc:'application/msword',docx:'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
    xls:'application/vnd.ms-excel',xlsx:'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    ppt:'application/vnd.ms-powerpoint',pptx:'application/vnd.openxmlformats-officedocument.presentationml.presentation'
  };
  function normalizedMime(file) {
    if (file.type && file.type !== 'application/octet-stream') return file.type.toLowerCase();
    const ext = (file.name.split('.').pop() || '').toLowerCase();
    return extensionMime[ext] || '';
  }
  function fileKind(file) {
    const mime = normalizedMime(file);
    if (mime.startsWith('image/')) return 'image';
    if (mime.startsWith('video/')) return 'video';
    if (mime.startsWith('audio/')) return 'audio';
    return 'file';
  }
  function safeFileName(name) {
    return name.normalize('NFKC').replace(/[^a-zA-Z0-9._-]+/g, '_').replace(/^\.+/, '').slice(-120) || 'attachment';
  }
  function showAttachmentQueue() {
    attachmentQueue.replaceChildren();
    if (!selectedFiles.length) { attachmentQueue.hidden = true; return; }
    attachmentQueue.hidden = false;
    const label = document.createElement('span');
    label.textContent = selectedFiles.length + ' file(s) selected';
    const list = document.createElement('span');
    list.textContent = selectedFiles.map(f => f.name + ' (' + formatFileSize(f.size) + ')').join(' · ');
    const clear = document.createElement('button');
    clear.type = 'button'; clear.textContent = 'Remove all';
    clear.onclick = () => { selectedFiles = []; fileInput.value = ''; showAttachmentQueue(); };
    attachmentQueue.append(label, list, clear);
  }
  if (attachButton) {
    attachButton.addEventListener('click', e => {
      e.preventDefault(); e.stopImmediatePropagation();
      if (!user) return say('Sign in to attach files.');
      if (!activeConversation) return say('Open a conversation first.');
      if (activeConversation.kind === 'channel' && !['owner','admin'].includes(activeConversation.role)) return say('Only channel admins can publish.');
      fileInput.click();
    }, true);
  }
  fileInput.addEventListener('change', () => {
    const files = Array.from(fileInput.files || []);
    if (files.length > MAX_ATTACHMENTS) { say('You can attach up to ' + MAX_ATTACHMENTS + ' files at once.'); fileInput.value = ''; return; }
    const invalid = files.find(file => !normalizedMime(file) || file.size > MAX_FILE_BYTES);
    if (invalid) {
      say(!normalizedMime(invalid) ? 'Unsupported file type: ' + invalid.name : invalid.name + ' exceeds the 50 MB limit.');
      fileInput.value = ''; return;
    }
    selectedFiles = files;
    showAttachmentQueue();
  });

  // Capture before legacy demo handlers so they cannot write fake local messages.
  form.addEventListener('submit', async e => {
    e.preventDefault(); e.stopImmediatePropagation();
    const input = $('#messageInput');
    const body = input.value.trim();
    const files = selectedFiles.slice();
    if (!body && !files.length) return;
    if (!user) return say('Sign in to send real messages.');
    if (!activeConversation) return say('Open or create a conversation first.');
    if (activeConversation.kind === 'channel' && !['owner','admin'].includes(activeConversation.role)) return say('Only channel admins can publish.');
    if (files.length > MAX_ATTACHMENTS || files.some(file => !normalizedMime(file) || file.size > MAX_FILE_BYTES)) return say('One or more attachments are invalid or exceed 50 MB.');
    const send = form.querySelector('.send');
    send.disabled = true;
    try {
      const { data: message, error } = await sb.from('messages').insert({
        conversation_id: activeConversation.id,
        sender_id: user.id,
        body,
        message_type: files.length ? fileKind(files[0]) : 'text',
        reply_to: replyTarget?.id || null
      }).select('id').single();
      if (error) throw error;
      const uploadedPaths = [];
      try {
        for (let i = 0; i < files.length; i++) {
          const file = files[i];
          const mime = normalizedMime(file);
          const path = activeConversation.id + '/' + user.id + '/' + message.id + '/' +
            (window.crypto?.randomUUID ? window.crypto.randomUUID() : Date.now() + '-' + i) + '-' + safeFileName(file.name);
          say('Uploading ' + (i + 1) + ' of ' + files.length + ': ' + file.name);
          const upload = await sb.storage.from(MEDIA_BUCKET).upload(path, file, {
            cacheControl: '3600', upsert: false, contentType: mime
          });
          if (upload.error) throw upload.error;
          uploadedPaths.push(path);
          const metadata = await sb.from('message_attachments').insert({
            message_id: message.id, bucket_id: MEDIA_BUCKET, object_path: path,
            file_name: file.name, mime_type: mime, byte_size: file.size
          });
          if (metadata.error) throw metadata.error;
        }
      } catch (uploadError) {
        if (uploadedPaths.length) await sb.storage.from(MEDIA_BUCKET).remove(uploadedPaths);
        await sb.from('messages').delete().eq('id', message.id);
        throw uploadError;
      }
      input.value = '';
      selectedFiles = []; fileInput.value = ''; showAttachmentQueue();
      setReplyTarget(null);
      say(files.length ? 'Message sent with ' + files.length + ' attachment(s).' : 'Message sent.');
      sendTypingState(false);
    } catch (error) {
      say(error.message || 'Could not send this message.');
    } finally {
      send.disabled = !(activeConversation && (activeConversation.kind !== 'channel' || ['owner','admin'].includes(activeConversation.role)));
    }
  }, true);

  // Prevent the legacy seeded rows from switching to fake demo conversations.
  list.addEventListener('click', e => {
    if (e.target.closest('[data-chat]')) { e.preventDefault(); e.stopImmediatePropagation(); }
  }, true);

  const head = $('.chat-list .section-head');
  if (head) {
    const tools = document.createElement('div');
    tools.className = 'chat-tools';
    tools.innerHTML = '<button type="button" id="omniNewChat">＋ New chat</button>';
    head.appendChild(tools);
    $('#omniNewChat').onclick = startDirectChat;
    createCommunityButtons();
  }

  async function syncSession(session) {
    user = session?.user || null;
    renderAuth();
    stopRealtime();
    if(notificationChannel)sb.removeChannel(notificationChannel);
    notificationChannel=null;
    await loadConversations();
    if(user)startNotificationRealtime();
    else updateNotificationBadges(0);
    if(user)startSocialConnections();
  }

  sb.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => syncSession(session), 0);
  });
  sb.auth.getSession().then(({ data }) => syncSession(data.session));
  renderAuth();
})();