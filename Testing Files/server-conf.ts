#!/usr/bin/env npx tsx
/**
 * server-conf.ts
 * Matrix Server Conformance Suite — all servers (8008–8013)
 *
 * Sections from server-tests-reference.ts:
 *   E — Profile API (7 tests)
 *   F — Account Data (7 tests)
 *   G — Message Editing (6 tests)
 *   H — Room Membership (8 tests)
 *   I — Typing Notifications (6 tests)
 *   J — Server Capabilities (6 tests)
 *
 * Each test is cancelled after 20 seconds.
 *
 * Usage: npx tsx server-conf.ts
 * Requires: Node 18+ (built-in fetch)
 */

// ============================================================================
// CONFIGURATION
// ============================================================================

const SERVER_URLS: string[] = [
  "http://1970-kf-vm1.cs.brown.edu:8008",
  "http://1970-kf-vm1.cs.brown.edu:8009",
  "http://1970-kf-vm1.cs.brown.edu:8010",
  "http://1970-kf-vm1.cs.brown.edu:8011",
  "http://1970-kf-vm1.cs.brown.edu:8012",
  "http://1970-kf-vm1.cs.brown.edu:8013",
];

const TEST_TIMEOUT_MS = 20000;

const RUN_ID = Date.now().toString(36);
const USER_A = { username: `conf_usera_${RUN_ID}`, password: "passwordA123!" };
const USER_B = { username: `conf_userb_${RUN_ID}`, password: "passwordB123!" };
const USER_C = { username: `conf_userc_${RUN_ID}`, password: "passwordC123!" };

// ============================================================================
// TYPES
// ============================================================================

interface TestResult {
  id: string;
  name: string;
  passed: boolean;
  message: string;
}

interface ServerState {
  baseUrl: string;
  tokenA: string;
  tokenB: string;
  tokenC: string;
  userIdA: string;
  userIdB: string;
  userIdC: string;
  room1Id: string;
}

// ============================================================================
// HTTP HELPERS
// ============================================================================

let txnCounter = 0;
function nextTxnId(): string {
  return `txn_${Date.now()}_${txnCounter++}`;
}

async function req(
  baseUrl: string,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {}
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;

  await new Promise(r => setTimeout(r, 300));

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(`${baseUrl}${path}`, {
      method,
      headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });

    let body: unknown;
    try { body = await response.json(); } catch { body = {}; }

    if (response.status !== 429) return { status: response.status, body };

    const suggested = (body as any)?.retry_after_ms ?? (1000 * 2 ** attempt);
    const retryMs = Math.min(suggested, 10000);
    console.log(`    [429 rate limit — waiting ${retryMs}ms before retry ${attempt + 1}/2]`);
    await new Promise(r => setTimeout(r, retryMs));
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method,
    headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let body: unknown;
  try { body = await response.json(); } catch { body = {}; }
  return { status: response.status, body };
}

function enc(s: string): string {
  return encodeURIComponent(s);
}

// ============================================================================
// TEST RUNNER (with per-test 20s timeout)
// ============================================================================

class TestRunner {
  private results: TestResult[] = [];

  async test(id: string, name: string, fn: () => Promise<void>): Promise<void> {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error(`Test timed out after ${TEST_TIMEOUT_MS / 1000}s`)), TEST_TIMEOUT_MS)
    );
    try {
      await Promise.race([fn(), timeout]);
      this.results.push({ id, name, passed: true, message: "OK" });
      console.log(`  PASS ${id}: ${name}`);
    } catch (err) {
      const message = err instanceof Error ? err.message : String(err);
      this.results.push({ id, name, passed: false, message });
      console.log(`  FAIL ${id}: ${name}`);
      console.log(`       -> ${message}`);
    }
    await new Promise(r => setTimeout(r, 300));
  }

  ok(condition: boolean, message: string): void {
    if (!condition) throw new Error(message);
  }

  status(actual: number, expected: number, ctx: string): void {
    if (actual !== expected) throw new Error(`${ctx}: expected HTTP ${expected}, got ${actual}`);
  }

  errcode(body: unknown, expected: string, ctx: string): void {
    const code = (body as any).errcode;
    if (code !== expected) throw new Error(`${ctx}: expected errcode ${expected}, got ${JSON.stringify(code)}`);
  }

  summary() {
    const passed = this.results.filter(r => r.passed).length;
    const failed = this.results.filter(r => !r.passed).length;
    return { passed, failed, results: this.results };
  }
}

// ============================================================================
// SETUP
// ============================================================================

async function setup(baseUrl: string): Promise<ServerState> {
  console.log("\n--- Setup ---");

  async function register(username: string, password: string) {
    const r = await req(baseUrl, "POST", "/_matrix/client/v3/register", {
      body: { username, password, auth: { type: "m.login.dummy" } },
    });
    if (r.status !== 200) throw new Error(`Register ${username} failed: ${JSON.stringify(r.body)}`);
    return { token: (r.body as any).access_token as string, userId: (r.body as any).user_id as string };
  }

  const a = await register(USER_A.username, USER_A.password);
  const b = await register(USER_B.username, USER_B.password);
  const c = await register(USER_C.username, USER_C.password);

  const createRoom = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom", {
    token: a.token,
    body: { name: "Conf Room 1", preset: "public_chat" },
  });
  if (createRoom.status !== 200) throw new Error(`Create room failed: ${JSON.stringify(createRoom.body)}`);
  const room1Id = (createRoom.body as any).room_id as string;

  for (const [token, name] of [[b.token, "B"], [c.token, "C"]] as const) {
    const j = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token });
    if (j.status !== 200) throw new Error(`User ${name} join failed: ${JSON.stringify(j.body)}`);
  }

  console.log(`  Room 1: ${room1Id}`);
  console.log(`  User A: ${a.userId} | User B: ${b.userId} | User C: ${c.userId}`);

  return {
    baseUrl,
    tokenA: a.token, tokenB: b.token, tokenC: c.token,
    userIdA: a.userId, userIdB: b.userId, userIdC: c.userId,
    room1Id,
  };
}

/* ============================================================================
   SECTION E–J: original conformance tests (commented out)
   ============================================================================

async function sectionProfile(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, userIdA, userIdB, room1Id } = state;

  await r.test("E.1", "GET /profile/{userId} returns an object (200)", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/profile/${enc(userIdA)}`, { token: tokenA });
    r.status(res.status, 200, "E.1");
    r.ok(typeof res.body === "object" && res.body !== null, "body is not an object");
  });

  await r.test("E.2", "PUT /profile/{userId}/displayname sets display name", async () => {
    const displayname = `UserA_Display_${RUN_ID}`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    r.status(res.status, 200, "E.2");
  });

  await r.test("E.3", "GET /profile/{userId}/displayname returns the set display name", async () => {
    const displayname = `UserA_Display_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`, { token: tokenA });
    r.status(res.status, 200, "E.3");
    r.ok((res.body as any).displayname === displayname,
      `displayname is "${(res.body as any).displayname}", expected "${displayname}"`);
  });

  await r.test("E.4", "GET /profile/{userId} includes displayname after it is set", async () => {
    const displayname = `UserA_Full_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/profile/${enc(userIdA)}`, { token: tokenA });
    r.status(res.status, 200, "E.4");
    r.ok((res.body as any).displayname === displayname,
      `GET /profile did not reflect updated displayname: got "${(res.body as any).displayname}"`);
  });

  await r.test("E.5", "Another user can GET a user's profile without auth (200 or 401)", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/profile/${enc(userIdA)}`);
    r.ok(res.status === 200 || res.status === 401,
      `Expected 200 (public) or 401 (auth required), got ${res.status}`);
  });

  await r.test("E.6", "User cannot set another user's displayname (403 or 401)", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenB, body: { displayname: "stolen name" } });
    r.ok(res.status === 403 || res.status === 401,
      `Expected 403 or 401 when User B sets User A's displayname, got ${res.status}`);
  });

  await r.test("E.7", "Updated displayname is reflected in m.room.member state event", async () => {
    const displayname = `UserA_Member_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdA)}`,
      { token: tokenA });
    r.status(res.status, 200, "E.7");
    r.ok((res.body as any).displayname === displayname,
      `m.room.member does not reflect updated displayname: got "${(res.body as any).displayname}"`);
  });
}

// ============================================================================
// SECTION F: Account Data
// ============================================================================

async function sectionAccountData(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, userIdA, userIdB, room1Id } = state;

  await r.test("F.1", "PUT global account data returns 200", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.global`,
      { token: tokenA, body: { value: `global_${RUN_ID}` } });
    r.status(res.status, 200, "F.1");
  });

  await r.test("F.2", "GET global account data returns what was PUT", async () => {
    const value = `global_read_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.read`,
      { token: tokenA, body: { value } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.read`,
      { token: tokenA });
    r.status(res.status, 200, "F.2");
    r.ok((res.body as any).value === value,
      `account_data value is "${(res.body as any).value}", expected "${value}"`);
  });

  await r.test("F.3", "PUT per-room account data returns 200", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/rooms/${enc(room1Id)}/account_data/m.test.room`,
      { token: tokenA, body: { value: `room_${RUN_ID}` } });
    r.status(res.status, 200, "F.3");
  });

  await r.test("F.4", "GET per-room account data returns what was PUT", async () => {
    const value = `room_read_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/rooms/${enc(room1Id)}/account_data/m.test.roomread`,
      { token: tokenA, body: { value } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/user/${enc(userIdA)}/rooms/${enc(room1Id)}/account_data/m.test.roomread`,
      { token: tokenA });
    r.status(res.status, 200, "F.4");
    r.ok((res.body as any).value === value,
      `per-room account_data value is "${(res.body as any).value}", expected "${value}"`);
  });

  await r.test("F.5", "Global account data appears in /sync response", async () => {
    const key = `m.test.sync_${RUN_ID}`;
    const value = `sync_check_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/${key}`,
      { token: tokenA, body: { value } });
    const syncRes = await req(baseUrl, "GET", "/_matrix/client/v3/sync?timeout=0", { token: tokenA });
    r.status(syncRes.status, 200, "F.5 sync");
    const events = (syncRes.body as any).account_data?.events ?? [];
    const found = events.find((e: any) => e.type === key);
    r.ok(!!found, `Account data key "${key}" not found in sync account_data.events`);
    r.ok(found?.content?.value === value,
      `Account data in sync has wrong value: "${found?.content?.value}"`);
  });

  await r.test("C.F1", "User cannot read another user's account data (403 or 401)", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.private`,
      { token: tokenA, body: { secret: "private" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.private`,
      { token: tokenB });
    r.ok(res.status === 403 || res.status === 401,
      `Expected 403 or 401 when User B reads User A's account data, got ${res.status}`);
  });

  await r.test("C.F2", "PUT account data without auth returns 401", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/user/${enc(userIdA)}/account_data/m.test.noauth`,
      { body: { value: "x" } });
    r.status(res.status, 401, "C.F2");
  });
}

// ============================================================================
// SECTION G: Message Editing (m.replace relations)
// ============================================================================

async function sectionEditing(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, room1Id } = state;

  let origEventId = "";
  let editEventId = "";

  await r.test("G.1", "Sending an m.replace event returns 200 with event_id", async () => {
    const postRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "original message" } });
    r.status(postRes.status, 200, "G.1 post");
    origEventId = (postRes.body as any).event_id;

    const editRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      {
        token: tokenA,
        body: {
          msgtype: "m.text",
          body: "* edited message",
          "m.new_content": { msgtype: "m.text", body: "edited message" },
          "m.relates_to": { rel_type: "m.replace", event_id: origEventId },
        },
      });
    r.status(editRes.status, 200, "G.1 edit");
    editEventId = (editRes.body as any).event_id;
    r.ok(!!editEventId, "edit event_id missing");
  });

  await r.test("G.2", "Original event has unsigned.m.relations.m.replace after being edited", async () => {
    if (!origEventId) throw new Error("Skipping — origEventId not set (G.1 failed)");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(origEventId)}`, { token: tokenA });
    r.status(res.status, 200, "G.2");
    const relations = (res.body as any).unsigned?.["m.relations"]?.["m.replace"];
    r.ok(!!relations, `unsigned.m.relations.m.replace missing on original event`);
  });

  await r.test("G.3", "The m.replace relation points to the edit event", async () => {
    if (!origEventId || !editEventId) throw new Error("Skipping — origEventId or editEventId not set");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(origEventId)}`, { token: tokenA });
    r.status(res.status, 200, "G.3");
    const replace = (res.body as any).unsigned?.["m.relations"]?.["m.replace"];
    r.ok(replace?.event_id === editEventId,
      `m.replace event_id is "${replace?.event_id}", expected "${editEventId}"`);
  });

  await r.test("G.4", "Second edit supersedes the first in unsigned.m.relations", async () => {
    if (!origEventId) throw new Error("Skipping — origEventId not set (G.1 failed)");
    const edit2Res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      {
        token: tokenA,
        body: {
          msgtype: "m.text",
          body: "* second edit",
          "m.new_content": { msgtype: "m.text", body: "second edit" },
          "m.relates_to": { rel_type: "m.replace", event_id: origEventId },
        },
      });
    r.status(edit2Res.status, 200, "G.4 second edit");
    const edit2Id = (edit2Res.body as any).event_id;

    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(origEventId)}`, { token: tokenA });
    r.status(res.status, 200, "G.4 get original");
    const replace = (res.body as any).unsigned?.["m.relations"]?.["m.replace"];
    r.ok(replace?.event_id === edit2Id,
      `After second edit, m.replace still points to first edit "${replace?.event_id}" instead of "${edit2Id}"`);
  });

  await r.test("G.5", "Edit event is retrievable by event_id and has m.relates_to", async () => {
    if (!editEventId) throw new Error("Skipping — editEventId not set (G.1 failed)");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(editEventId)}`, { token: tokenA });
    r.status(res.status, 200, "G.5");
    const relatesTo = (res.body as any).content?.["m.relates_to"];
    r.ok(relatesTo?.rel_type === "m.replace",
      `Edit event m.relates_to.rel_type is "${relatesTo?.rel_type}", expected "m.replace"`);
    r.ok(relatesTo?.event_id === origEventId,
      `Edit event m.relates_to.event_id is "${relatesTo?.event_id}", expected "${origEventId}"`);
  });

  await r.test("G.6", "User B cannot supersede User A's edit (replace from wrong sender)", async () => {
    if (!origEventId) throw new Error("Skipping — origEventId not set (G.1 failed)");
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      {
        token: tokenB,
        body: {
          msgtype: "m.text",
          body: "* B tries to edit A's message",
          "m.new_content": { msgtype: "m.text", body: "B tries to edit A's message" },
          "m.relates_to": { rel_type: "m.replace", event_id: origEventId },
        },
      });
    r.ok(res.status === 200 || res.status === 403,
      `Expected 200 or 403 when B edits A's message, got ${res.status}`);
  });
}

// ============================================================================
// SECTION H: Room Membership
// ============================================================================

async function sectionMembership(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;

  let memberList: any[] = [];
  let joinedMap: any = {};

  await r.test("H.1", "GET /rooms/{roomId}/members returns 200 with chunk array", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/members`, { token: tokenA });
    r.status(res.status, 200, "H.1");
    r.ok(Array.isArray((res.body as any)?.chunk), `chunk is not an array: ${JSON.stringify(res.body)}`);
    memberList = (res.body as any).chunk ?? [];
  });

  await r.test("H.2", "Member list contains all 3 joined users", async () => {
    if (memberList.length === 0) throw new Error("Skipping — H.1 failed");
    const joinedIds = memberList
      .filter((e: any) => e.content?.membership === "join")
      .map((e: any) => e.state_key);
    r.ok(joinedIds.includes(userIdA), `userIdA (${userIdA}) not in member list`);
    r.ok(joinedIds.includes(userIdB), `userIdB (${userIdB}) not in member list`);
    r.ok(joinedIds.includes(userIdC), `userIdC (${userIdC}) not in member list`);
  });

  await r.test("H.3", "Member events have required fields (type, state_key, content.membership)", async () => {
    if (memberList.length === 0) throw new Error("Skipping — H.1 failed");
    for (const ev of memberList) {
      r.ok(ev.type === "m.room.member", `Event type "${ev.type}" is not m.room.member`);
      r.ok(typeof ev.state_key === "string", `state_key is not a string`);
      r.ok(typeof ev.content?.membership === "string", `membership field missing`);
    }
  });

  await r.test("H.4", "GET /rooms/{roomId}/joined_members returns 200 with joined_members map", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/joined_members`, { token: tokenA });
    r.status(res.status, 200, "H.4");
    r.ok(typeof (res.body as any)?.joined === "object", `joined_members.joined not an object`);
    joinedMap = (res.body as any).joined ?? {};
  });

  await r.test("H.5", "joined_members map contains all 3 joined users", async () => {
    r.ok(userIdA in joinedMap, `userIdA (${userIdA}) missing from joined_members`);
    r.ok(userIdB in joinedMap, `userIdB (${userIdB}) missing from joined_members`);
    r.ok(userIdC in joinedMap, `userIdC (${userIdC}) missing from joined_members`);
  });

  await r.test("H.6", "joined_members entries have display_name field", async () => {
    for (const [uid, info] of Object.entries(joinedMap)) {
      r.ok("display_name" in (info as any), `Entry for ${uid} missing display_name field`);
    }
  });

  await r.test("C.H1", "Non-member cannot list members of invite-only room (403 or 401)", async () => {
    const createRes = await req(baseUrl, "POST", `/_matrix/client/v3/createRoom`,
      { token: tokenA, body: { preset: "private_chat", name: `priv_${RUN_ID}` } });
    if (createRes.status !== 200) throw new Error(`Room create failed: ${createRes.status}`);
    const privRoomId = (createRes.body as any).room_id;
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(privRoomId)}/members`, { token: tokenC });
    r.ok(res.status === 403 || res.status === 401,
      `Expected 403/401 for non-member listing private room members, got ${res.status}`);
  });

  await r.test("C.H2", "Unauthenticated GET /members returns 401", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/members`, {});
    r.ok(res.status === 401, `Expected 401 for unauthenticated /members, got ${res.status}`);
  });
}

// ============================================================================
// SECTION I: Typing Notifications
// ============================================================================

async function sectionTyping(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, userIdA, userIdB, room1Id } = state;

  await r.test("I.1", "PUT typing:true returns 200", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdA)}`,
      { token: tokenA, body: { typing: true, timeout: 10000 } });
    r.status(res.status, 200, "I.1");
  });

  await r.test("I.2", "PUT typing:false returns 200", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdA)}`,
      { token: tokenA, body: { typing: false } });
    r.status(res.status, 200, "I.2");
  });

  await r.test("I.3", "Typing event appears in /sync ephemeral after setting typing:true", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdB)}`,
      { token: tokenB, body: { typing: true, timeout: 10000 } });
    const syncRes = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    if (syncRes.status !== 200) throw new Error(`sync failed: ${syncRes.status}`);
    const roomSync = (syncRes.body as any)?.rooms?.join?.[room1Id];
    const ephemeralEvents = roomSync?.ephemeral?.events ?? [];
    const typingEv = ephemeralEvents.find((e: any) => e.type === "m.typing");
    r.ok(typingEv !== undefined, `No m.typing event found in ephemeral events for room1`);
  });

  await r.test("I.4", "m.typing event content has user_ids array containing the typing user", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdB)}`,
      { token: tokenB, body: { typing: true, timeout: 10000 } });
    const syncRes = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    const roomSync = (syncRes.body as any)?.rooms?.join?.[room1Id];
    const typingEv = (roomSync?.ephemeral?.events ?? []).find((e: any) => e.type === "m.typing");
    if (!typingEv) throw new Error("Skipping — no m.typing event (I.3 failed)");
    r.ok(Array.isArray(typingEv.content?.user_ids), `m.typing content.user_ids is not an array`);
    r.ok(typingEv.content.user_ids.includes(userIdB),
      `userIdB not in typing user_ids: ${JSON.stringify(typingEv.content.user_ids)}`);
  });

  await r.test("C.I1", "User A cannot set typing on behalf of User B (403, 401, or lenient 200)", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdB)}`,
      { token: tokenA, body: { typing: true, timeout: 5000 } });
    r.ok(res.status === 403 || res.status === 401 || res.status === 200,
      `Unexpected status ${res.status} when A sets B typing`);
    if (res.status === 200) {
      console.log(`    [C.I1 NOTE] Server returned 200 when A set typing for B — may be permissive`);
    }
  });

  await r.test("C.I2", "Unauthenticated typing PUT returns 401", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/typing/${enc(userIdA)}`,
      { body: { typing: true, timeout: 5000 } });
    r.ok(res.status === 401, `Expected 401 for unauthenticated typing PUT, got ${res.status}`);
  });
}

// ============================================================================
// SECTION J: Server Capabilities
// ============================================================================

async function sectionCapabilities(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA } = state;

  let capabilities: any = {};

  await r.test("J.1", "GET /capabilities returns 200", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/capabilities`, { token: tokenA });
    r.status(res.status, 200, "J.1");
    r.ok(typeof (res.body as any)?.capabilities === "object",
      `capabilities field missing or not an object: ${JSON.stringify(res.body)}`);
    capabilities = (res.body as any).capabilities ?? {};
  });

  await r.test("J.2", "capabilities includes m.change_password", async () => {
    r.ok("m.change_password" in capabilities,
      `m.change_password missing from capabilities: ${JSON.stringify(Object.keys(capabilities))}`);
  });

  await r.test("J.3", "m.change_password.enabled is a boolean", async () => {
    const cap = capabilities["m.change_password"];
    r.ok(cap !== undefined, "m.change_password missing (J.2 must pass first)");
    r.ok(typeof cap?.enabled === "boolean",
      `m.change_password.enabled is not boolean: ${JSON.stringify(cap)}`);
  });

  await r.test("J.4", "capabilities includes m.room_versions", async () => {
    r.ok("m.room_versions" in capabilities,
      `m.room_versions missing from capabilities: ${JSON.stringify(Object.keys(capabilities))}`);
  });

  await r.test("J.5", "m.room_versions has default string and available object", async () => {
    const rv = capabilities["m.room_versions"];
    if (!rv) throw new Error("Skipping — J.4 failed");
    r.ok(typeof rv.default === "string",
      `m.room_versions.default is not a string: ${JSON.stringify(rv)}`);
    r.ok(typeof rv.available === "object" && rv.available !== null,
      `m.room_versions.available is not an object: ${JSON.stringify(rv)}`);
  });

  await r.test("C.J1", "Unauthenticated GET /capabilities returns 401", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/capabilities`, {});
    r.ok(res.status === 401, `Expected 401 for unauthenticated /capabilities, got ${res.status}`);
  });
}

============================================================================ */

// ============================================================================
// SECTION P: State Propagation
//
// Tests that verify changes made via one endpoint are immediately visible
// through other endpoints — display name updates, avatar changes, membership
// transitions, power level writes, and room state writes.
//
// A.7 / E.7 equivalent: displayname → m.room.member propagation (passes on 8012 only).
// ============================================================================

async function sectionPropagation(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;

  // P.1: Displayname update is reflected in m.room.member state event (A.7 / E.7)
  // Polls up to 5 times (2s apart) to allow for async propagation.
  await r.test("P.1", "Updated displayname is reflected in m.room.member state event", async () => {
    const displayname = `UserA_Member_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    let lastValue: string | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) await new Promise(res => setTimeout(res, 2000));
      const res = await req(baseUrl, "GET",
        `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdA)}`,
        { token: tokenA });
      r.status(res.status, 200, "P.1 GET member");
      lastValue = (res.body as any).displayname;
      if (lastValue === displayname) return;
    }
    r.ok(false, `m.room.member does not reflect updated displayname after 5 attempts: got "${lastValue}"`);
  });

  // P.2: Displayname update is reflected in GET /joined_members
  // Polls up to 5 times (2s apart) to allow for async propagation.
  await r.test("P.2", "Updated displayname is reflected in GET /joined_members", async () => {
    const displayname = `UserA_Joined_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenA, body: { displayname } });
    let lastValue: string | undefined;
    for (let attempt = 0; attempt < 5; attempt++) {
      if (attempt > 0) await new Promise(res => setTimeout(res, 2000));
      const res = await req(baseUrl, "GET",
        `/_matrix/client/v3/rooms/${enc(room1Id)}/joined_members`,
        { token: tokenA });
      r.status(res.status, 200, "P.2 GET joined_members");
      const entry = (res.body as any).joined?.[userIdA];
      r.ok(!!entry, `userIdA not found in joined_members`);
      lastValue = entry.display_name;
      if (lastValue === displayname) return;
    }
    r.ok(false, `joined_members does not reflect updated displayname after 5 attempts: got "${lastValue}"`);
  });

  // P.3: Avatar URL update is reflected in m.room.member state event
  await r.test("P.3", "Updated avatar_url is reflected in m.room.member state event", async () => {
    const avatarUrl = `mxc://example.com/avatar_${RUN_ID}`;
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/avatar_url`,
      { token: tokenA, body: { avatar_url: avatarUrl } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdA)}`,
      { token: tokenA });
    r.status(res.status, 200, "P.3 GET member");
    r.ok((res.body as any).avatar_url === avatarUrl,
      `m.room.member does not reflect updated avatar_url: got "${(res.body as any).avatar_url}"`);
  });

  // P.4–P.8: passed on all servers — commented out
  // P.4: avatar_url readable via GET /profile
  // P.5: kick reflected in /members
  // P.6: power level grant readable via GET /state/m.room.power_levels
  // P.7: room name state change readable via GET /state/m.room.name
  // P.8: topic state change readable via GET /state/m.room.topic

}

// ============================================================================
// MAIN
// ============================================================================

async function runServer(baseUrl: string): Promise<void> {
  console.log("\n" + "=".repeat(60));
  console.log(`SERVER: ${baseUrl}`);
  console.log("=".repeat(60));

  let state: ServerState;
  try {
    state = await setup(baseUrl);
  } catch (err) {
    console.log(`\n  SETUP FAILED: ${err instanceof Error ? err.message : err}`);
    console.log("  Skipping all tests for this server.\n");
    return;
  }

  const runner = new TestRunner();

  const sections: [string, (s: ServerState, r: TestRunner) => Promise<void>][] = [
    ["Section P: State Propagation", sectionPropagation],
  ];

  for (const [label, fn] of sections) {
    console.log(`\n--- ${label} ---`);
    try {
      await fn(state, runner);
    } catch (err) {
      console.log(`  [Section error: ${err instanceof Error ? err.message : err}]`);
    }
  }

  const { passed, failed, results } = runner.summary();
  const total = passed + failed;
  console.log(`\n--- Results for ${baseUrl} ---`);
  console.log(`Passed: ${passed} / ${total}`);
  if (failed > 0) {
    console.log("Failed:");
    for (const t of results.filter(t => !t.passed)) {
      console.log(`  FAIL ${t.id}: ${t.name}`);
      console.log(`       -> ${t.message}`);
    }
  }
}

async function main(): Promise<void> {
  for (const url of SERVER_URLS) {
    await runServer(url);
  }
  console.log("\n" + "=".repeat(60));
  console.log("All servers done.");
  console.log("=".repeat(60) + "\n");
}

main().catch(err => {
  console.error("Fatal error:", err);
  process.exit(1);
});
