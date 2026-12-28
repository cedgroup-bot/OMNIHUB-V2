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
    if (realtime) sb.removeChannel(realtime);
    realtime = null;
    knownMessages = new Set();
  }

  function renderMessage(message, senderName) {
    if (knownMessages.has(message.id)) return;
    knownMessages.add(message.id);
    const el = document.createElement('div');
    el.className = 'bubble' + (message.sender_id === user?.id ? ' mine' : '');
    el.dataset.messageId = message.id;
    if (message.deleted_at) {
      el.textContent = 'This message was deleted';
    } else {
      el.textContent = message.body;
    }
    const meta = document.createElement('span');
    meta.className = 'live-bubble-meta';
    meta.textContent = (senderName || (message.sender_id === user?.id ? 'You' : 'Member')) + ' · ' + new Date(message.created_at).toLocaleTimeString([], {hour:'2-digit',minute:'2-digit'});
    el.appendChild(meta);
    messageBox.appendChild(el);
    messageBox.scrollTop = messageBox.scrollHeight;
  }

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
    tools.innerHTML = '<button type="button" class="icon-btn" id="omniMembersBtn" title="View members">Members</button>' +
      (conversation.kind !== 'direct' && ['owner','admin'].includes(conversation.role) ? '<button type="button" class="icon-btn" id="omniAddMembersBtn" title="Add members">＋ Add</button>' : '');
    $('#omniMembersBtn').onclick = () => viewMembers(conversation);
    if ($('#omniAddMembersBtn')) $('#omniAddMembersBtn').onclick = () => addMembers(conversation);
    setChatPlaceholder('Loading messages…');
    const { data, error } = await sb.from('messages')
      .select('id,conversation_id,sender_id,body,message_type,created_at,deleted_at')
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
    (data || []).forEach(m => renderMessage(m, profiles[m.sender_id]));
    if (!data?.length) setChatPlaceholder('This conversation is ready. Send the first message.');
    realtime = sb.channel('omni-chat-' + conversation.id)
      .on('postgres_changes', { event: '*', schema: 'public', table: 'messages', filter: 'conversation_id=eq.' + conversation.id }, async payload => {
        if (payload.eventType === 'INSERT') {
          const m = payload.new;
          if (!messageBox.querySelector('.bubble') && messageBox.querySelector('.chat-empty')) messageBox.innerHTML = '';
          let name = m.sender_id === user.id ? 'You' : 'Member';
          if (m.sender_id !== user.id) {
            const p = await sb.from('profiles').select('display_name').eq('id', m.sender_id).maybeSingle();
            name = p.data?.display_name || name;
          }
          renderMessage(m, name);
        } else if (payload.eventType === 'UPDATE') {
          const m = payload.new;
          const old = messageBox.querySelector('[data-message-id="' + m.id + '"]');
          if (old) old.firstChild.textContent = m.deleted_at ? 'This message was deleted' : m.body;
        }
      }).subscribe();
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

  // Capture before legacy demo handlers so they cannot write fake local messages.
  form.addEventListener('submit', async e => {
    e.preventDefault(); e.stopImmediatePropagation();
    const input = $('#messageInput');
    const body = input.value.trim();
    if (!body) return;
    if (!user) return say('Sign in to send real messages.');
    if (!activeConversation) return say('Open or create a conversation first.');
    if (activeConversation.kind === 'channel' && !['owner','admin'].includes(activeConversation.role)) return say('Only channel admins can publish.');
    const { error } = await sb.from('messages').insert({
      conversation_id: activeConversation.id,
      sender_id: user.id,
      body,
      message_type: 'text'
    });
    if (error) say(error.message);
    else input.value = '';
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
    await loadConversations();
  }

  sb.auth.onAuthStateChange((_event, session) => {
    setTimeout(() => syncSession(session), 0);
  });
  sb.auth.getSession().then(({ data }) => syncSession(data.session));
  renderAuth();
})();