/**
 * Matrix Client-Server API layer.
 * All functions here are pure HTTP — no DOM access, no rendering.
 */

import { MATRIX_API, DEFAULT_MESSAGE_LIMIT, POWER_LEVEL_MODERATOR } from './config.js';
import { state } from './state.js';

/** @returns {string} */
export function nextTxn() { return `txn${state.txnCounter++}`; }

/**
 * Core HTTP helper for all Matrix Client-Server API requests.
 * @param {string} method
 * @param {string} path  — relative to the Matrix API base (e.g. '/login')
 * @param {object} [body]
 * @param {Record<string, string>} [params]  — URL query parameters
 * @returns {Promise<any>}
 */
export async function matrixFetch(method, path, body, params) {
  const url = new URL(MATRIX_API + path, location.origin);
  if (params) Object.entries(params).forEach(([k, v]) => url.searchParams.set(k, v));
  const headers = { 'Content-Type': 'application/json' };
  if (state.accessToken) headers['Authorization'] = `Bearer ${state.accessToken}`;
  const res = await fetch(url, {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });
  const json = await res.json();
  if (!res.ok) throw new Error(`${res.status} ${json.errcode ?? 'ERROR'}: ${json.error ?? JSON.stringify(json)}`);
  return json;
}

// ---------------------------------------------------------------------------
// Auth  (mapping #1, #2)
// ---------------------------------------------------------------------------

/**
 * @param {string} username
 * @param {string} password
 * @returns {Promise<void>}
 */
export async function login(username, password) {
  const res = await matrixFetch('POST', '/login', {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: username },
    password,
  });
  state.accessToken = res.access_token;
  state.currentUserId = res.user_id;
}

/**
 * Matrix registration uses UIAA: the first POST returns 401 with available flows
 * and a session token. We complete the dummy stage and POST again with that token.
 * Some servers skip UIAA and return 200 on the first call — handled by the try/catch.
 * @param {string} username
 * @param {string} password
 * @returns {Promise<void>}
 */
export async function register(username, password) {
  const body = { username, password, kind: 'user' };
  let session;
  try {
    await matrixFetch('POST', '/register', body);
  } catch (err) {
    if (!err.message.startsWith('401 ')) throw err;
    // Re-fetch raw to read the session token from the 401 body.
    const raw = await fetch(MATRIX_API + '/register', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    session = (await raw.json()).session;
  }
  const res = await matrixFetch('POST', '/register', { ...body, auth: { type: 'm.login.dummy', session } });
  state.accessToken = res.access_token;
  state.currentUserId = res.user_id;
}

/**
 * Invalidates the session server-side and resets client state.
 * Does NOT touch the DOM — caller handles screen transition.
 * @returns {Promise<void>}
 */
export async function apiLogout() {
  try { await matrixFetch('POST', '/logout', {}); } catch {}
  state.accessToken = null;
  state.currentUserId = null;
  state.activeRoomId = null;
  state.rooms = [];
  state.lastEventPerRoom = {};
}

// ---------------------------------------------------------------------------
// Rooms  (mapping #6, #7, join prerequisite)
// ---------------------------------------------------------------------------

/**
 * Fetches joined room IDs then resolves each room's display name.
 * Stores the result in state.rooms and returns it.
 * @returns {Promise<{roomId: string, name: string}[]>}
 */
export async function fetchRooms() {
  const res = await matrixFetch('GET', '/joined_rooms');
  const result = [];
  for (const roomId of res.joined_rooms ?? []) {
    let name = roomId;
    try {
      const ev = await matrixFetch('GET', `/rooms/${encodeURIComponent(roomId)}/state/m.room.name`);
      name = ev.name ?? roomId;
    } catch {}
    result.push({ roomId, name });
  }
  state.rooms = result;
  return result;
}

/**
 * @param {string} name
 * @param {'public'|'private'} visibility
 * @returns {Promise<string>} room ID
 */
export async function createRoom(name, visibility) {
  const res = await matrixFetch('POST', '/createRoom', {
    name, visibility,
    preset: visibility === 'public' ? 'public_chat' : 'private_chat',
  });
  return res.room_id;
}

/** @param {string} roomId */
export async function joinRoom(roomId) {
  await matrixFetch('POST', `/join/${encodeURIComponent(roomId)}`, {});
}

// ---------------------------------------------------------------------------
// Messages  (mapping #10, #11)
// ---------------------------------------------------------------------------

/**
 * @param {string} roomId
 * @param {number} [limit]
 * @returns {Promise<any[]>}  events in oldest-to-newest order
 */
export async function getMessages(roomId, limit = DEFAULT_MESSAGE_LIMIT) {
  const res = await matrixFetch('GET', `/rooms/${encodeURIComponent(roomId)}/messages`, undefined, {
    dir: 'b', limit: String(limit),
  });
  const msgs = (res.chunk ?? []).filter(e => e.type === 'm.room.message');
  // chunk[0] is the newest event when dir=b — record it for read receipts.
  if (msgs.length > 0) state.lastEventPerRoom[roomId] = msgs[0].event_id;
  return msgs.reverse();
}

/**
 * @param {string} roomId
 * @param {string} content
 * @returns {Promise<string>} event ID of the sent message
 */
export async function postMessage(roomId, content) {
  const txnId = nextTxn();
  const res = await matrixFetch(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
    { msgtype: 'm.text', body: content },
  );
  state.lastEventPerRoom[roomId] = res.event_id;
  return res.event_id;
}

// ---------------------------------------------------------------------------
// Permissions  (mapping #14, #15, #18)
// ---------------------------------------------------------------------------

/** @param {string} roomId */
export async function getPowerLevels(roomId) {
  return matrixFetch('GET', `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`);
}

/** @param {string} roomId */
export async function getJoinRules(roomId) {
  return matrixFetch('GET', `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`);
}

/**
 * Sets defaultCanRead (join_rule) and defaultCanPost (users_default power level).
 * events_default is fixed at POWER_LEVEL_MODERATOR so deny overrides (level 0)
 * are always below the send threshold regardless of users_default.
 * @param {string} roomId
 * @param {boolean} canRead
 * @param {boolean} canPost
 */
export async function setPermissions(roomId, canRead, canPost) {
  const pl = await getPowerLevels(roomId);
  await matrixFetch('PUT', `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`, {
    ...pl,
    events_default: POWER_LEVEL_MODERATOR,
    users_default: canPost ? POWER_LEVEL_MODERATOR : 0,
  });
  await matrixFetch('PUT', `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`, {
    join_rule: canRead ? 'public' : 'invite',
  });
}

/**
 * Sets a per-user power level override.
 * allow → POWER_LEVEL_MODERATOR (meets send threshold)
 * deny  → 0 (always below threshold)
 * null  → remove entry (user reverts to users_default)
 * @param {string} roomId
 * @param {string} userId
 * @param {boolean|null} canPost
 */
export async function setUserPowerLevel(roomId, userId, canPost) {
  const pl = await getPowerLevels(roomId);
  const users = { ...(pl.users ?? {}) };
  if (canPost === null) {
    delete users[userId];
  } else {
    users[userId] = canPost ? POWER_LEVEL_MODERATOR : 0;
  }
  await matrixFetch('PUT', `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`, { ...pl, users });
}

// ---------------------------------------------------------------------------
// Active thread / read markers  (~mapping #22)
// ---------------------------------------------------------------------------

/**
 * Sets the active thread client-side and signals it server-side via a read receipt
 * and read_markers — the closest Matrix proxy for PUT /session/active-thread.
 * If no event ID is cached for the room, fetches one message first.
 * @param {string} roomId
 */
export async function setActiveThread(roomId) {
  state.activeRoomId = roomId;
  if (!state.lastEventPerRoom[roomId]) {
    try { await getMessages(roomId, 1); } catch {}
  }
  const eventId = state.lastEventPerRoom[roomId];
  if (!eventId) return;
  try {
    await matrixFetch('POST', `/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`, {});
  } catch {}
  try {
    await matrixFetch('POST', `/rooms/${encodeURIComponent(roomId)}/read_markers`, {
      'm.fully_read': eventId, 'm.read': eventId,
    });
  } catch {}
}
