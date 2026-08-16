#!/usr/bin/env ts-node
/**
 * Matrix Chat Client
 *
 * A CLI client that communicates with a Matrix homeserver to implement the
 * chat features described in SERVER-API.md via the Matrix Client-Server API.
 *
 * Six functional areas are supported:
 *  1. Seeing messages in an existing thread (room)
 *  2. Posting a message in an existing thread
 *  3. Starting a new thread
 *  4. Setting read and post permissions on a thread
 *  5. Switching which existing thread is being viewed
 *  6. Getting a summary of the active thread
 */

import * as readline from 'readline';
import Anthropic from '@anthropic-ai/sdk';

// ---------------------------------------------------------------------------
// Configuration
// ---------------------------------------------------------------------------

const SERVER_URL = process.env.MATRIX_SERVER_URL ?? 'http://localhost:8011';
const API_BASE = `${SERVER_URL}/_matrix/client/v3`;

// Anthropic client — only used for summary generation if API key is set.
const anthropic = process.env.ANTHROPIC_API_KEY
  ? new Anthropic({ apiKey: process.env.ANTHROPIC_API_KEY })
  : null;

// Custom state event type used to cache AI summaries — no Matrix native equivalent.
const SUMMARY_EVENT_TYPE = 'com.example.summary';

// ---------------------------------------------------------------------------
// Types
// ---------------------------------------------------------------------------

interface MatrixLoginResponse {
  access_token: string;
  user_id: string;
  device_id: string;
}

interface MatrixRoom {
  roomId: string;
  name: string;
}

interface MatrixEvent {
  event_id: string;
  type: string;
  sender: string;
  origin_server_ts: number;
  content: Record<string, unknown>;
  unsigned?: { age?: number };
}

interface MatrixMessagesResponse {
  start: string;
  end?: string;
  chunk: MatrixEvent[];
}

interface MatrixPowerLevels {
  users?: Record<string, number>;
  users_default?: number;
  events_default?: number;
  state_default?: number;
  ban?: number;
  kick?: number;
  redact?: number;
  [key: string]: unknown;
}

interface MatrixJoinRules {
  join_rule: 'public' | 'invite' | 'knock' | 'restricted';
}

interface MatrixSummaryState {
  summary?: string;
  generated_at?: string;
}

// ---------------------------------------------------------------------------
// Client state
// ---------------------------------------------------------------------------

let accessToken: string | null = null;
let currentUserId: string | null = null;
// Active room tracked client-side — Matrix has no server-side equivalent.
let activeRoomId: string | null = null;
// Latest event ID seen per room, used when sending read receipts.
let lastEventPerRoom: Record<string, string> = {};
// Auto-incrementing txn ID for idempotent Matrix sends.
let txnCounter = Date.now();

// ---------------------------------------------------------------------------
// HTTP helper
// ---------------------------------------------------------------------------

function nextTxnId(): string {
  return `txn${txnCounter++}`;
}

async function matrixRequest<T>(
  method: string,
  path: string,
  body?: unknown,
  queryParams?: Record<string, string>,
): Promise<T> {
  const url = new URL(`${API_BASE}${path}`);
  if (queryParams) {
    for (const [k, v] of Object.entries(queryParams)) {
      url.searchParams.set(k, v);
    }
  }

  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  if (accessToken) headers['Authorization'] = `Bearer ${accessToken}`;

  const res = await fetch(url.toString(), {
    method,
    headers,
    body: body !== undefined ? JSON.stringify(body) : undefined,
  });

  const json = (await res.json()) as T;

  if (!res.ok) {
    const err = json as { errcode?: string; error?: string };
    throw new Error(`${res.status} ${err.errcode ?? 'ERROR'}: ${err.error ?? JSON.stringify(json)}`);
  }
  return json;
}

// ---------------------------------------------------------------------------
// Auth
// ---------------------------------------------------------------------------

/**
 * MAPPED: POST /login → POST /_matrix/client/v3/login  (mapping #1)
 */
async function login(username: string, password: string): Promise<void> {
  const res = await matrixRequest<MatrixLoginResponse>('POST', '/login', {
    type: 'm.login.password',
    identifier: { type: 'm.id.user', user: username },
    password,
  });
  accessToken = res.access_token;
  currentUserId = res.user_id;
  console.log(`\nLogged in as ${res.user_id}`);
}

/**
 * MAPPED: POST /logout → POST /_matrix/client/v3/logout  (mapping #2)
 */
async function logout(): Promise<void> {
  await matrixRequest('POST', '/logout', {});
  accessToken = null;
  currentUserId = null;
  activeRoomId = null;
  lastEventPerRoom = {};
  console.log('\nLogged out.');
}

// ---------------------------------------------------------------------------
// Threads (Rooms)
// ---------------------------------------------------------------------------

/**
 * MAPPED (partial): GET /threads → GET /_matrix/client/v3/joined_rooms  (mapping #6)
 * Returns only room IDs; names need a separate call per room.
 *
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.name
 *   The mapping notes the general /state endpoint (#8) but not this specific
 *   sub-path, which is what clients actually use to read a room's display name.
 */
async function listRooms(): Promise<MatrixRoom[]> {
  const res = await matrixRequest<{ joined_rooms: string[] }>('GET', '/joined_rooms');

  const rooms: MatrixRoom[] = [];
  for (const roomId of res.joined_rooms) {
    let name = roomId;
    try {
      const ev = await matrixRequest<{ name: string }>(
        'GET',
        `/rooms/${encodeURIComponent(roomId)}/state/m.room.name`,
      );
      name = ev.name ?? roomId;
    } catch {
      // No name state event — fall back to room ID.
    }
    rooms.push({ roomId, name });
  }
  return rooms;
}

/**
 * MAPPED (close): POST /threads → POST /_matrix/client/v3/createRoom  (mapping #7)
 */
async function createRoom(name: string, isPublic: boolean): Promise<string> {
  const res = await matrixRequest<{ room_id: string }>('POST', '/createRoom', {
    name,
    visibility: isPublic ? 'public' : 'private',
    preset: isPublic ? 'public_chat' : 'private_chat',
  });
  return res.room_id;
}

/**
 * MISSING FROM MAPPING: POST /_matrix/client/v3/join/{roomIdOrAlias}
 *
 * Our custom API has no join step — canRead implicitly grants access. In Matrix
 * a client must explicitly join a room before reading or posting. This has no
 * row in MATRIX-MAPPING.md because the mapping focused on logical equivalence;
 * the join prerequisite simply doesn't exist in the custom model.
 */
async function joinRoom(roomId: string): Promise<void> {
  await matrixRequest('POST', `/join/${encodeURIComponent(roomId)}`, {});
}

// ---------------------------------------------------------------------------
// Messages
// ---------------------------------------------------------------------------

/**
 * MAPPED (close): GET /threads/:threadId/messages
 *   → GET /_matrix/client/v3/rooms/{roomId}/messages  (mapping #10)
 *
 * Matrix paginates with opaque tokens and a dir parameter; the custom API uses
 * an ISO timestamp. We always fetch the most recent N messages (dir=b, no from)
 * and reverse them for oldest-to-newest display.
 *
 * paginationToken: an opaque Matrix pagination token (from a prior response's
 * `end` field), NOT an ISO timestamp. The mapping notes this difference but
 * the two models are not directly compatible.
 */
async function getMessages(
  roomId: string,
  limit: number = 50,
  paginationToken?: string,
): Promise<MatrixEvent[]> {
  const params: Record<string, string> = {
    dir: 'b',
    limit: String(limit),
  };
  // Only pass `from` when we have a real Matrix pagination token.
  if (paginationToken) params.from = paginationToken;

  const res = await matrixRequest<MatrixMessagesResponse>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/messages`,
    undefined,
    params,
  );

  // Filter to actual messages (excludes state events that may appear in chunk).
  const messages = res.chunk.filter((e) => e.type === 'm.room.message');

  // Record the newest event ID for read receipts (chunk[0] is newest with dir=b).
  if (messages.length > 0) {
    lastEventPerRoom[roomId] = messages[0].event_id;
  }

  // Reverse so display order is oldest-to-newest.
  return messages.reverse();
}

/**
 * MAPPED (close): POST /threads/:threadId/messages
 *   → PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}  (mapping #11)
 *
 * Matrix uses PUT + client-generated txn ID for idempotency; our API uses POST.
 * Matrix also requires msgtype (e.g. m.text); our API takes a plain string.
 */
async function postMessage(roomId: string, content: string): Promise<string> {
  const txnId = nextTxnId();
  const res = await matrixRequest<{ event_id: string }>(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/send/m.room.message/${txnId}`,
    { msgtype: 'm.text', body: content },
  );
  lastEventPerRoom[roomId] = res.event_id;
  return res.event_id;
}

// ---------------------------------------------------------------------------
// Permissions
// ---------------------------------------------------------------------------

/**
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels
 *
 * The mapping covers only the PUT side (#15-#19). However, Matrix requires the
 * entire power_levels event to be re-sent on every update — you cannot send a
 * partial diff. A GET is therefore mandatory before any PUT, but was omitted
 * from the mapping because it focused on logical equivalence not workflow.
 */
async function getPowerLevels(roomId: string): Promise<MatrixPowerLevels> {
  return matrixRequest<MatrixPowerLevels>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
  );
}

/**
 * MISSING FROM MAPPING: GET /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules
 *
 * Same gap as above — only the PUT side is mapped (#15).
 */
async function getJoinRules(roomId: string): Promise<MatrixJoinRules> {
  return matrixRequest<MatrixJoinRules>(
    'GET',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`,
  );
}

/**
 * MAPPED (partial): PUT /threads/:threadId/permissions
 *   → PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels  (mapping #15)
 *   + PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules     (mapping #15)
 *
 * defaultCanRead  maps to join_rule: public vs invite
 * defaultCanPost  maps to events_default: 0 (open) vs 50 (moderator-only)
 */
async function setPermissions(
  roomId: string,
  defaultCanRead: boolean,
  defaultCanPost: boolean,
): Promise<void> {
  // Must read before writing — power_levels is a replace-all state event.
  const currentPl = await getPowerLevels(roomId);

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
    { ...currentPl, events_default: defaultCanPost ? 0 : 50, users_default: 0 },
  );

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.join_rules`,
    { join_rule: defaultCanRead ? 'public' : 'invite' },
  );
}

/**
 * Per-user override — maps to the `users` map in m.room.power_levels  (mapping #18)
 * canPost=true  → level 0  (can post)
 * canPost=false → level 50 (read-only; level below events_default threshold)
 * canPost=null  → remove entry (revert to users_default)
 */
async function setUserPermission(
  roomId: string,
  userId: string,
  canPost: boolean | null,
): Promise<void> {
  const currentPl = await getPowerLevels(roomId);
  const users: Record<string, number> = { ...(currentPl.users ?? {}) };

  if (canPost === null) {
    delete users[userId];
  } else {
    users[userId] = canPost ? 0 : 50;
  }

  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/m.room.power_levels`,
    { ...currentPl, users },
  );
}

// ---------------------------------------------------------------------------
// Active Thread (Read Markers)
// ---------------------------------------------------------------------------

/**
 * MISSING FROM MAPPING — two endpoints:
 *
 *   POST /_matrix/client/v3/rooms/{roomId}/receipt/m.read/{eventId}
 *   POST /_matrix/client/v3/rooms/{roomId}/read_markers
 *
 * PUT /session/active-thread has no Matrix equivalent (mapping #22).
 * The best available proxy is sending a read receipt and setting read markers,
 * which tell the homeserver the user has read up to a given event. Neither
 * endpoint appears in MATRIX-MAPPING.md because the mapping concluded "no match"
 * and listed no approximation.
 *
 * If no event has been loaded for the room yet, this function fetches the
 * latest message first so there is something to mark as read.
 */
async function setActiveThread(roomId: string): Promise<void> {
  activeRoomId = roomId;

  // Ensure we have a recent event ID to mark as read.
  if (!lastEventPerRoom[roomId]) {
    try {
      await getMessages(roomId, 1);
    } catch {
      // Room may be empty or inaccessible — proceed without a receipt.
    }
  }

  const eventId = lastEventPerRoom[roomId];
  if (!eventId) {
    console.log('  (No events in room — active thread set client-side only.)');
    return;
  }

  try {
    await matrixRequest(
      'POST',
      `/rooms/${encodeURIComponent(roomId)}/receipt/m.read/${encodeURIComponent(eventId)}`,
      {},
    );
    console.log(`  Read receipt sent for event ${eventId}`);
  } catch (e) {
    console.warn(`  (Read receipt failed: ${(e as Error).message})`);
  }

  try {
    await matrixRequest(
      'POST',
      `/rooms/${encodeURIComponent(roomId)}/read_markers`,
      { 'm.fully_read': eventId, 'm.read': eventId },
    );
    console.log('  Read markers updated.');
  } catch (e) {
    console.warn(`  (Read markers failed: ${(e as Error).message})`);
  }
}

// ---------------------------------------------------------------------------
// Summary
// ---------------------------------------------------------------------------

/**
 * MISSING FROM MAPPING / NO NATIVE EQUIVALENT — two custom endpoints:
 *
 *   GET /_matrix/client/v3/rooms/{roomId}/state/com.example.summary
 *   PUT /_matrix/client/v3/rooms/{roomId}/state/com.example.summary
 *
 * POST /threads/:threadId/summary has no Matrix equivalent (mapping #20).
 * This client stores summaries as a custom room state event. Matrix's
 * extensible state event model allows arbitrary event types, so this works
 * on compliant servers even though it is not part of the spec.
 *
 * Summary text is generated client-side via the Anthropic SDK when
 * ANTHROPIC_API_KEY is set. Without it the raw transcript is returned instead.
 */
async function getCachedSummary(roomId: string): Promise<MatrixSummaryState | null> {
  try {
    return await matrixRequest<MatrixSummaryState>(
      'GET',
      `/rooms/${encodeURIComponent(roomId)}/state/${SUMMARY_EVENT_TYPE}`,
    );
  } catch {
    return null;
  }
}

async function storeSummary(roomId: string, summary: string): Promise<void> {
  await matrixRequest(
    'PUT',
    `/rooms/${encodeURIComponent(roomId)}/state/${SUMMARY_EVENT_TYPE}`,
    { summary, generated_at: new Date().toISOString() },
  );
}

async function generateSummary(roomId: string): Promise<string> {
  const messages = await getMessages(roomId, 100);

  if (messages.length === 0) {
    return 'No messages in this thread yet.';
  }

  const transcript = messages
    .map((m) => {
      const body = (m.content as { body?: string }).body ?? '';
      const ts = new Date(m.origin_server_ts).toISOString();
      return `[${ts}] ${m.sender}: ${body}`;
    })
    .join('\n');

  if (!anthropic) {
    return `=== Message History (set ANTHROPIC_API_KEY for an AI summary) ===\n\n${transcript}`;
  }

  const response = await anthropic.messages.create({
    model: 'claude-sonnet-4-6',
    max_tokens: 512,
    messages: [
      {
        role: 'user',
        content: `Summarise the following chat thread in a few concise sentences:\n\n${transcript}`,
      },
    ],
  });

  const block = response.content[0];
  return block.type === 'text' ? block.text : 'Summary generation produced no text.';
}

// ---------------------------------------------------------------------------
// CLI helpers
// ---------------------------------------------------------------------------

const rl = readline.createInterface({ input: process.stdin, output: process.stdout });

function ask(prompt: string): Promise<string> {
  return new Promise((resolve) => rl.question(prompt, resolve));
}

function header(title: string): void {
  const width = 60;
  const bar = '─'.repeat(width);
  const pad = Math.max(0, width - title.length);
  const lp = ' '.repeat(Math.floor(pad / 2));
  const rp = ' '.repeat(pad - Math.floor(pad / 2));
  console.log(`\n╭${bar}╮`);
  console.log(`│${lp}${title}${rp}│`);
  console.log(`╰${bar}╯`);
}

function printRoom(room: MatrixRoom, active: boolean): void {
  console.log(`  ${active ? '▶' : ' '} ${room.name}`);
  console.log(`      ${room.roomId}`);
}

function printMessage(event: MatrixEvent): void {
  const body = (event.content as { body?: string }).body ?? '<no body>';
  const ts = new Date(event.origin_server_ts).toLocaleString();
  const edited = (event.content as { 'm.new_content'?: unknown })['m.new_content']
    ? ' (edited)'
    : '';
  console.log(`  [${ts}] ${event.sender}${edited}`);
  console.log(`    ${body}`);
}

// ---------------------------------------------------------------------------
// Menu handlers
// ---------------------------------------------------------------------------

async function menuListRooms(): Promise<void> {
  header('Threads (Joined Rooms)');
  console.log('Fetching…');
  const rooms = await listRooms();
  if (rooms.length === 0) {
    console.log('  You are not in any rooms. Use option 8 to join one.');
    return;
  }
  console.log(`\n  ${rooms.length} room(s):\n`);
  for (const room of rooms) printRoom(room, room.roomId === activeRoomId);
}

async function menuViewMessages(): Promise<void> {
  header('View Messages');

  const defaultRoom = activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  const limitStr = (await ask('Max messages [50]: ')).trim();
  const limit = parseInt(limitStr, 10) || 50;

  // Auto-join: Matrix requires membership before reading the timeline.
  try {
    await joinRoom(roomId);
  } catch {
    // Already joined or public room — ignore the error and proceed.
  }

  console.log(`\nFetching up to ${limit} messages…`);
  const messages = await getMessages(roomId, limit);
  if (messages.length === 0) {
    console.log('  No messages found.');
    return;
  }
  console.log(`\n  ${messages.length} message(s):\n`);
  for (const msg of messages) printMessage(msg);
}

async function menuPostMessage(): Promise<void> {
  header('Post Message');

  const defaultRoom = activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  const content = (await ask('Message: ')).trim();
  if (!content) { console.log('Empty message — aborted.'); return; }

  // Auto-join before posting if not already a member.
  try {
    await joinRoom(roomId);
  } catch {
    // Ignore — already a member.
  }

  const eventId = await postMessage(roomId, content);
  console.log(`\nSent. event_id: ${eventId}`);
}

async function menuCreateRoom(): Promise<void> {
  header('Create New Thread (Room)');

  const name = (await ask('Thread name: ')).trim();
  if (!name) { console.log('Name required.'); return; }

  const pubAnswer = (await ask('Public (anyone can read/join)? [Y/n]: ')).trim();
  const isPublic = !pubAnswer.toLowerCase().startsWith('n');

  const roomId = await createRoom(name, isPublic);
  console.log(`\nCreated: ${roomId}`);
  console.log(`Name   : ${name}`);
  console.log(`Access : ${isPublic ? 'public' : 'invite-only'}`);
}

async function menuSetPermissions(): Promise<void> {
  header('Thread Permissions');

  const defaultRoom = activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  // Show current state so the user can make an informed choice.
  console.log('\nFetching current permissions…');
  try {
    const [pl, jr] = await Promise.all([
      getPowerLevels(roomId),
      getJoinRules(roomId),
    ]);
    const canReadNow = jr.join_rule === 'public';
    const canPostNow = (pl.events_default ?? 0) === 0;
    console.log(`  Current: defaultCanRead=${canReadNow}  defaultCanPost=${canPostNow}`);
    if (pl.users && Object.keys(pl.users).length > 0) {
      console.log('  Per-user overrides:');
      for (const [uid, level] of Object.entries(pl.users)) {
        console.log(`    ${uid}: level ${level} (${level >= 50 ? 'read-only' : 'can post'})`);
      }
    }
  } catch (e) {
    console.warn(`  (Could not read current state: ${(e as Error).message})`);
  }

  const readAnswer = (await ask('\nDefault can read? [Y/n]: ')).trim();
  const defaultCanRead = !readAnswer.toLowerCase().startsWith('n');

  const postAnswer = (await ask('Default can post? [Y/n]: ')).trim();
  const defaultCanPost = !postAnswer.toLowerCase().startsWith('n');

  await setPermissions(roomId, defaultCanRead, defaultCanPost);
  console.log('\nDefault permissions updated.');
  console.log(`  join_rule      : ${defaultCanRead ? 'public' : 'invite'}`);
  console.log(`  events_default : ${defaultCanPost ? '0 (open)' : '50 (moderator-only)'}`);

  const overrideAnswer = (await ask('\nSet per-user override? [y/N]: ')).trim();
  if (overrideAnswer.toLowerCase().startsWith('y')) {
    const userId = (await ask('User ID (e.g. @bob:localhost): ')).trim();
    if (!userId) { console.log('No user ID.'); return; }
    const answer = (await ask('Allow post? [y / n / remove]: ')).trim().toLowerCase();
    const canPost = answer.startsWith('y') ? true : answer.startsWith('n') ? false : null;
    await setUserPermission(roomId, userId, canPost);
    console.log(
      `  Override for ${userId}: ${canPost === null ? 'removed (reverts to default)' : canPost ? 'can post' : 'read-only'}`,
    );
  }
}

async function menuSwitchActiveThread(): Promise<void> {
  header('Switch Active Thread');

  const roomId = (await ask('Room ID to activate (blank to deselect): ')).trim();

  if (!roomId) {
    activeRoomId = null;
    console.log('\nActive thread cleared.');
    console.log('(Client-side only — Matrix has no server-side active-thread concept.)');
    return;
  }

  // Attempt auto-join so we can send a read receipt.
  try {
    await joinRoom(roomId);
  } catch {
    // Already a member.
  }

  await setActiveThread(roomId);
  console.log(`\nActive thread: ${roomId}`);
  console.log('(Read receipt + read_markers sent as the closest Matrix proxy for active-thread.)');
}

async function menuGetSummary(): Promise<void> {
  header('Thread Summary');

  const defaultRoom = activeRoomId ?? '';
  const roomId = (await ask(`Room ID [${defaultRoom || 'required'}]: `)).trim() || defaultRoom;
  if (!roomId) { console.log('No room ID.'); return; }

  // Show cached summary if one exists.
  const cached = await getCachedSummary(roomId);
  if (cached?.summary) {
    console.log(`\n=== Cached summary (generated ${cached.generated_at ?? 'unknown'}) ===`);
    console.log(cached.summary);
    const regen = (await ask('\nRegenerate? [y/N]: ')).trim();
    if (!regen.toLowerCase().startsWith('y')) return;
  }

  console.log('\nGenerating…');
  const summary = await generateSummary(roomId);
  console.log('\n=== Summary ===');
  console.log(summary);

  if (anthropic) {
    const save = (await ask('\nStore as room state event? [Y/n]: ')).trim();
    if (!save.toLowerCase().startsWith('n')) {
      try {
        await storeSummary(roomId, summary);
        console.log(`Stored as ${SUMMARY_EVENT_TYPE} state event.`);
      } catch (e) {
        console.warn(`Could not store: ${(e as Error).message}`);
      }
    }
  }
}

async function menuJoinRoom(): Promise<void> {
  header('Join Room');
  const roomId = (await ask('Room ID or alias: ')).trim();
  if (!roomId) { console.log('No room ID.'); return; }
  await joinRoom(roomId);
  console.log(`\nJoined ${roomId}`);
}

// ---------------------------------------------------------------------------
// Main loop
// ---------------------------------------------------------------------------

async function mainMenu(): Promise<void> {
  console.log('\nMatrix Chat Client');
  console.log(`Server: ${SERVER_URL}`);
  if (!anthropic) {
    console.log('(Set ANTHROPIC_API_KEY to enable AI summaries)');
  }

  while (true) {
    header('Main Menu');
    console.log(`Server : ${SERVER_URL}`);

    if (currentUserId) {
      console.log(`User   : ${currentUserId}`);
      console.log(`Active : ${activeRoomId ?? '(none)'}`);
      console.log();
      console.log('  1. List threads');
      console.log('  2. View messages in a thread');
      console.log('  3. Post a message');
      console.log('  4. Create a new thread');
      console.log('  5. Set thread permissions');
      console.log('  6. Switch active thread');
      console.log('  7. Get thread summary');
      console.log('  8. Join a room');
      console.log('  9. Logout');
      console.log('  0. Exit');
    } else {
      console.log();
      console.log('  1. Login');
      console.log('  0. Exit');
    }

    const choice = (await ask('\nChoice: ')).trim();

    try {
      if (!currentUserId) {
        if (choice === '1') {
          const username = (await ask('Username: ')).trim();
          const password = await ask('Password: ');
          await login(username, password);
        } else if (choice === '0') {
          break;
        } else {
          console.log('Unknown option.');
        }
      } else {
        switch (choice) {
          case '1': await menuListRooms(); break;
          case '2': await menuViewMessages(); break;
          case '3': await menuPostMessage(); break;
          case '4': await menuCreateRoom(); break;
          case '5': await menuSetPermissions(); break;
          case '6': await menuSwitchActiveThread(); break;
          case '7': await menuGetSummary(); break;
          case '8': await menuJoinRoom(); break;
          case '9': await logout(); break;
          case '0': break;
          default: console.log('Unknown option.');
        }
        if (choice === '0') break;
      }
    } catch (e) {
      console.error(`\nError: ${(e as Error).message}`);
    }
  }

  rl.close();
  console.log('\nGoodbye.');
}

mainMenu();
