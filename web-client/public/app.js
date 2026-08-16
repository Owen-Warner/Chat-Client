/**
 * UI layer — rendering, event wiring, and screen orchestration.
 * Imports all data operations from api.js; never touches fetch directly.
 */

import { POLL_INTERVAL_MS, TOAST_DURATION_MS, POWER_LEVEL_MODERATOR, SUMMARY_MESSAGE_LIMIT } from './config.js';
import { state } from './state.js';
import {
  login, register, apiLogout,
  fetchRooms, createRoom, joinRoom,
  getMessages, postMessage,
  getPowerLevels, getJoinRules, setPermissions, setUserPowerLevel,
  setActiveThread, matrixFetch,
} from './api.js';

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

/** @param {string} str */
function escHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer = null;

/**
 * @param {string} msg
 * @param {'info'|'success'|'error'} [type]
 */
function toast(msg, type = 'info') {
  const el = document.getElementById('toast');
  el.textContent = msg;
  el.className = `show ${type}`;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, TOAST_DURATION_MS);
}

// ---------------------------------------------------------------------------
// Screen switching
// ---------------------------------------------------------------------------

function showLogin() {
  authMode = 'login';
  document.getElementById('tab-login').classList.add('active');
  document.getElementById('tab-register').classList.remove('active');
  document.getElementById('login-btn').textContent = 'Sign in';
  document.getElementById('login-screen').style.display = 'flex';
  document.getElementById('app').classList.remove('visible');
  document.getElementById('login-user').value = '';
  document.getElementById('login-pass').value = '';
  document.getElementById('main-area').innerHTML = `
    <div class="no-room">
      <div>Select a room from the sidebar</div>
      <div class="hint">or create / join one</div>
    </div>`;
}

function showApp() {
  document.getElementById('login-screen').style.display = 'none';
  document.getElementById('app').classList.add('visible');
}

// ---------------------------------------------------------------------------
// Polling
// ---------------------------------------------------------------------------

function startPolling(roomId) {
  stopPolling();
  state.pollTimer = setInterval(async () => {
    if (state.activeRoomId === roomId) await loadMessages(roomId);
  }, POLL_INTERVAL_MS);
}

function stopPolling() {
  if (state.pollTimer) { clearInterval(state.pollTimer); state.pollTimer = null; }
}

// ---------------------------------------------------------------------------
// Room list
// ---------------------------------------------------------------------------

function renderRoomList() {
  const list = document.getElementById('room-list');
  list.innerHTML = '';
  if (state.rooms.length === 0) {
    list.innerHTML = '<div style="padding:16px;color:var(--text-dim);font-size:12px;">No rooms yet</div>';
    return;
  }
  for (const room of state.rooms) {
    const isActive = room.roomId === state.activeRoomId;
    const el = document.createElement('div');
    el.className = 'room-item' + (isActive ? ' active' : '');
    el.innerHTML = `
      ${isActive ? '<div class="active-dot"></div>' : '<div style="width:7px"></div>'}
      <div style="overflow:hidden;">
        <div class="room-name">${escHtml(room.name)}</div>
        <div class="room-id">${escHtml(room.roomId)}</div>
      </div>`;
    el.addEventListener('click', () => openRoom(room));
    list.appendChild(el);
  }
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/** @param {any[]} msgs */
function renderMessages(msgs) {
  const area = document.getElementById('messages-area');
  if (!area) return;
  if (msgs.length === 0) {
    area.innerHTML = '<div class="empty-state">No messages yet — be the first!</div>';
    return;
  }
  area.innerHTML = '';
  for (const msg of msgs) {
    const body = msg.content?.body ?? '';
    const ts = new Date(msg.origin_server_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const isOwn = msg.sender === state.currentUserId;
    const isEdited = !!msg.content?.['m.new_content'];
    const group = document.createElement('div');
    group.className = 'msg-group';
    group.innerHTML = `
      <div class="msg-meta">
        <span class="sender">${escHtml(msg.sender)}</span>
        <span class="time">${ts}</span>
      </div>
      <div class="msg-bubble${isOwn ? ' own' : ''}${isEdited ? ' edited' : ''}">${escHtml(body)}</div>`;
    area.appendChild(group);
  }
  area.scrollTop = area.scrollHeight;
}

/** @param {string} roomId */
async function loadMessages(roomId) {
  const area = document.getElementById('messages-area');
  if (!area) return;
  try {
    renderMessages(await getMessages(roomId));
  } catch (err) {
    area.innerHTML = `<div class="empty-state" style="color:var(--danger);">${escHtml(err.message)}</div>`;
  }
}

// ---------------------------------------------------------------------------
// Room shell
// ---------------------------------------------------------------------------

/** @param {{roomId: string, name: string}} room */
function renderRoomShell(room) {
  document.getElementById('main-area').innerHTML = `
    <div class="room-header">
      <h2 id="room-title">${escHtml(room.name)}</h2>
      <span class="badge" id="join-badge">…</span>
      <button class="btn btn-ghost" id="refresh-btn">↻ Refresh</button>
      <button class="btn btn-ghost" id="perms-btn">Permissions</button>
      <button class="btn btn-ghost" id="summary-btn">Summary</button>
    </div>
    <div class="messages-area scrollbar-thin" id="messages-area">
      <div class="empty-state">Loading messages…</div>
    </div>
    <div class="compose-bar">
      <textarea id="compose-input" placeholder="Type a message…" rows="1"></textarea>
      <div class="compose-actions">
        <button class="btn btn-primary" id="send-btn">Send</button>
      </div>
    </div>`;

  document.getElementById('send-btn').addEventListener('click', handleSend);
  document.getElementById('compose-input').addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); handleSend(); }
  });
  document.getElementById('refresh-btn').addEventListener('click', async () => {
    const btn = document.getElementById('refresh-btn');
    btn.disabled = true;
    await loadMessages(state.activeRoomId);
    btn.disabled = false;
  });
  document.getElementById('perms-btn').addEventListener('click', openPermsModal);
  document.getElementById('summary-btn').addEventListener('click', openSummaryModal);

  // Load join-rule badge asynchronously — not on the critical path.
  getJoinRules(room.roomId)
    .then(jr => {
      const badge = document.getElementById('join-badge');
      if (!badge) return;
      const isPublic = jr.join_rule === 'public';
      badge.textContent = isPublic ? 'public' : 'invite-only';
      badge.className = `badge ${isPublic ? 'public' : 'invite'}`;
    })
    .catch(() => {});
}

/** @param {{roomId: string, name: string}} room */
async function openRoom(room) {
  state.activeRoomId = room.roomId;
  renderRoomList();
  renderRoomShell(room);
  try { await joinRoom(room.roomId); } catch {}
  setActiveThread(room.roomId).catch(() => {});
  await loadMessages(room.roomId);
  startPolling(room.roomId);
}

// ---------------------------------------------------------------------------
// Compose / send
// ---------------------------------------------------------------------------

async function handleSend() {
  if (!state.activeRoomId) return;
  const input = document.getElementById('compose-input');
  const content = input.value.trim();
  if (!content) return;
  input.value = '';
  input.style.height = '40px';
  const btn = document.getElementById('send-btn');
  btn.disabled = true;
  try {
    await postMessage(state.activeRoomId, content);
    await loadMessages(state.activeRoomId);
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    input.focus();
  }
}

// ---------------------------------------------------------------------------
// Permissions modal
// ---------------------------------------------------------------------------

const permState = { canRead: true, canPost: true };

/**
 * @param {string} id  — element ID of a toggle button
 * @param {boolean} on
 */
function setToggle(id, on) {
  const btn = document.getElementById(id);
  btn.className = `toggle ${on ? 'on' : 'off'}`;
  btn.textContent = on ? '✓' : '';
}

function syncPermToggles() {
  setToggle('perm-read', permState.canRead);
  setToggle('perm-post', permState.canPost);
}

async function openPermsModal() {
  if (!state.activeRoomId) return;
  document.getElementById('perms-room-id').textContent = state.activeRoomId;
  document.getElementById('modal-perms').classList.remove('hidden');
  try {
    const [pl, jr] = await Promise.all([getPowerLevels(state.activeRoomId), getJoinRules(state.activeRoomId)]);
    state.currentPowerLevels = pl;
    permState.canRead = jr.join_rule === 'public';
    permState.canPost = (pl.users_default ?? 0) >= POWER_LEVEL_MODERATOR;
  } catch (err) {
    toast('Could not load permissions: ' + err.message, 'error');
  }
  syncPermToggles();
}

document.getElementById('perm-read').addEventListener('click', () => {
  permState.canRead = !permState.canRead;
  syncPermToggles();
});
document.getElementById('perm-post').addEventListener('click', () => {
  permState.canPost = !permState.canPost;
  syncPermToggles();
});

document.getElementById('perms-save').addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  try {
    await setPermissions(state.activeRoomId, permState.canRead, permState.canPost);
    toast('Permissions updated.', 'success');
    document.getElementById('modal-perms').classList.add('hidden');
    const badge = document.getElementById('join-badge');
    if (badge) {
      badge.textContent = permState.canRead ? 'public' : 'invite-only';
      badge.className = `badge ${permState.canRead ? 'public' : 'invite'}`;
    }
  } catch (err) {
    toast(err.message, 'error');
  }
});
document.getElementById('perms-cancel').addEventListener('click', () => {
  document.getElementById('modal-perms').classList.add('hidden');
});

document.getElementById('perm-user-apply').addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = document.getElementById('perm-user-id').value.trim();
  if (!userId) { toast('Enter a user ID.', 'error'); return; }
  const val = document.getElementById('perm-user-val').value;
  const canPost = val === 'allow' ? true : val === 'deny' ? false : null;
  try {
    await setUserPowerLevel(state.activeRoomId, userId, canPost);
    toast(`Override for ${userId} applied.`, 'success');
    document.getElementById('perm-user-id').value = '';
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('perm-invite-btn').addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = document.getElementById('perm-user-id').value.trim();
  if (!userId) { toast('Enter a user ID to invite.', 'error'); return; }
  try {
    await matrixFetch('POST', `/rooms/${encodeURIComponent(state.activeRoomId)}/invite`, { user_id: userId });
    toast(`Invited ${userId}.`, 'success');
  } catch (err) {
    toast(err.message, 'error');
  }
});

document.getElementById('perm-kick-btn').addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = document.getElementById('perm-user-id').value.trim();
  if (!userId) { toast('Enter a user ID to kick.', 'error'); return; }
  try {
    await matrixFetch('POST', `/rooms/${encodeURIComponent(state.activeRoomId)}/kick`, { user_id: userId });
    toast(`Kicked ${userId} from room.`, 'success');
    document.getElementById('perm-user-id').value = '';
  } catch (err) {
    toast(err.message, 'error');
  }
});

// ---------------------------------------------------------------------------
// Summary modal
// ---------------------------------------------------------------------------

async function doGenerateSummary() {
  if (!state.activeRoomId) return;
  const pre = document.getElementById('summary-text');
  pre.textContent = 'Generating…';
  try {
    const msgs = await getMessages(state.activeRoomId, SUMMARY_MESSAGE_LIMIT);
    const payload = msgs.map(m => ({ sender: m.sender, body: m.content?.body ?? '', ts: m.origin_server_ts }));
    const res = await fetch('/api/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: payload }),
    });
    const json = await res.json();
    if (!res.ok) throw new Error(json.error ?? 'Summary failed');
    pre.textContent = json.summary;
  } catch (err) {
    pre.textContent = 'Error: ' + err.message;
  }
}

async function openSummaryModal() {
  if (!state.activeRoomId) return;
  document.getElementById('modal-summary').classList.remove('hidden');
  await doGenerateSummary();
}

document.getElementById('summary-close').addEventListener('click', () => {
  document.getElementById('modal-summary').classList.add('hidden');
});
document.getElementById('summary-regen').addEventListener('click', doGenerateSummary);

// ---------------------------------------------------------------------------
// Create Room modal
// ---------------------------------------------------------------------------

document.getElementById('create-room-btn').addEventListener('click', () => {
  document.getElementById('modal-create').classList.remove('hidden');
  document.getElementById('create-name').value = '';
  document.getElementById('create-name').focus();
});
document.getElementById('create-cancel').addEventListener('click', () => {
  document.getElementById('modal-create').classList.add('hidden');
});
document.getElementById('create-confirm').addEventListener('click', async () => {
  const name = document.getElementById('create-name').value.trim();
  if (!name) { toast('Room name required.', 'error'); return; }
  const vis = document.getElementById('create-vis').value;
  const btn = document.getElementById('create-confirm');
  btn.disabled = true;
  try {
    const roomId = await createRoom(name, vis);
    toast(`Room created: ${roomId}`, 'success');
    document.getElementById('modal-create').classList.add('hidden');
    await fetchRooms();
    renderRoomList();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Join Room modal
// ---------------------------------------------------------------------------

document.getElementById('join-room-btn').addEventListener('click', () => {
  document.getElementById('modal-join').classList.remove('hidden');
  document.getElementById('join-id').value = '';
  document.getElementById('join-id').focus();
});
document.getElementById('join-cancel').addEventListener('click', () => {
  document.getElementById('modal-join').classList.add('hidden');
});
document.getElementById('join-confirm').addEventListener('click', async () => {
  const id = document.getElementById('join-id').value.trim();
  if (!id) { toast('Enter a room ID.', 'error'); return; }
  const btn = document.getElementById('join-confirm');
  btn.disabled = true;
  try {
    await joinRoom(id);
    toast(`Joined ${id}`, 'success');
    document.getElementById('modal-join').classList.add('hidden');
    await fetchRooms();
    renderRoomList();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Auth wiring
// ---------------------------------------------------------------------------

let authMode = 'login';

document.getElementById('tab-login').addEventListener('click', () => {
  authMode = 'login';
  document.getElementById('tab-login').classList.add('active');
  document.getElementById('tab-register').classList.remove('active');
  document.getElementById('login-btn').textContent = 'Sign in';
});
document.getElementById('tab-register').addEventListener('click', () => {
  authMode = 'register';
  document.getElementById('tab-register').classList.add('active');
  document.getElementById('tab-login').classList.remove('active');
  document.getElementById('login-btn').textContent = 'Register';
});

document.getElementById('login-btn').addEventListener('click', async () => {
  const user = document.getElementById('login-user').value.trim();
  const pass = document.getElementById('login-pass').value;
  if (!user || !pass) { toast('Username and password required.', 'error'); return; }
  const btn = document.getElementById('login-btn');
  btn.disabled = true;
  btn.textContent = authMode === 'login' ? 'Signing in…' : 'Registering…';
  try {
    if (authMode === 'register') {
      await register(user, pass);
    } else {
      await login(user, pass);
    }
    showApp();
    document.getElementById('header-user').textContent = state.currentUserId;
    await fetchRooms();
    renderRoomList();
  } catch (err) {
    toast(err.message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'login' ? 'Sign in' : 'Register';
  }
});

document.getElementById('login-pass').addEventListener('keydown', e => {
  if (e.key === 'Enter') document.getElementById('login-btn').click();
});

document.getElementById('logout-btn').addEventListener('click', async () => {
  stopPolling();
  await apiLogout();
  showLogin();
});

// ---------------------------------------------------------------------------
// Modal backdrop click to close
// ---------------------------------------------------------------------------

document.querySelectorAll('.modal-backdrop').forEach(backdrop => {
  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) backdrop.classList.add('hidden');
  });
});
