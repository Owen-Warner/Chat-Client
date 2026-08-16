/**
 * View layer — pure DOM rendering.
 * No API calls, no state imports. Every function takes its data as parameters,
 * making it fully testable without mocking the Matrix API or global state.
 */

import { TOAST_DURATION_MS, POWER_LEVEL_MODERATOR } from './config.js';
import type { Room, MatrixEvent, RoomShellCallbacks, ReactionSummary } from './types.js';

// ---------------------------------------------------------------------------
// Utility
// ---------------------------------------------------------------------------

export function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

export function mxcToHttpUrl(mxcUrl: string): string {
  const match = mxcUrl.match(/^mxc:\/\/([^/]+)\/(.+)$/);
  if (!match) return mxcUrl;
  return `/_matrix/client/v1/media/download/${match[1]}/${match[2]}`;
}

// ---------------------------------------------------------------------------
// Toast
// ---------------------------------------------------------------------------

let toastTimer: ReturnType<typeof setTimeout> | null = null;

export function toast(msg: string, type: 'info' | 'success' | 'error' = 'info'): void {
  const el = document.getElementById('toast')!;
  el.textContent = msg;
  el.className = `show ${type}`;
  if (toastTimer !== null) clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { el.className = ''; }, TOAST_DURATION_MS);
}

// ---------------------------------------------------------------------------
// Display names
// ---------------------------------------------------------------------------

const knownDisplayNames: Record<string, string> = {};
const knownNameColors: Record<string, string> = {};

export function setKnownDisplayName(userId: string, name: string): void {
  knownDisplayNames[userId] = name;
}

export function setKnownNameColor(userId: string, color: string | null): void {
  if (color) knownNameColors[userId] = color;
  else delete knownNameColors[userId];
}

export function clearDisplayNames(): void {
  for (const key of Object.keys(knownDisplayNames)) delete knownDisplayNames[key];
  for (const key of Object.keys(knownNameColors)) delete knownNameColors[key];
}

export function resolveDisplayName(userId: string): string {
  return senderLabel(userId);
}

export function updateTypingIndicator(names: string[]): void {
  const el = document.getElementById('typing-indicator');
  if (!el) return;
  if (names.length === 0) { el.textContent = ''; return; }
  if (names.length === 1) el.textContent = `${names[0]} is typing…`;
  else if (names.length === 2) el.textContent = `${names[0]} and ${names[1]} are typing…`;
  else if (names.length === 3) el.textContent = `${names[0]}, ${names[1]}, and ${names[2]} are typing…`;
  else el.textContent = 'Multiple users are typing…';
}

function senderLabel(userId: string): string {
  if (knownDisplayNames[userId]) return knownDisplayNames[userId];
  const m = userId.match(/^@([^:]+):/);
  return m ? m[1] : userId;
}

function senderColorStyle(userId: string): string {
  const c = knownNameColors[userId];
  return c ? ` style="color:${c}"` : '';
}

// ---------------------------------------------------------------------------
// Screen switching
// ---------------------------------------------------------------------------

export function showLogin(): void {
  document.getElementById('login-screen')!.style.display = 'flex';
  document.getElementById('app')!.classList.remove('visible');
  (document.getElementById('login-user') as HTMLInputElement).value = '';
  (document.getElementById('login-pass') as HTMLInputElement).value = '';
  document.getElementById('main-area')!.innerHTML = `
    <div class="no-room">
      <div>Select a room from the sidebar</div>
      <div class="hint">or create / join one</div>
    </div>`;
}

export function showApp(): void {
  document.getElementById('login-screen')!.style.display = 'none';
  document.getElementById('app')!.classList.add('visible');
}

// ---------------------------------------------------------------------------
// Auth tab state
// ---------------------------------------------------------------------------

export function setAuthTab(mode: 'login' | 'register'): void {
  const isLogin = mode === 'login';
  document.getElementById('tab-login')!.classList.toggle('active', isLogin);
  document.getElementById('tab-register')!.classList.toggle('active', !isLogin);
  (document.getElementById('login-btn') as HTMLButtonElement).textContent =
    isLogin ? 'Sign in' : 'Register';
}

// ---------------------------------------------------------------------------
// Room list
// ---------------------------------------------------------------------------

export function renderRoomList(
  rooms: Room[],
  activeRoomId: string | null,
  onRoomClick: (room: Room) => void,
): void {
  const list = document.getElementById('room-list')!;
  list.innerHTML = '';
  if (rooms.length === 0) {
    list.innerHTML = '<div style="padding:16px;color:var(--text-dim);font-size:12px;">No rooms yet</div>';
    return;
  }
  for (const room of rooms) {
    const isActive = room.roomId === activeRoomId;
    const el = document.createElement('div');
    el.className = 'room-item' + (isActive ? ' active' : '');
    el.innerHTML = `
      ${isActive ? '<div class="active-dot"></div>' : '<div style="width:7px"></div>'}
      <div style="overflow:hidden;">
        <div class="room-name">${escHtml(room.name)}</div>
        <div class="room-id">${escHtml(room.roomId)}</div>
      </div>`;
    el.addEventListener('click', () => onRoomClick(room));
    list.appendChild(el);
  }
}

// ---------------------------------------------------------------------------
// Room shell
// ---------------------------------------------------------------------------

let _settingsDropdownListener: (() => void) | null = null;

export function renderRoomShell(room: Room, callbacks: RoomShellCallbacks, isAdmin: boolean): void {
  if (_settingsDropdownListener) {
    document.removeEventListener('click', _settingsDropdownListener);
    _settingsDropdownListener = null;
  }

  document.getElementById('main-area')!.innerHTML = `
    <div class="room-header">
      <h2 id="room-title">${escHtml(room.name)}</h2>
      <span class="badge" id="join-badge">…</span>
      <button class="btn btn-ghost" id="search-toggle-btn">Search</button>
      <button class="btn btn-ghost" id="members-btn">Members</button>
      <button class="btn btn-ghost" id="summary-btn">Summary</button>
      <button class="btn btn-ghost" id="pinned-btn">Pinned</button>
      <div class="room-settings-wrap">
        <button class="btn btn-ghost" id="room-settings-btn">⚙ Settings</button>
        <div class="room-settings-dropdown hidden" id="room-settings-dropdown">
          <button class="room-settings-item" id="nickname-btn">Nickname</button>
          ${isAdmin ? '<button class="room-settings-item" id="perms-btn">Permissions</button>' : ''}
          ${isAdmin ? '<button class="room-settings-item danger" id="delete-room-btn">Delete Room</button>' : ''}
        </div>
      </div>
    </div>
    <div id="search-bar" class="hidden" style="display:flex;align-items:center;gap:8px;padding:8px 16px;border-bottom:1px solid var(--border);background:var(--surface);flex-shrink:0;">
      <input id="search-input" type="text" placeholder="Search messages…"
        style="flex:1;background:var(--surface2);border:1px solid var(--border);border-radius:6px;
               color:var(--text-bright);padding:7px 12px;font-size:13px;outline:none;
               transition:border-color .15s;" />
      <button class="btn btn-ghost" id="search-clear-btn" style="font-size:12px;padding:6px 10px;">✕ Clear</button>
    </div>
    <div class="messages-area scrollbar-thin" id="messages-area">
      <div class="empty-state">Loading messages…</div>
    </div>
    <div id="typing-indicator" style="min-height:20px;padding:2px 16px;font-size:12px;font-style:italic;color:var(--text-dim);"></div>
    <div id="edit-indicator" class="hidden"></div>
    <div class="compose-bar">
      <textarea id="compose-input" placeholder="Type a message…" rows="1"></textarea>
      <div class="compose-actions">
        <input type="file" id="image-input" accept="image/jpeg,image/png,image/gif" style="display:none" />
        <button class="btn btn-ghost" id="image-btn" title="Upload image">📎</button>
        <button class="btn btn-ghost" id="mic-btn" title="Dictate message">🎤</button>
        <button class="btn btn-primary" id="send-btn">Send</button>
      </div>
    </div>`;

  document.getElementById('send-btn')!.addEventListener('click', callbacks.onSend);
  document.getElementById('compose-input')!.addEventListener('keydown', e => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); callbacks.onSend(); }
  });
  document.getElementById('mic-btn')!.addEventListener('click', callbacks.onMic);
  document.getElementById('search-toggle-btn')!.addEventListener('click', callbacks.onSearchToggle);
  document.getElementById('members-btn')!.addEventListener('click', callbacks.onMembers);
  document.getElementById('summary-btn')!.addEventListener('click', callbacks.onSummary);
  document.getElementById('pinned-btn')!.addEventListener('click', callbacks.onPinned);

  const settingsBtn = document.getElementById('room-settings-btn')!;
  const settingsDropdown = document.getElementById('room-settings-dropdown')!;

  settingsBtn.addEventListener('click', e => {
    e.stopPropagation();
    settingsDropdown.classList.toggle('hidden');
  });
  settingsDropdown.addEventListener('click', e => e.stopPropagation());

  const closeDropdown = () => settingsDropdown.classList.add('hidden');
  document.addEventListener('click', closeDropdown);
  _settingsDropdownListener = closeDropdown;

  document.getElementById('nickname-btn')!.addEventListener('click', () => { closeDropdown(); callbacks.onNickname(); });
  if (isAdmin) {
    document.getElementById('perms-btn')!.addEventListener('click', () => { closeDropdown(); callbacks.onPerms(); });
    document.getElementById('delete-room-btn')!.addEventListener('click', () => { closeDropdown(); callbacks.onDeleteRoom(); });
  }

  const imageInput = document.getElementById('image-input') as HTMLInputElement;
  document.getElementById('image-btn')!.addEventListener('click', () => {
    imageInput.value = '';
    imageInput.click();
  });
  imageInput.addEventListener('change', () => {
    const file = imageInput.files?.[0];
    if (file) callbacks.onImageUpload(file);
  });
}

/** Updates the join-rule badge after asynchronous rule lookup. */
export function updateJoinBadge(joinRule: string): void {
  const badge = document.getElementById('join-badge');
  if (!badge) return;
  const isPublic = joinRule === 'public';
  badge.textContent = isPublic ? 'public' : 'invite-only';
  badge.className = `badge ${isPublic ? 'public' : 'invite'}`;
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

const COMMON_EMOJIS = ['👍','👎','❤️','😂','😮','😢','🎉','🔥','👏','🤔','✅','❌'];

export function renderMessages(
  msgs: MatrixEvent[],
  currentUserId: string | null,
  onLoadOlder: (() => void) | null = null,
  scrollToBottom = true,
  onEdit: ((eventId: string, currentBody: string) => void) | null = null,
  onDelete: ((eventId: string) => void) | null = null,
  reactionsByEventId: Map<string, ReactionSummary[]> = new Map(),
  onReact: ((eventId: string, emoji: string) => void) | null = null,
  pinnedEventIds: Set<string> = new Set(),
  onPin: ((eventId: string) => void) | null = null,
): void {
  const area = document.getElementById('messages-area');
  if (!area) return;
  if (msgs.length === 0) {
    area.innerHTML = '<div class="empty-state">No messages yet — be the first!</div>';
    return;
  }
  area.innerHTML = '';
  if (onLoadOlder) {
    const wrap = document.createElement('div');
    wrap.style.cssText = 'display:flex;justify-content:center;padding:8px 0 12px;';
    const btn = document.createElement('button');
    btn.className = 'btn btn-ghost';
    btn.textContent = 'Load older messages';
    btn.style.cssText = 'font-size:12px;padding:6px 14px;';
    btn.addEventListener('click', async () => {
      btn.disabled = true;
      btn.textContent = 'Loading…';
      await onLoadOlder();
    });
    wrap.appendChild(btn);
    area.appendChild(wrap);
  }
  for (const msg of msgs) {
    const content = msg.content as {
      body?: string; msgtype?: string; url?: string;
      info?: { mimetype?: string; size?: number }; _edited?: boolean;
    };
    const body    = content.body ?? '';
    const ts = new Date(msg.origin_server_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const isOwn      = msg.sender === currentUserId;
    const isEdited   = !!content._edited;
    const isImage    = content.msgtype === 'm.image' && typeof content.url === 'string';
    const isRedacted = !content.body && content.msgtype === 'm.text';

    let bubbleInner: string;
    if (isRedacted) {
      bubbleInner = '<span class="msg-deleted">(message deleted)</span>';
    } else if (isImage) {
      const alt = escHtml(content.body ?? 'image');
      bubbleInner = `<img class="msg-img" data-mxc="${escHtml(content.url as string)}" alt="${alt}" />`;
    } else {
      bubbleInner = escHtml(body);
      if (isEdited) bubbleInner += ' <span class="msg-edited-label">(edited)</span>';
    }

    const isPinned  = pinnedEventIds.has(msg.event_id);
    const canEdit   = isOwn && !isRedacted && !isImage && onEdit !== null;
    const canDelete = isOwn && !isRedacted && onDelete !== null;
    const canPin    = onPin !== null && !isRedacted;
    const emojiPickerHtml = onReact
      ? `<details class="emoji-picker-wrap">
           <summary class="msg-action-btn" title="Add reaction">😊</summary>
           <div class="emoji-picker">${COMMON_EMOJIS.map(e =>
             `<span class="emoji-option" data-emoji="${escHtml(e)}">${e}</span>`
           ).join('')}</div>
         </details>`
      : '';
    const actionsHtml = (canEdit || canDelete || onReact || canPin)
      ? `<div class="msg-actions">
           ${canEdit   ? '<button class="msg-action-btn" data-action="edit"   title="Edit">✎</button>'   : ''}
           ${canDelete ? '<button class="msg-action-btn" data-action="delete" title="Delete">🗑</button>' : ''}
           ${canPin    ? `<button class="msg-action-btn" data-action="pin" title="${isPinned ? 'Unpin' : 'Pin'}">${isPinned ? '📌' : '📍'}</button>` : ''}
           ${emojiPickerHtml}
         </div>`
      : '';

    const msgReactions = reactionsByEventId.get(msg.event_id) ?? [];
    const reactionsHtml = msgReactions.length > 0
      ? `<div class="msg-reactions">${msgReactions.map(r =>
          `<button class="reaction-pill${r.myReactionEventId ? ' reacted' : ''}" data-react-emoji="${escHtml(r.emoji)}">${r.emoji} <span class="reaction-count">${r.count}</span></button>`
        ).join('')}</div>`
      : '';

    const group = document.createElement('div');
    group.className = 'msg-group';
    group.dataset.eventId = msg.event_id;
    group.dataset.sender  = msg.sender;
    group.innerHTML = `
      <div class="msg-meta">
        <span class="sender"${senderColorStyle(msg.sender)}>${escHtml(senderLabel(msg.sender))}</span>
        <span class="time">${ts}</span>
        ${isPinned ? '<span class="msg-pinned-badge">📌</span>' : ''}
      </div>
      <div class="msg-bubble-wrap">
        <div class="msg-bubble${isOwn ? ' own' : ''}${isEdited ? ' edited' : ''}${isPinned ? ' pinned' : ''}">${bubbleInner}</div>
        ${actionsHtml}
      </div>
      ${reactionsHtml}`;

    if ((canEdit || canDelete) && onEdit && onDelete) {
      const capturedId   = msg.event_id;
      const capturedBody = body;
      group.querySelector<HTMLButtonElement>('[data-action="edit"]')
        ?.addEventListener('click', () => onEdit(capturedId, capturedBody));
      group.querySelector<HTMLButtonElement>('[data-action="delete"]')
        ?.addEventListener('click', () => onDelete(capturedId));
    }
    if (canPin && onPin) {
      const capturedId = msg.event_id;
      group.querySelector<HTMLButtonElement>('[data-action="pin"]')
        ?.addEventListener('click', () => onPin(capturedId));
    }

    if (onReact) {
      const capturedId = msg.event_id;
      group.querySelectorAll<HTMLButtonElement>('.reaction-pill').forEach(pill => {
        pill.addEventListener('click', () => onReact(capturedId, pill.dataset.reactEmoji!));
      });
      const pickerWrap = group.querySelector<HTMLDetailsElement>('.emoji-picker-wrap');
      if (pickerWrap) {
        group.querySelectorAll<HTMLSpanElement>('.emoji-option').forEach(opt => {
          opt.addEventListener('click', () => {
            onReact(capturedId, opt.dataset.emoji!);
            pickerWrap.removeAttribute('open');
          });
        });
      }
    }

    area.appendChild(group);
  }
  if (scrollToBottom) area.scrollTop = area.scrollHeight;
}

function highlightBody(body: string, query: string): string {
  const lq = query.toLowerCase();
  let result = '';
  let i = 0;
  const lb = body.toLowerCase();
  while (i < body.length) {
    const idx = lb.indexOf(lq, i);
    if (idx === -1) { result += escHtml(body.slice(i)); break; }
    result += escHtml(body.slice(i, idx));
    result += `<mark style="background:var(--warn);color:#000;border-radius:2px;padding:0 1px;">${escHtml(body.slice(idx, idx + query.length))}</mark>`;
    i = idx + query.length;
  }
  return result;
}

export function renderSearchResults(
  msgs: MatrixEvent[],
  query: string,
  currentUserId: string | null,
): void {
  const area = document.getElementById('messages-area');
  if (!area) return;
  const lq = query.toLowerCase();
  const matches = msgs.filter(m => ((m.content as { body?: string }).body ?? '').toLowerCase().includes(lq));
  if (matches.length === 0) {
    area.innerHTML = `<div class="empty-state">No messages match "<strong>${escHtml(query)}</strong>"</div>`;
    return;
  }
  area.innerHTML = `<div style="padding:6px 16px;font-size:12px;color:var(--text-dim);">${matches.length} result${matches.length === 1 ? '' : 's'}</div>`;
  for (const msg of matches) {
    const body = (msg.content as { body?: string }).body ?? '';
    const ts = new Date(msg.origin_server_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const isOwn = msg.sender === currentUserId;
    const group = document.createElement('div');
    group.className = 'msg-group';
    group.innerHTML = `
      <div class="msg-meta">
        <span class="sender"${senderColorStyle(msg.sender)}>${escHtml(senderLabel(msg.sender))}</span>
        <span class="time">${ts}</span>
      </div>
      <div class="msg-bubble${isOwn ? ' own' : ''}">${highlightBody(body, query)}</div>`;
    area.appendChild(group);
  }
}

export function showMessagesError(msg: string): void {
  const area = document.getElementById('messages-area');
  if (area) area.innerHTML = `<div class="empty-state" style="color:var(--danger);">${escHtml(msg)}</div>`;
}

// ---------------------------------------------------------------------------
// Permissions toggles
// ---------------------------------------------------------------------------

export function setToggle(id: string, on: boolean): void {
  const btn = document.getElementById(id) as HTMLButtonElement;
  btn.className = `toggle ${on ? 'on' : 'off'}`;
  btn.textContent = on ? '✓' : '';
}

export function syncPermToggles(canRead: boolean, canPost: boolean): void {
  setToggle('perm-read', canRead);
  setToggle('perm-post', canPost);
}

/** Reads current toggle values back from the DOM. */
export function readPermToggles(): { canRead: boolean; canPost: boolean } {
  return {
    canRead: document.getElementById('perm-read')!.classList.contains('on'),
    canPost: document.getElementById('perm-post')!.classList.contains('on'),
  };
}

/** Reads the per-user power level state from the DOM. */
export function readUserPermState(): { userId: string; canPost: boolean | null } {
  const userId = (document.getElementById('perm-user-id') as HTMLInputElement).value.trim();
  const val = (document.getElementById('perm-user-val') as HTMLSelectElement).value;
  const canPost = val === 'allow' ? true : val === 'deny' ? false : null;
  return { userId, canPost };
}

/** Returns true if the events_default threshold is below admin level (anyone can post). */
export function deriveCanPost(eventsDefault: number | undefined): boolean {
  return (eventsDefault ?? 0) < POWER_LEVEL_MODERATOR;
}
