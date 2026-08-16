/**
 * Controller — event wiring and orchestration.
 * Coordinates matrix-js-sdk client (client.ts) and DOM updates (render.ts).
 */

import { SUMMARY_MESSAGE_LIMIT, POWER_LEVEL_MODERATOR, LOAD_MORE_LIMIT } from './config.js';
import { state } from './state.js';
import { getClient, initClient, destroyClient, hasClient } from './client.js';
import { sdkEventToLocal } from './adapters.js';
import {
  toast, showLogin, showApp, setAuthTab,
  renderRoomList, renderRoomShell, renderMessages, renderSearchResults, showMessagesError, updateJoinBadge,
  syncPermToggles, readPermToggles, readUserPermState, deriveCanPost, escHtml,
  setKnownDisplayName, setKnownNameColor, clearDisplayNames, updateTypingIndicator, setToggle,
  mxcToHttpUrl, resolveDisplayName,
} from './render.js';
import type { Room, MatrixEvent, PowerLevels, JoinRules, ReactionSummary } from './types.js';

// ---------------------------------------------------------------------------
// Auth HTTP helpers (plain fetch — no SDK client needed for login/register)
// ---------------------------------------------------------------------------

const MATRIX_API = `${window.location.origin}/_matrix/client/v3`;

async function authPost<T>(path: string, body: unknown): Promise<T> {
  const res = await fetch(`${MATRIX_API}${path}`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const json = await res.json() as T & { errcode?: string; error?: string };
  if (!res.ok) throw new Error(`${json.errcode ?? res.status}: ${json.error ?? 'Request failed'}`);
  return json;
}

const DEVICE_ID_KEY_PREFIX = 'matrix-device-';
const NAME_COLOR_EVENT = 'com.example.name_color';
const DEFAULT_NAME_COLOR = '#4dabf7';

function getRoomNameColor(roomId: string, userId: string): string | null {
  if (!hasClient()) return null;
  const room = getClient().getRoom(roomId);
  if (!room) return null;
  const ev = room.currentState.getStateEvents(NAME_COLOR_EVENT, userId);
  return (ev?.getContent() as { color?: string } | undefined)?.color ?? null;
}

async function doLogin(user: string, pass: string): Promise<{ userId: string; accessToken: string; deviceId: string }> {
  // Reuse the saved device ID so the server returns the same device, preventing
  // the IndexedDB crypto store mismatch on subsequent logins.
  const savedDeviceId = localStorage.getItem(`${DEVICE_ID_KEY_PREFIX}${user}`) ?? undefined;
  const res = await authPost<{ access_token: string; user_id: string; device_id: string }>('/login', {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user },
    password: pass,
    ...(savedDeviceId ? { device_id: savedDeviceId } : {}),
  });
  localStorage.setItem(`${DEVICE_ID_KEY_PREFIX}${user}`, res.device_id);
  return { userId: res.user_id, accessToken: res.access_token, deviceId: res.device_id };
}

async function doRegister(user: string, pass: string): Promise<{ userId: string; accessToken: string; deviceId: string }> {
  const body = { username: user, password: pass, kind: 'user' };

  const firstRes = await fetch(`${MATRIX_API}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const firstJson = await firstRes.json() as {
    access_token?: string; user_id?: string; device_id?: string; session?: string;
    errcode?: string; error?: string;
  };

  if (firstRes.ok) {
    localStorage.setItem(`${DEVICE_ID_KEY_PREFIX}${user}`, firstJson.device_id!);
    return { userId: firstJson.user_id!, accessToken: firstJson.access_token!, deviceId: firstJson.device_id! };
  }

  if (firstRes.status !== 401) {
    throw new Error(`${firstJson.errcode ?? firstRes.status}: ${firstJson.error ?? 'Registration failed'}`);
  }

  const session = firstJson.session;
  const secondRes = await fetch(`${MATRIX_API}/register`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ ...body, auth: { type: 'm.login.dummy', session } }),
  });
  const secondJson = await secondRes.json() as {
    access_token: string; user_id: string; device_id: string; errcode?: string; error?: string;
  };
  if (!secondRes.ok) {
    throw new Error(`${secondJson.errcode ?? secondRes.status}: ${secondJson.error ?? 'Registration failed'}`);
  }
  localStorage.setItem(`${DEVICE_ID_KEY_PREFIX}${user}`, secondJson.device_id);
  return { userId: secondJson.user_id, accessToken: secondJson.access_token, deviceId: secondJson.device_id };
}

// ---------------------------------------------------------------------------
// Settings
// ---------------------------------------------------------------------------

interface AppSettings { theme: 'dark' | 'light'; autocorrectSpeech: boolean; autocorrectTyped: boolean; partyMode: boolean; emojify: boolean; decorate: boolean; }
const SETTINGS_KEY = 'matrix-settings';
const defaultSettings: AppSettings = { theme: 'dark', autocorrectSpeech: false, autocorrectTyped: false, partyMode: false, emojify: false, decorate: false };
let settings: AppSettings = { ...defaultSettings };

function loadSettings(): void {
  try { settings = { ...defaultSettings, ...JSON.parse(localStorage.getItem(SETTINGS_KEY) ?? '{}') }; }
  catch { settings = { ...defaultSettings }; }
  applyTheme();
  applyPartyMode();
}

function saveSettings(): void { localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings)); }

function applyTheme(): void { document.body.classList.toggle('light', settings.theme === 'light'); }

const PARTY_EMOJI_COUNT = 25;
const PARTY_FONT_MIN_PX = 14;
const PARTY_FONT_RANGE_PX = 18;

function applyPartyMode(): void {
  document.body.classList.toggle('party', settings.partyMode);
  const overlay = document.getElementById('party-overlay')!;
  overlay.innerHTML = '';
  if (!settings.partyMode) return;
  const emojis = ['🎉', '🎊', '✨', '🌈', '🎈', '💫', '⭐', '🎆', '🎇', '🦄'];
  for (let i = 0; i < PARTY_EMOJI_COUNT; i++) {
    const s = document.createElement('span');
    s.textContent = emojis[Math.floor(Math.random() * emojis.length)];
    s.style.cssText = `left:${Math.random() * 100}%;font-size:${PARTY_FONT_MIN_PX + Math.random() * PARTY_FONT_RANGE_PX}px;`
      + `animation-duration:${2 + Math.random() * 4}s;animation-delay:${Math.random() * 4}s;`;
    overlay.appendChild(s);
  }
}

function updateThemeBtns(): void {
  document.getElementById('theme-dark-btn')!.className  = `btn ${settings.theme === 'dark'  ? 'btn-primary' : 'btn-ghost'}`;
  document.getElementById('theme-light-btn')!.className = `btn ${settings.theme === 'light' ? 'btn-primary' : 'btn-ghost'}`;
}

loadSettings();

// ---------------------------------------------------------------------------

function expandUserId(input: string): string {
  const trimmed = input.trim();
  if (!trimmed || trimmed.startsWith('@')) return trimmed;
  const domain = state.currentUserId?.match(/^@[^:]+:(.+)$/)?.[1];
  return domain ? `@${trimmed}:${domain}` : trimmed;
}

function localpart(userId: string): string {
  const m = userId.match(/^@([^:]+):/);
  return m ? m[1] : userId;
}

function updateHeaderName(): void {
  document.getElementById('header-user')!.textContent = state.displayName ?? localpart(state.currentUserId ?? '');
}

// ---------------------------------------------------------------------------
// Messages — accumulated per-room history
// ---------------------------------------------------------------------------

const loadedMessages: Record<string, MatrixEvent[]> = {};
let editingEventId: string | null = null;

/** Read message events from the SDK live timeline for a room. Oldest → newest. */
function getSDKMessages(roomId: string): MatrixEvent[] {
  if (!hasClient()) return [];
  const room = getClient().getRoom(roomId);
  if (!room) return [];
  return room.getLiveTimeline().getEvents()
    .filter(e => e.getType() === 'm.room.message' && !e.isRelation('m.replace') && !e.isRedacted())
    .map(sdkEventToLocal);
}

function canLoadMore(roomId: string): boolean {
  if (!hasClient()) return false;
  const room = getClient().getRoom(roomId);
  if (!room) return false;
  return room.getLiveTimeline().getPaginationToken('b') !== null;
}

// ---------------------------------------------------------------------------
// Admin helpers
// ---------------------------------------------------------------------------

function getMyPowerLevel(roomId: string): number {
  if (!hasClient() || !state.currentUserId) return 0;
  const room = getClient().getRoom(roomId);
  if (!room) return 0;
  const plEvent = room.currentState.getStateEvents('m.room.power_levels', '');
  const pl = (plEvent?.getContent() ?? {}) as PowerLevels;
  return (pl.users as Record<string, number> | undefined)?.[state.currentUserId]
    ?? (pl.users_default as number | undefined) ?? 0;
}

function isCurrentUserAdmin(roomId: string): boolean {
  return getMyPowerLevel(roomId) >= POWER_LEVEL_MODERATOR;
}

function canCurrentUserPost(roomId: string): boolean {
  if (!hasClient() || !state.currentUserId) return true;
  const room = getClient().getRoom(roomId);
  if (!room) return true;
  const plEvent = room.currentState.getStateEvents('m.room.power_levels', '');
  const pl = (plEvent?.getContent() ?? {}) as PowerLevels;
  const eventsDefault = (pl.events_default as number | undefined) ?? 0;
  return getMyPowerLevel(roomId) >= eventsDefault;
}

function getJoinedRooms(): Room[] {
  if (!hasClient()) return [];
  const myUserId = getClient().getUserId();
  return getClient().getRooms()
    .filter(r => {
      const member = myUserId ? r.getMember(myUserId) : null;
      return !member || member.membership === 'join';
    })
    .map(r => ({ roomId: r.roomId, name: r.name || r.roomId }));
}

function getPinnedEventIds(roomId: string): Set<string> {
  if (!hasClient()) return new Set();
  const room = getClient().getRoom(roomId);
  if (!room) return new Set();
  const pinEvent = room.currentState.getStateEvents('m.room.pinned_events', '');
  const pinned = (pinEvent?.getContent() as { pinned?: string[] } | undefined)?.pinned ?? [];
  return new Set(pinned);
}

// ---------------------------------------------------------------------------
// Reactions
// ---------------------------------------------------------------------------

function getReactionSummaries(roomId: string): Map<string, ReactionSummary[]> {
  const result = new Map<string, ReactionSummary[]>();
  if (!hasClient()) return result;
  const room = getClient().getRoom(roomId);
  if (!room) return result;
  const relationsContainer = room.getUnfilteredTimelineSet().relations;
  for (const event of loadedMessages[roomId] ?? []) {
    const relations = relationsContainer.getChildEventsForEvent(event.event_id, 'm.annotation', 'm.reaction');
    if (!relations) continue;
    const groups = relations.getSortedAnnotationsByKey();
    if (!groups) continue;
    const summaries: ReactionSummary[] = [];
    for (const [emoji, reactionEvents] of groups) {
      const myEvent = [...reactionEvents].find(e => e.getSender() === state.currentUserId);
      summaries.push({ emoji, count: reactionEvents.size, myReactionEventId: myEvent?.getId() ?? null });
    }
    if (summaries.length > 0) result.set(event.event_id, summaries);
  }
  return result;
}

async function handleReact(targetEventId: string, emoji: string): Promise<void> {
  if (!state.activeRoomId) return;
  const roomId = state.activeRoomId;
  const reactions = getReactionSummaries(roomId);
  const myReactionEventId = reactions.get(targetEventId)?.find(r => r.emoji === emoji)?.myReactionEventId ?? null;
  try {
    if (myReactionEventId) {
      await getClient().redactEvent(roomId, myReactionEventId);
    } else {
      await getClient().sendEvent(roomId, 'm.reaction', {
        'm.relates_to': { rel_type: 'm.annotation', event_id: targetEventId, key: emoji },
      });
    }
    if (state.activeRoomId !== roomId) return;
    loadedMessages[roomId] = getSDKMessages(roomId);
    renderWithPagination(roomId, false);
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Media image hydration (blob URLs with auth header for authenticated media)
// ---------------------------------------------------------------------------

const mediaBlobCache = new Map<string, string>();

async function hydrateImages(): Promise<void> {
  const imgs = document.querySelectorAll<HTMLImageElement>('img.msg-img[data-mxc]');
  if (imgs.length === 0 || !hasClient()) return;
  const client = getClient();
  const token = client.getAccessToken();
  await Promise.all(Array.from(imgs).map(async (img) => {
    const mxc = img.dataset.mxc!;
    try {
      let blobUrl = mediaBlobCache.get(mxc);
      if (!blobUrl) {
        const httpUrl = client.mxcUrlToHttp(mxc, undefined, undefined, undefined, undefined, undefined, true) ?? mxcToHttpUrl(mxc);
        console.log('[media] fetching', httpUrl, 'token?', !!token);
        const response = await fetch(httpUrl, {
          headers: token ? { Authorization: `Bearer ${token}` } : {},
        });
        console.log('[media] response', response.status, response.headers.get('content-type'));
        if (!response.ok) throw new Error(`media ${response.status}`);
        const blob = await response.blob();
        blobUrl = URL.createObjectURL(blob);
        mediaBlobCache.set(mxc, blobUrl);
      }
      img.src = blobUrl;
      delete img.dataset.mxc;
    } catch (err) {
      console.error('[media] failed', mxc, err);
      img.alt += ' (failed to load)';
    }
  }));
}

function renderWithPagination(roomId: string, scrollToBottom = true): void {
  const msgs = loadedMessages[roomId] ?? [];
  const isAdmin = isCurrentUserAdmin(roomId);
  renderMessages(
    msgs, state.currentUserId,
    canLoadMore(roomId) ? () => handleLoadOlder(roomId) : null,
    scrollToBottom,
    (eventId, body) => enterEditMode(eventId, body),
    (eventId) => handleDelete(roomId, eventId),
    getReactionSummaries(roomId),
    handleReact,
    getPinnedEventIds(roomId),
    isAdmin ? handlePin : null,
  );
  void hydrateImages();
}

async function loadMessages(roomId: string): Promise<void> {
  try {
    loadedMessages[roomId] = getSDKMessages(roomId);
    renderWithPagination(roomId, true);
  } catch (err) {
    showMessagesError((err as Error).message);
  }
}

/** Re-read the full SDK timeline for a room and re-render (used after edits/redactions). */
function refreshRoomMessages(roomId: string): void {
  if (roomId !== state.activeRoomId) return;
  loadedMessages[roomId] = getSDKMessages(roomId);
  renderWithPagination(roomId, false);
}

/** Reload display names and colors from Matrix state and re-render (used after nickname/color changes). */
function handleMemberUpdate(roomId: string): void {
  if (roomId !== state.activeRoomId) return;
  loadRoomDisplayNames(roomId);
  renderWithPagination(roomId, false);
}

/** Merge incoming events from the SDK real-time listener into the local cache and re-render. */
function mergeIncomingMessages(roomId: string, events: MatrixEvent[]): void {
  const existing = loadedMessages[roomId] ?? [];
  const existingIds = new Set(existing.map(m => m.event_id));
  const newMsgs = events.filter(m => !existingIds.has(m.event_id));
  if (newMsgs.length === 0) return;
  loadedMessages[roomId] = [...existing, ...newMsgs];
  renderWithPagination(roomId, true);
}

async function handleLoadOlder(roomId: string): Promise<void> {
  const area = document.getElementById('messages-area');
  const oldScrollHeight = area?.scrollHeight ?? 0;
  const oldScrollTop = area?.scrollTop ?? 0;
  try {
    const client = getClient();
    const room = client.getRoom(roomId);
    if (!room) return;
    await client.paginateEventTimeline(room.getLiveTimeline(), { backwards: true, limit: LOAD_MORE_LIMIT });
    if (state.activeRoomId !== roomId) return;
    loadedMessages[roomId] = getSDKMessages(roomId);
    renderWithPagination(roomId, false);
    if (area) area.scrollTop = oldScrollTop + (area.scrollHeight - oldScrollHeight);
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}

// ---------------------------------------------------------------------------
// Room orchestration
// ---------------------------------------------------------------------------

function loadRoomDisplayNames(roomId: string): void {
  clearDisplayNames();
  if (state.displayName && state.currentUserId) {
    setKnownDisplayName(state.currentUserId, state.displayName);
  }
  if (!hasClient()) return;
  const room = getClient().getRoom(roomId);
  if (!room) return;
  for (const member of room.getMembers()) {
    if (member.name) setKnownDisplayName(member.userId, member.name);
    const color = getRoomNameColor(roomId, member.userId);
    if (color) setKnownNameColor(member.userId, color);
  }
}

async function openRoom(room: Room): Promise<void> {
  if (mediaRecorder && mediaRecorder.state === 'recording') { mediaRecorder.stop(); }
  cancelEditMode();
  searchActive = false;

  // Cancel typing in the room we're leaving
  if (state.activeRoomId && state.activeRoomId !== room.roomId) {
    if (state.typingTimer !== null) { clearTimeout(state.typingTimer); state.typingTimer = null; }
    if (hasClient()) getClient().sendTyping(state.activeRoomId, false).catch(() => {});
  }

  state.activeRoomId = room.roomId;
  lastSummarizedTimestamp = null;
  cachedSummaryText = null;

  renderRoomList(getJoinedRooms(), state.activeRoomId, openRoom);

  renderRoomShell(room, {
    onSend: handleSend,
    onPerms: openPermsModal,
    onSummary: openSummaryModal,
    onNickname: openNicknameModal,
    onMembers: openMembersModal,
    onMic: handleMic,
    onSearchToggle: handleSearchToggle,
    onImageUpload: handleImageUpload,
    onPinned: openPinnedModal,
    onDeleteRoom: handleDeleteRoom,
  }, isCurrentUserAdmin(room.roomId));

  // Wire search bar
  document.getElementById('search-input')!.addEventListener('input', e => {
    handleSearchInput((e.target as HTMLInputElement).value);
  });
  document.getElementById('search-clear-btn')!.addEventListener('click', () => {
    const input = document.getElementById('search-input') as HTMLInputElement;
    input.value = '';
    if (state.activeRoomId) renderWithPagination(state.activeRoomId, false);
    input.focus();
  });

  // Wire typing indicator on compose input
  const TYPING_TIMEOUT_MS = 4000;
  const textarea = document.getElementById('compose-input') as HTMLTextAreaElement;
  textarea.addEventListener('input', () => {
    if (!state.activeRoomId || !hasClient()) return;
    getClient().sendTyping(state.activeRoomId, true, TYPING_TIMEOUT_MS).catch(() => {});
    if (state.typingTimer !== null) clearTimeout(state.typingTimer);
    state.typingTimer = setTimeout(() => {
      if (state.activeRoomId && hasClient()) {
        getClient().sendTyping(state.activeRoomId, false).catch(() => {});
      }
      state.typingTimer = null;
    }, TYPING_TIMEOUT_MS);
  });

  if (hasClient()) {
    try { await getClient().joinRoom(room.roomId); } catch { /* already a member */ }

    // Send read receipt for latest event
    const sdkRoom = getClient().getRoom(room.roomId);
    if (sdkRoom) {
      const events = sdkRoom.getLiveTimeline().getEvents();
      const latest = events[events.length - 1];
      if (latest) getClient().sendReadReceipt(latest).catch(() => {});

      // Show join rule badge
      const jrEvent = sdkRoom.currentState.getStateEvents('m.room.join_rules', '');
      const joinRule = jrEvent ? (jrEvent.getContent() as JoinRules).join_rule : 'invite';
      updateJoinBadge(joinRule);
    }
  }

  loadRoomDisplayNames(room.roomId);

  if ((loadedMessages[room.roomId] ?? []).length > 0) {
    renderWithPagination(room.roomId, true);
    // Refresh with latest from SDK timeline
    loadedMessages[room.roomId] = getSDKMessages(room.roomId);
    renderWithPagination(room.roomId, true);
  } else {
    await loadMessages(room.roomId);
  }
}

// ---------------------------------------------------------------------------
// Search
// ---------------------------------------------------------------------------

let searchActive = false;

function handleSearchToggle(): void {
  const bar = document.getElementById('search-bar');
  const input = document.getElementById('search-input') as HTMLInputElement | null;
  if (!bar || !input) return;
  searchActive = !searchActive;
  if (searchActive) {
    bar.classList.remove('hidden');
    input.focus();
  } else {
    bar.classList.add('hidden');
    input.value = '';
    if (state.activeRoomId) renderWithPagination(state.activeRoomId, false);
  }
}

function handleSearchInput(query: string): void {
  if (!state.activeRoomId) return;
  const msgs = loadedMessages[state.activeRoomId] ?? [];
  if (!query.trim()) {
    renderWithPagination(state.activeRoomId, false);
  } else {
    renderSearchResults(msgs, query.trim(), state.currentUserId);
    void hydrateImages();
  }
}

// ---------------------------------------------------------------------------
// Speech-to-text (Ollama Whisper via MediaRecorder)
// ---------------------------------------------------------------------------

let mediaStream: MediaStream | null = null;
let mediaRecorder: MediaRecorder | null = null;
let mediaChunks: Blob[] = [];

async function startRecording(): Promise<void> {
  const btn = document.getElementById('mic-btn') as HTMLButtonElement | null;
  try {
    mediaStream = await navigator.mediaDevices.getUserMedia({ audio: true });
    mediaChunks = [];
    mediaRecorder = new MediaRecorder(mediaStream);

    mediaRecorder.ondataavailable = (e) => {
      if (e.data.size > 0) mediaChunks.push(e.data);
    };

    mediaRecorder.onstop = async () => {
      const blob = new Blob(mediaChunks, { type: mediaChunks[0]?.type ?? 'audio/webm' });
      mediaChunks = [];
      stopMicCleanup(btn);
      await transcribeAndInsert(blob);
    };

    mediaRecorder.start();
    if (btn) { btn.textContent = '⏹'; btn.classList.add('recording'); }
  } catch (err) {
    toast('Could not access microphone: ' + (err as Error).message, 'error');
    stopMicCleanup(btn);
  }
}

// WAV encoding constants — these match the PCM WAV spec exactly and must not be changed.
const WAV_SAMPLE_RATE = 16000;
const WAV_HEADER_BYTES = 44;
const WAV_BYTES_PER_SAMPLE = 2;
const WAV_PCM_MAX_POSITIVE = 0x7FFF; // max value for a positive signed 16-bit int
const WAV_PCM_MAX_NEGATIVE = 0x8000; // abs value of min signed 16-bit int (2^15)
const BASE64_CHUNK_SIZE = 8192;       // avoids call-stack overflow on large String.fromCharCode spreads

/** Decode any audio blob to 16 kHz mono WAV and base64-encode it for the server. */
async function blobToWavBase64(blob: Blob): Promise<string> {
  const arrayBuffer = await blob.arrayBuffer();
  const audioCtx = new AudioContext();
  const audioBuffer = await audioCtx.decodeAudioData(arrayBuffer);
  audioCtx.close();

  const offlineCtx = new OfflineAudioContext(1, Math.ceil(audioBuffer.duration * WAV_SAMPLE_RATE), WAV_SAMPLE_RATE);
  const src = offlineCtx.createBufferSource();
  src.buffer = audioBuffer;
  src.connect(offlineCtx.destination);
  src.start();
  const rendered = await offlineCtx.startRendering();
  const samples = rendered.getChannelData(0);

  // Encode as 16-bit PCM WAV
  const wav = new ArrayBuffer(WAV_HEADER_BYTES + samples.length * WAV_BYTES_PER_SAMPLE);
  const v = new DataView(wav);
  const str = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  str(0, 'RIFF'); v.setUint32(4, 36 + samples.length * WAV_BYTES_PER_SAMPLE, true);
  str(8, 'WAVE'); str(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, 1, true); v.setUint16(22, 1, true);
  v.setUint32(24, WAV_SAMPLE_RATE, true); v.setUint32(28, WAV_SAMPLE_RATE * WAV_BYTES_PER_SAMPLE, true);
  v.setUint16(32, WAV_BYTES_PER_SAMPLE, true); v.setUint16(34, 16, true);
  str(36, 'data'); v.setUint32(40, samples.length * WAV_BYTES_PER_SAMPLE, true);
  let off = WAV_HEADER_BYTES;
  for (let i = 0; i < samples.length; i++, off += WAV_BYTES_PER_SAMPLE) {
    const s = Math.max(-1, Math.min(1, samples[i]));
    v.setInt16(off, s < 0 ? s * WAV_PCM_MAX_NEGATIVE : s * WAV_PCM_MAX_POSITIVE, true);
  }

  // Base64-encode in chunks to avoid call-stack overflow on large buffers
  const bytes = new Uint8Array(wav);
  let binary = '';
  for (let i = 0; i < bytes.length; i += BASE64_CHUNK_SIZE) {
    binary += String.fromCharCode(...bytes.subarray(i, i + BASE64_CHUNK_SIZE));
  }
  return btoa(binary);
}

async function transcribeAndInsert(blob: Blob): Promise<void> {
  const btn = document.getElementById('mic-btn') as HTMLButtonElement | null;
  if (btn) { btn.textContent = '⏳'; btn.disabled = true; }
  try {
    const base64 = await blobToWavBase64(blob);

    const r = await fetch('/api/transcribe', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ audio: base64 }),
    });
    const json = await r.json() as { text?: string; error?: string };
    if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
    const raw = (json.text ?? '').trim();
    if (!raw) return;

    const input = document.getElementById('compose-input') as HTMLTextAreaElement | null;
    if (!input) return;

    if (settings.autocorrectSpeech) {
      try {
        const corrected = await callTextTransform('/api/autocorrect', raw);
        input.value += (input.value ? ' ' : '') + corrected;
      } catch { input.value += (input.value ? ' ' : '') + raw; }
    } else {
      input.value += (input.value ? ' ' : '') + raw;
    }
  } catch (err) {
    toast('Transcription failed: ' + (err as Error).message, 'error');
  } finally {
    if (btn) { btn.disabled = false; btn.textContent = '🎤'; }
  }
}

function stopMicCleanup(btn: HTMLButtonElement | null): void {
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  mediaRecorder = null;
  if (btn) { btn.textContent = '🎤'; btn.classList.remove('recording'); }
}

function handleMic(): void {
  if (mediaRecorder && mediaRecorder.state === 'recording') {
    mediaRecorder.stop();
    return;
  }
  // Fire-and-forget readiness check: warn user if model is still downloading,
  // but start recording immediately so they don't have to click again.
  fetch('/api/transcribe/ready')
    .then(r => r.json() as Promise<{ ready: boolean }>)
    .then(({ ready }) => {
      if (!ready) {
        toast('Whisper model is downloading (~150 MB) — transcription will appear once it finishes.', 'info');
      }
    })
    .catch(() => { /* non-fatal */ });
  void startRecording();
}

// ---------------------------------------------------------------------------
// AI text-transform helper
// ---------------------------------------------------------------------------

/** Call a /api/<endpoint> text-transform service and return the transformed text.
 *  Throws on HTTP error or invalid JSON so callers can surface a named error message. */
async function callTextTransform(endpoint: string, text: string): Promise<string> {
  const r = await fetch(endpoint, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ text }),
  });
  const raw = await r.text();
  let json: { result?: string; error?: string };
  try { json = JSON.parse(raw); }
  catch { throw new Error('Server returned invalid response — restart the server.'); }
  if (!r.ok) throw new Error(json.error ?? `HTTP ${r.status}`);
  return json.result ?? text;
}

// ---------------------------------------------------------------------------
// Compose / send
// ---------------------------------------------------------------------------

function enterEditMode(eventId: string, body: string): void {
  editingEventId = eventId;
  const input = document.getElementById('compose-input') as HTMLTextAreaElement | null;
  if (input) { input.value = body; input.focus(); }
  const sendBtn = document.getElementById('send-btn') as HTMLButtonElement | null;
  if (sendBtn) sendBtn.textContent = 'Save';
  const indicator = document.getElementById('edit-indicator');
  if (indicator) {
    indicator.innerHTML = '<span>Editing message</span><button class="btn btn-ghost" id="edit-cancel-btn" style="margin-left:auto;font-size:11px;padding:3px 8px;">Cancel</button>';
    indicator.classList.remove('hidden');
    document.getElementById('edit-cancel-btn')!.addEventListener('click', cancelEditMode);
  }
}

function cancelEditMode(): void {
  editingEventId = null;
  const input = document.getElementById('compose-input') as HTMLTextAreaElement | null;
  if (input) { input.value = ''; input.style.height = '40px'; }
  const sendBtn = document.getElementById('send-btn') as HTMLButtonElement | null;
  if (sendBtn) sendBtn.textContent = 'Send';
  document.getElementById('edit-indicator')?.classList.add('hidden');
}

async function handlePin(eventId: string): Promise<void> {
  if (!state.activeRoomId) return;
  const roomId = state.activeRoomId;
  try {
    const client = getClient();
    const room = client.getRoom(roomId);
    if (!room) return;
    const pinEvent = room.currentState.getStateEvents('m.room.pinned_events', '');
    const current = (pinEvent?.getContent() as { pinned?: string[] } | undefined)?.pinned ?? [];
    const isPinned = current.includes(eventId);
    const updated = isPinned ? current.filter(id => id !== eventId) : [...current, eventId];
    await client.sendStateEvent(roomId, 'm.room.pinned_events', { pinned: updated });
    if (state.activeRoomId !== roomId) return;
    renderWithPagination(roomId, false);
    toast(isPinned ? 'Message unpinned.' : 'Message pinned.', 'success');
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}

function matrixErrMsg(err: unknown): string {
  if (err && typeof err === 'object') {
    const e = err as Record<string, unknown>;
    const serverMsg = (e['data'] as Record<string, unknown> | undefined)?.['error'];
    if (typeof serverMsg === 'string' && serverMsg) return serverMsg;
    if (typeof e['message'] === 'string' && e['message']) return e['message'];
  }
  return String(err);
}

async function handleDeleteRoom(): Promise<void> {
  if (!state.activeRoomId) return;
  const roomId = state.activeRoomId;
  if (!isCurrentUserAdmin(roomId)) { toast('Only admins can delete rooms.', 'error'); return; }
  if (!window.confirm('Delete this room? All members will be kicked and the room will be removed. This cannot be undone.')) return;
  try {
    const client = getClient();
    const room = client.getRoom(roomId);
    if (room) {
      const others = room.getMembers().filter(m => m.membership === 'join' && m.userId !== state.currentUserId);
      for (const member of others) {
        try { await client.kick(roomId, member.userId); } catch { /* best-effort — leave anyway */ }
      }
    }
    await client.leave(roomId);
    state.activeRoomId = null;
    delete loadedMessages[roomId];
    renderRoomList(getJoinedRooms().filter(r => r.roomId !== roomId), null, openRoom);
    document.getElementById('main-area')!.innerHTML = `
      <div class="no-room">
        <div>Select a room from the sidebar</div>
        <div class="hint">or create / join one</div>
      </div>`;
    toast('Room deleted.', 'success');
  } catch (err) {
    toast(matrixErrMsg(err), 'error');
  }
}

function openPinnedModal(): void {
  if (!state.activeRoomId) return;
  const pinnedIds = getPinnedEventIds(state.activeRoomId);
  const list = document.getElementById('pinned-list')!;
  document.getElementById('modal-pinned')!.classList.remove('hidden');
  if (pinnedIds.size === 0) {
    list.innerHTML = '<div style="color:var(--text-dim);font-size:13px;padding:8px 0;">No pinned messages in this room.</div>';
    return;
  }
  const msgs = (loadedMessages[state.activeRoomId] ?? []).filter(m => pinnedIds.has(m.event_id));
  if (msgs.length === 0) {
    list.innerHTML = '<div style="color:var(--text-dim);font-size:13px;padding:8px 0;">Pinned messages are not in the loaded history. Load older messages to see them.</div>';
    return;
  }
  list.innerHTML = msgs.map(m => {
    const body = (m.content as { body?: string }).body ?? '';
    const ts = new Date(m.origin_server_ts).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    return `
      <div style="padding:10px 0;border-bottom:1px solid var(--border);">
        <div style="font-size:12px;color:var(--text-dim);margin-bottom:4px;">
          <span style="color:var(--accent);font-weight:600;">${escHtml(resolveDisplayName(m.sender))}</span>
          <span style="margin-left:6px;">${ts}</span>
        </div>
        <div style="color:var(--text-bright);font-size:13px;line-height:1.5;">${escHtml(body)}</div>
      </div>`;
  }).join('');
}

async function handleDelete(roomId: string, eventId: string): Promise<void> {
  if (!window.confirm('Delete this message? This cannot be undone.')) return;
  try {
    await getClient().redactEvent(roomId, eventId);
    // Remove immediately by ID — the SDK timeline won't mark the event as redacted
    // until the redaction echoes back from sync, so getSDKMessages() would still include it.
    loadedMessages[roomId] = (loadedMessages[roomId] ?? []).filter(m => m.event_id !== eventId);
    renderWithPagination(roomId, false);
  } catch (err) {
    toast((err as Error).message, 'error');
  }
}

async function handleSend(): Promise<void> {
  if (!state.activeRoomId) return;
  if (state.typingTimer !== null) { clearTimeout(state.typingTimer); state.typingTimer = null; }
  if (hasClient()) getClient().sendTyping(state.activeRoomId, false).catch(() => {});
  const input = document.getElementById('compose-input') as HTMLTextAreaElement;
  let content = input.value.trim();
  if (!content) return;
  if (!canCurrentUserPost(state.activeRoomId)) {
    toast('You do not have permission to post in this room.', 'error');
    return;
  }
  input.value = '';
  input.style.height = '40px';
  const btn = document.getElementById('send-btn') as HTMLButtonElement;
  btn.disabled = true;
  try {
    if (settings.autocorrectTyped) {
      try { content = await callTextTransform('/api/autocorrect', content); }
      catch (err) { toast('Autocorrect failed: ' + (err as Error).message, 'error'); btn.disabled = false; input.focus(); return; }
    }
    if (settings.emojify) {
      try { content = await callTextTransform('/api/emojify', content); }
      catch (err) { toast('Emoji translation failed: ' + (err as Error).message, 'error'); btn.disabled = false; input.focus(); return; }
    }
    if (settings.decorate) {
      try { content = await callTextTransform('/api/decorate', content); }
      catch (err) { toast('Message decoration failed: ' + (err as Error).message, 'error'); btn.disabled = false; input.focus(); return; }
    }
    const client = getClient();
    if (editingEventId) {
      const targetId = editingEventId;
      cancelEditMode();
      await client.sendEvent(state.activeRoomId, 'm.room.message', {
        msgtype: 'm.text',
        body: `* ${content}`,
        'm.relates_to': { rel_type: 'm.replace', event_id: targetId },
        'm.new_content': { msgtype: 'm.text', body: content },
      });
    } else {
      await client.sendMessage(state.activeRoomId, { msgtype: 'm.text', body: content });
    }
    // SDK adds a local echo to the timeline immediately; re-read to reflect it
    loadedMessages[state.activeRoomId] = getSDKMessages(state.activeRoomId);
    renderWithPagination(state.activeRoomId, true);
  } catch (err) {
    toast((err as Error).message, 'error');
  } finally {
    btn.disabled = false;
    input.focus();
  }
}

// ---------------------------------------------------------------------------
// Image upload
// ---------------------------------------------------------------------------

const ALLOWED_IMAGE_TYPES = new Set(['image/jpeg', 'image/png', 'image/gif']);
const MAX_IMAGE_BYTES = 10 * 1024 * 1024;

async function handleImageUpload(file: File): Promise<void> {
  if (!state.activeRoomId) return;
  if (!canCurrentUserPost(state.activeRoomId)) {
    toast('You do not have permission to post in this room.', 'error');
    return;
  }
  if (!ALLOWED_IMAGE_TYPES.has(file.type)) {
    toast('Only JPEG, PNG, and GIF images are allowed.', 'error');
    return;
  }
  if (file.size > MAX_IMAGE_BYTES) {
    toast('Image must be smaller than 10 MB.', 'error');
    return;
  }
  const imageBtn = document.getElementById('image-btn') as HTMLButtonElement | null;
  const sendBtn  = document.getElementById('send-btn')  as HTMLButtonElement | null;
  if (imageBtn) imageBtn.disabled = true;
  if (sendBtn)  sendBtn.disabled  = true;
  try {
    const client = getClient();
    const uploadResponse = await client.uploadContent(file, { name: file.name, type: file.type });
    const contentUri = uploadResponse.content_uri;
    await client.sendMessage(state.activeRoomId, {
      msgtype: 'm.image',
      body: file.name,
      url: contentUri,
      info: { mimetype: file.type, size: file.size },
    });
    loadedMessages[state.activeRoomId] = getSDKMessages(state.activeRoomId);
    renderWithPagination(state.activeRoomId, true);
  } catch (err) {
    toast('Image upload failed: ' + (err as Error).message, 'error');
  } finally {
    if (imageBtn) imageBtn.disabled = false;
    if (sendBtn)  sendBtn.disabled  = false;
  }
}

// ---------------------------------------------------------------------------
// Permissions modal
// ---------------------------------------------------------------------------

async function openPermsModal(): Promise<void> {
  if (!state.activeRoomId) return;
  document.getElementById('perms-room-id')!.textContent = state.activeRoomId;
  document.getElementById('modal-perms')!.classList.remove('hidden');
  try {
    const room = getClient().getRoom(state.activeRoomId);
    if (!room) throw new Error('Room not found');

    const plEvent = room.currentState.getStateEvents('m.room.power_levels', '');
    const pl = (plEvent ? plEvent.getContent() : {}) as PowerLevels;
    state.currentPowerLevels = pl as Record<string, unknown>;

    const jrEvent = room.currentState.getStateEvents('m.room.join_rules', '');
    const jr = (jrEvent ? jrEvent.getContent() : { join_rule: 'invite' }) as JoinRules;

    syncPermToggles(jr.join_rule === 'public', deriveCanPost(pl.events_default as number | undefined));
  } catch (err) {
    toast('Could not load permissions: ' + (err as Error).message, 'error');
  }
}

document.getElementById('perm-read')!.addEventListener('click', () => {
  const { canRead, canPost } = readPermToggles();
  syncPermToggles(!canRead, canPost);
});
document.getElementById('perm-post')!.addEventListener('click', () => {
  const { canRead, canPost } = readPermToggles();
  syncPermToggles(canRead, !canPost);
});
document.getElementById('perms-save')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const { canRead, canPost } = readPermToggles();
  try {
    const client = getClient();
    const room = client.getRoom(state.activeRoomId);
    if (!room) throw new Error('Room not found');

    const plEvent = room.currentState.getStateEvents('m.room.power_levels', '');
    const pl = plEvent ? plEvent.getContent() : {};

    await client.sendStateEvent(state.activeRoomId, 'm.room.power_levels', {
      ...pl,
      events_default: POWER_LEVEL_MODERATOR,
      users_default: canPost ? POWER_LEVEL_MODERATOR : 0,
    });
    await client.sendStateEvent(state.activeRoomId, 'm.room.join_rules', {
      join_rule: canRead ? 'public' : 'invite',
    });

    toast('Permissions updated.', 'success');
    document.getElementById('modal-perms')!.classList.add('hidden');
    updateJoinBadge(canRead ? 'public' : 'invite');
  } catch (err) {
    toast((err as Error).message, 'error');
  }
});
document.getElementById('perms-cancel')!.addEventListener('click', () => {
  document.getElementById('modal-perms')!.classList.add('hidden');
});

document.getElementById('perm-user-apply')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const { userId: rawUserId, canPost } = readUserPermState();
  const userId = expandUserId(rawUserId);
  if (!userId) { toast('Enter a user ID.', 'error'); return; }
  try {
    const client = getClient();
    const room = client.getRoom(state.activeRoomId);
    if (!room) throw new Error('Room not found');
    const plEvent = room.currentState.getStateEvents('m.room.power_levels', '');
    const pl = plEvent ? plEvent.getContent() : {};
    const users: Record<string, number> = { ...((pl as PowerLevels).users ?? {}) };
    if (canPost === null) delete users[userId];
    else users[userId] = canPost ? POWER_LEVEL_MODERATOR : 0;
    await client.sendStateEvent(state.activeRoomId, 'm.room.power_levels', { ...pl, users });
    toast(`Override for ${userId} applied.`, 'success');
    (document.getElementById('perm-user-id') as HTMLInputElement).value = '';
  } catch (err) {
    toast((err as Error).message, 'error');
  }
});

document.getElementById('perm-invite-btn')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = expandUserId((document.getElementById('perm-user-id') as HTMLInputElement).value);
  if (!userId) { toast('Enter a user ID to invite.', 'error'); return; }
  try {
    await getClient().invite(state.activeRoomId, userId);
    toast(`Invited ${userId}.`, 'success');
  } catch (err) {
    toast((err as Error).message, 'error');
  }
});

document.getElementById('perm-kick-btn')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = expandUserId((document.getElementById('perm-user-id') as HTMLInputElement).value);
  if (!userId) { toast('Enter a user ID to kick.', 'error'); return; }
  try {
    await getClient().kick(state.activeRoomId, userId);
    toast(`Kicked ${userId} from room.`, 'success');
    (document.getElementById('perm-user-id') as HTMLInputElement).value = '';
  } catch (err) {
    toast(matrixErrMsg(err), 'error');
  }
});

document.getElementById('perm-ban-btn')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = expandUserId((document.getElementById('perm-user-id') as HTMLInputElement).value);
  if (!userId) { toast('Enter a user ID to ban.', 'error'); return; }
  try {
    await getClient().ban(state.activeRoomId, userId);
    toast(`Banned ${userId} from room.`, 'success');
    (document.getElementById('perm-user-id') as HTMLInputElement).value = '';
  } catch (err) {
    toast(matrixErrMsg(err), 'error');
  }
});

document.getElementById('perm-unban-btn')!.addEventListener('click', async () => {
  if (!state.activeRoomId) return;
  const userId = expandUserId((document.getElementById('perm-user-id') as HTMLInputElement).value);
  if (!userId) { toast('Enter a user ID to unban.', 'error'); return; }
  try {
    await getClient().unban(state.activeRoomId, userId);
    toast(`Unbanned ${userId}.`, 'success');
    (document.getElementById('perm-user-id') as HTMLInputElement).value = '';
  } catch (err) {
    toast(matrixErrMsg(err), 'error');
  }
});

// ---------------------------------------------------------------------------
// Summary modal
// ---------------------------------------------------------------------------

let lastSummarizedTimestamp: number | null = null;
let cachedSummaryText: string | null = null;

async function doGenerateSummary(force = false): Promise<void> {
  if (!state.activeRoomId) return;
  const pre  = document.getElementById('summary-text')!;
  const spin = document.getElementById('summary-spinner')!;
  const instr = (document.getElementById('summary-instructions') as HTMLTextAreaElement).value.trim();

  const msgs = (loadedMessages[state.activeRoomId] ?? []).slice(-SUMMARY_MESSAGE_LIMIT);
  if (msgs.length === 0) {
    pre.textContent = 'No messages to summarise.';
    return;
  }

  const newestTs = msgs[msgs.length - 1].origin_server_ts;

  if (!force && lastSummarizedTimestamp !== null && newestTs <= lastSummarizedTimestamp && cachedSummaryText) {
    pre.textContent = cachedSummaryText;
    return;
  }

  pre.textContent = '';
  spin.classList.remove('hidden');

  try {
    const payload = msgs.map(m => ({
      sender: m.sender,
      body: (m.content as { body?: string }).body ?? '',
      ts: m.origin_server_ts,
    }));
    const res = await fetch('/api/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: payload, instructions: instr || undefined }),
    });
    const json = await res.json() as { summary?: string; error?: string };
    if (!res.ok) throw new Error(json.error ?? 'Summary failed');
    cachedSummaryText = json.summary ?? '';
    lastSummarizedTimestamp = newestTs;
    pre.textContent = cachedSummaryText;
  } catch (err) {
    pre.textContent = 'Error: ' + (err as Error).message;
  } finally {
    spin.classList.add('hidden');
  }
}

async function openSummaryModal(): Promise<void> {
  if (!state.activeRoomId) return;
  document.getElementById('modal-summary')!.classList.remove('hidden');
  await doGenerateSummary();
}

document.getElementById('summary-close')!.addEventListener('click', () => {
  document.getElementById('modal-summary')!.classList.add('hidden');
});
document.getElementById('summary-regen')!.addEventListener('click', () => doGenerateSummary(true));

// ---------------------------------------------------------------------------
// Create Room modal
// ---------------------------------------------------------------------------

document.getElementById('create-room-btn')!.addEventListener('click', () => {
  document.getElementById('modal-create')!.classList.remove('hidden');
  (document.getElementById('create-name') as HTMLInputElement).value = '';
  (document.getElementById('create-name') as HTMLInputElement).focus();
});
document.getElementById('create-cancel')!.addEventListener('click', () => {
  document.getElementById('modal-create')!.classList.add('hidden');
});
document.getElementById('create-confirm')!.addEventListener('click', async () => {
  const name = (document.getElementById('create-name') as HTMLInputElement).value.trim();
  if (!name) { toast('Room name required.', 'error'); return; }
  const vis = (document.getElementById('create-vis') as HTMLSelectElement).value as 'public' | 'private';
  const btn = document.getElementById('create-confirm') as HTMLButtonElement;
  btn.disabled = true;
  try {
    await getClient().createRoom({
      name,
      visibility: vis as 'public' | 'private',
      preset: vis === 'public' ? 'public_chat' : 'private_chat',
    });
    toast(`Room created.`, 'success');
    document.getElementById('modal-create')!.classList.add('hidden');
    // SDK will update the room list via ClientEvent.Sync
  } catch (err) {
    toast((err as Error).message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Join Room modal
// ---------------------------------------------------------------------------

document.getElementById('join-room-btn')!.addEventListener('click', () => {
  document.getElementById('modal-join')!.classList.remove('hidden');
  (document.getElementById('join-id') as HTMLInputElement).value = '';
  (document.getElementById('join-id') as HTMLInputElement).focus();
});
document.getElementById('join-cancel')!.addEventListener('click', () => {
  document.getElementById('modal-join')!.classList.add('hidden');
});
document.getElementById('join-confirm')!.addEventListener('click', async () => {
  const id = (document.getElementById('join-id') as HTMLInputElement).value.trim();
  if (!id) { toast('Enter a room ID.', 'error'); return; }
  const btn = document.getElementById('join-confirm') as HTMLButtonElement;
  btn.disabled = true;
  try {
    await getClient().joinRoom(id);
    toast(`Joined ${id}`, 'success');
    document.getElementById('modal-join')!.classList.add('hidden');
    // SDK will update the room list via ClientEvent.Sync
  } catch (err) {
    toast((err as Error).message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Members modal
// ---------------------------------------------------------------------------

async function openMembersModal(): Promise<void> {
  if (!state.activeRoomId) return;
  const list = document.getElementById('members-list')!;
  document.getElementById('modal-members')!.classList.remove('hidden');
  try {
    const room = getClient().getRoom(state.activeRoomId);
    const members = room ? room.getMembers().filter(m => m.membership === 'join') : [];
    if (members.length === 0) {
      list.innerHTML = '<div style="color:var(--text-dim);font-size:13px;">No members found.</div>';
      return;
    }
    list.innerHTML = members.map(m => `
      <div style="display:flex;flex-direction:column;padding:8px 0;border-bottom:1px solid var(--border);">
        <span style="font-weight:600;color:var(--text-bright);font-size:13px;">${escHtml(m.name ?? localpart(m.userId))}</span>
        <span style="font-size:11px;color:var(--text-dim);">${escHtml(m.userId)}</span>
      </div>`).join('');
  } catch (err) {
    list.innerHTML = `<div style="color:var(--danger);font-size:13px;">${escHtml((err as Error).message)}</div>`;
  }
}

document.getElementById('members-close')!.addEventListener('click', () => {
  document.getElementById('modal-members')!.classList.add('hidden');
});

// ---------------------------------------------------------------------------
// Pinned messages modal
// ---------------------------------------------------------------------------

document.getElementById('pinned-close')!.addEventListener('click', () => {
  document.getElementById('modal-pinned')!.classList.add('hidden');
});

// ---------------------------------------------------------------------------
// Nickname modal (per-room)
// ---------------------------------------------------------------------------

function openNicknameModal(): void {
  if (!state.activeRoomId || !state.currentUserId) return;
  document.getElementById('nickname-room-id')!.textContent = state.activeRoomId;
  const input = document.getElementById('nickname-input') as HTMLInputElement;
  // Prefer the per-room display name from Matrix state over the global display name.
  const room = hasClient() ? getClient().getRoom(state.activeRoomId) : null;
  const memberEvent = room?.currentState.getStateEvents('m.room.member', state.currentUserId);
  const roomNick = (memberEvent?.getContent() as { displayname?: string } | undefined)?.displayname;
  input.value = roomNick ?? state.displayName ?? localpart(state.currentUserId);
  const colorInput = document.getElementById('nickname-color') as HTMLInputElement;
  colorInput.value = getRoomNameColor(state.activeRoomId, state.currentUserId) ?? DEFAULT_NAME_COLOR;
  document.getElementById('modal-nickname')!.classList.remove('hidden');
  input.focus();
}

document.getElementById('nickname-color-reset')!.addEventListener('click', () => {
  (document.getElementById('nickname-color') as HTMLInputElement).value = '#4dabf7';
});

document.getElementById('nickname-cancel')!.addEventListener('click', () => {
  document.getElementById('modal-nickname')!.classList.add('hidden');
});
document.getElementById('nickname-confirm')!.addEventListener('click', async () => {
  if (!state.activeRoomId || !state.currentUserId) return;
  const name = (document.getElementById('nickname-input') as HTMLInputElement).value.trim();
  if (!name) { toast('Nickname cannot be empty.', 'error'); return; }
  if (name.length > 64) { toast('Nickname must be 64 characters or fewer.', 'error'); return; }
  const chosenColor = (document.getElementById('nickname-color') as HTMLInputElement).value;
  const color = chosenColor !== DEFAULT_NAME_COLOR ? chosenColor : null;
  const btn = document.getElementById('nickname-confirm') as HTMLButtonElement;
  btn.disabled = true;
  try {
    const client = getClient();
    const room = client.getRoom(state.activeRoomId);
    const memberEvent = room?.currentState.getStateEvents('m.room.member', state.currentUserId);
    const existing = memberEvent ? memberEvent.getContent() : { membership: 'join' };
    await client.sendStateEvent(state.activeRoomId, 'm.room.member', { ...existing, displayname: name }, state.currentUserId);
    await client.sendStateEvent(state.activeRoomId, NAME_COLOR_EVENT, color ? { color } : {}, state.currentUserId);
    setKnownDisplayName(state.currentUserId, name);
    setKnownNameColor(state.currentUserId, color);
    document.getElementById('modal-nickname')!.classList.add('hidden');
    toast('Nickname updated for this room.', 'success');
    renderWithPagination(state.activeRoomId, false);
  } catch (err) {
    toast('Failed to set nickname: ' + (err as Error).message, 'error');
  } finally {
    btn.disabled = false;
  }
});

// ---------------------------------------------------------------------------
// Settings modal
// ---------------------------------------------------------------------------

document.getElementById('settings-btn')!.addEventListener('click', () => {
  setToggle('party-toggle', settings.partyMode);
  setToggle('autocorrect-speech-toggle', settings.autocorrectSpeech);
  setToggle('autocorrect-typed-toggle', settings.autocorrectTyped);
  setToggle('emojify-toggle', settings.emojify);
  setToggle('decorate-toggle', settings.decorate);
  updateThemeBtns();
  document.getElementById('settings-user-id')!.textContent = state.currentUserId ?? '';
  document.getElementById('modal-settings')!.classList.remove('hidden');
});
document.getElementById('settings-close')!.addEventListener('click', () => {
  document.getElementById('modal-settings')!.classList.add('hidden');
});
document.getElementById('theme-dark-btn')!.addEventListener('click', () => {
  settings.theme = 'dark'; applyTheme(); saveSettings(); updateThemeBtns();
});
document.getElementById('theme-light-btn')!.addEventListener('click', () => {
  settings.theme = 'light'; applyTheme(); saveSettings(); updateThemeBtns();
});
document.getElementById('party-toggle')!.addEventListener('click', () => {
  settings.partyMode = !settings.partyMode;
  setToggle('party-toggle', settings.partyMode);
  applyPartyMode(); saveSettings();
});
document.getElementById('autocorrect-speech-toggle')!.addEventListener('click', () => {
  settings.autocorrectSpeech = !settings.autocorrectSpeech;
  setToggle('autocorrect-speech-toggle', settings.autocorrectSpeech);
  saveSettings();
});
document.getElementById('autocorrect-typed-toggle')!.addEventListener('click', () => {
  settings.autocorrectTyped = !settings.autocorrectTyped;
  setToggle('autocorrect-typed-toggle', settings.autocorrectTyped);
  saveSettings();
});
document.getElementById('emojify-toggle')!.addEventListener('click', () => {
  settings.emojify = !settings.emojify;
  setToggle('emojify-toggle', settings.emojify);
  saveSettings();
});
document.getElementById('decorate-toggle')!.addEventListener('click', () => {
  settings.decorate = !settings.decorate;
  setToggle('decorate-toggle', settings.decorate);
  saveSettings();
});

// ---------------------------------------------------------------------------
// Auth wiring
// ---------------------------------------------------------------------------

let authMode: 'login' | 'register' = 'login';

document.getElementById('tab-login')!.addEventListener('click', () => {
  authMode = 'login';
  setAuthTab('login');
});
document.getElementById('tab-register')!.addEventListener('click', () => {
  authMode = 'register';
  setAuthTab('register');
});

document.getElementById('login-btn')!.addEventListener('click', async () => {
  const user = (document.getElementById('login-user') as HTMLInputElement).value.trim();
  const pass = (document.getElementById('login-pass') as HTMLInputElement).value;
  if (!user || !pass) { toast('Username and password required.', 'error'); return; }
  const btn = document.getElementById('login-btn') as HTMLButtonElement;
  btn.disabled = true;
  btn.textContent = authMode === 'login' ? 'Signing in…' : 'Registering…';
  try {
    const { userId, accessToken, deviceId } = authMode === 'register'
      ? await doRegister(user, pass)
      : await doLogin(user, pass);

    state.currentUserId = userId;

    await initClient(
      userId,
      accessToken,
      deviceId,
      (rooms) => {
        renderRoomList(rooms, state.activeRoomId, openRoom);
        if (state.activeRoomId && !rooms.some(r => r.roomId === state.activeRoomId)) {
          if (rooms.length > 0) {
            void openRoom(rooms[0]);
          } else {
            state.activeRoomId = null;
            document.getElementById('main-area')!.innerHTML = `
              <div class="no-room">
                <div>Select a room from the sidebar</div>
                <div class="hint">or create / join one</div>
              </div>`;
          }
        }
      },
      (roomId, events) => mergeIncomingMessages(roomId, events),
      (names) => updateTypingIndicator(names),
      (roomId) => refreshRoomMessages(roomId),
      (roomId) => handleMemberUpdate(roomId),
    );

    // Fetch display name
    try {
      const profile = await getClient().getProfileInfo(userId);
      state.displayName = profile.displayname ?? localpart(userId);
    } catch {
      state.displayName = localpart(userId);
    }
    setKnownDisplayName(userId, state.displayName!);

    showApp();
    updateHeaderName();
    // Room list will be populated when SDK sync fires ClientEvent.Sync with 'PREPARED'
  } catch (err) {
    toast((err as Error).message, 'error');
  } finally {
    btn.disabled = false;
    btn.textContent = authMode === 'login' ? 'Sign in' : 'Register';
  }
});

document.getElementById('login-pass')!.addEventListener('keydown', e => {
  if (e.key === 'Enter') (document.getElementById('login-btn') as HTMLButtonElement).click();
});

document.getElementById('logout-btn')!.addEventListener('click', async () => {
  if (mediaRecorder && mediaRecorder.state === 'recording') { mediaRecorder.stop(); }
  if (mediaStream) { mediaStream.getTracks().forEach(t => t.stop()); mediaStream = null; }
  if (state.typingTimer !== null) { clearTimeout(state.typingTimer); state.typingTimer = null; }
  if (hasClient()) {
    try { await getClient().logout(true); } catch { /* ignore */ }
  }
  await destroyClient();
  mediaBlobCache.forEach(url => URL.revokeObjectURL(url));
  mediaBlobCache.clear();
  state.currentUserId = null;
  state.displayName = null;
  state.activeRoomId = null;
  setAuthTab('login');
  showLogin();
});

// ---------------------------------------------------------------------------
// Modal backdrop click to close
// ---------------------------------------------------------------------------

document.querySelectorAll<HTMLElement>('.modal-backdrop').forEach(backdrop => {
  backdrop.addEventListener('click', e => {
    if (e.target === backdrop) backdrop.classList.add('hidden');
  });
});

document.addEventListener('keydown', e => {
  if (e.key !== 'Escape') return;
  document.querySelectorAll<HTMLElement>('.modal-backdrop:not(.hidden)').forEach(m => m.classList.add('hidden'));
  document.getElementById('room-settings-dropdown')?.classList.add('hidden');
  if (searchActive) handleSearchToggle();
});
