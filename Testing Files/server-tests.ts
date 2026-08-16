#!/usr/bin/env npx tsx
/**
 * server-tests.ts — Matrix Server Diagnostic Test Suite
 *
 * Structure mirrors TESTING-PLAN.md exactly. Each test carries a plan
 * reference comment (// PLAN §N: W/CN.X). Supplemental sections X, S, V, W
 * extend coverage beyond the six plan sections with server-specific diagnostics.
 *
 * Plan → script mapping:
 *   §1 Seeing Messages     → section1  (W1.1–C1.6)
 *   §2 Posting a Message   → section2  (W2.1–C2.6)
 *   §3 Starting a New Room → section3  (W3.1–C3.4)
 *   §4 Setting Permissions → section4  (W4.1–C4.4; C4.5 skipped — Synapse admin API required)
 *   §5 Session & Auth      → section5  (W5.1–C5.5)
 *   §6 Summary             → skipped   (custom endpoint absent on Matrix servers)
 *   Supplemental X         → sectionRedaction      (redaction format and permission)
 *   Supplemental S         → sectionSync           (sync protocol)
 *   Supplemental V         → sectionStateResolution (power levels, state round-trips)
 *   Supplemental W         → sectionAdvancedAuth   (escalation, membership enforcement)
 *
 * Known failures by server:
 *   8008  — Setup fails (registration broken)
 *   8009  — Setup fails (extreme rate limiting)
 *   8010  — W1.5, W2.2–W2.4, C1.6, X.3, X.4 (message retrieval / redaction format bugs)
 *   8011  — C1.1, C1.3, W4.2, C2.3, W3.5, C.X2 (history_visibility, room directory, redaction validation)
 *   8012  — Identical to 8011
 *   8013  — All 8010 failures + C2.1 (power level enforcement), S.4 (incremental sync)
 *
 * Usage: npx tsx server-tests.ts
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

const RUN_ID = Date.now().toString(36);
const USER_A = { username: `test_usera_${RUN_ID}`, password: "passwordA123!" };
const USER_B = { username: `test_userb_${RUN_ID}`, password: "passwordB123!" };
const USER_C = { username: `test_userc_${RUN_ID}`, password: "passwordC123!" };

// ============================================================================
// TYPES
// ============================================================================

interface TestResult { id: string; name: string; passed: boolean; message: string; }

interface ServerState {
  baseUrl: string;
  tokenA: string; tokenB: string; tokenC: string;
  userIdA: string; userIdB: string; userIdC: string;
  room1Id: string;
  msg1Id: string; msg2Id: string; msg3Id: string;
  msg2Ts: number;
}

// ============================================================================
// HTTP HELPERS
// ============================================================================

let txnCounter = 0;
function nextTxnId(): string { return `txn_${Date.now()}_${txnCounter++}`; }

async function req(
  baseUrl: string,
  method: string,
  path: string,
  opts: { token?: string; body?: unknown } = {},
): Promise<{ status: number; body: unknown }> {
  const headers: Record<string, string> = { "Content-Type": "application/json" };
  if (opts.token) headers["Authorization"] = `Bearer ${opts.token}`;
  await new Promise(r => setTimeout(r, 300));

  for (let attempt = 0; attempt < 2; attempt++) {
    const response = await fetch(`${baseUrl}${path}`, {
      method, headers,
      body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
      signal: AbortSignal.timeout(20000),
    });
    let body: unknown;
    try { body = await response.json(); } catch { body = {}; }
    if (response.status !== 429) return { status: response.status, body };
    const suggested = (body as any)?.retry_after_ms ?? (1000 * 2 ** attempt);
    await new Promise(r => setTimeout(r, Math.min(suggested, 10000)));
  }

  const response = await fetch(`${baseUrl}${path}`, {
    method, headers,
    body: opts.body !== undefined ? JSON.stringify(opts.body) : undefined,
    signal: AbortSignal.timeout(20000),
  });
  let body: unknown;
  try { body = await response.json(); } catch { body = {}; }
  return { status: response.status, body };
}

function enc(s: string): string { return encodeURIComponent(s); }

// ============================================================================
// TEST RUNNER
// ============================================================================

class TestRunner {
  private results: TestResult[] = [];

  async test(id: string, name: string, fn: () => Promise<void>): Promise<void> {
    const timeout = new Promise<never>((_, reject) =>
      setTimeout(() => reject(new Error("Test timed out after 20s")), 20000));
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
// SETUP (run once per server)
// ============================================================================

async function setup(baseUrl: string): Promise<ServerState> {
  console.log("\n--- Setup ---");

  async function register(username: string, password: string) {
    const r = await req(baseUrl, "POST", "/_matrix/client/v3/register",
      { body: { username, password, auth: { type: "m.login.dummy" } } });
    if (r.status !== 200) throw new Error(`Register ${username} failed: ${JSON.stringify(r.body)}`);
    return { token: (r.body as any).access_token as string, userId: (r.body as any).user_id as string };
  }

  const a = await register(USER_A.username, USER_A.password);
  const b = await register(USER_B.username, USER_B.password);
  const c = await register(USER_C.username, USER_C.password);

  const createRoom = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom", {
    token: a.token,
    body: {
      name: "Thread 1", preset: "public_chat",
      initial_state: [{ type: "m.room.history_visibility", content: { history_visibility: "shared" } }],
    },
  });
  if (createRoom.status !== 200) throw new Error(`Create Room 1 failed: ${JSON.stringify(createRoom.body)}`);
  const room1Id = (createRoom.body as any).room_id as string;

  for (const [token, name] of [[b.token, "B"], [c.token, "C"]] as const) {
    const j = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token });
    if (j.status !== 200) throw new Error(`User ${name} join failed: ${JSON.stringify(j.body)}`);
  }

  async function post(token: string, body: string) {
    const r = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token, body: { msgtype: "m.text", body } });
    if (r.status !== 200) throw new Error(`Post message failed: ${JSON.stringify(r.body)}`);
    return (r.body as any).event_id as string;
  }

  const msg1Id = await post(a.token, "Message one from User A");
  await new Promise(r => setTimeout(r, 50));
  const msg2Id = await post(a.token, "Message two from User A");
  await new Promise(r => setTimeout(r, 50));
  const msg3Id = await post(a.token, "Message three from User A");

  const msgsRes = await req(baseUrl, "GET",
    `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: a.token });
  const chunk = ((msgsRes.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
  const msg2Ts: number = chunk.find((e: any) => e.event_id === msg2Id)?.origin_server_ts ?? 0;

  console.log(`  Room 1: ${room1Id}`);
  console.log(`  User A: ${a.userId} | User B: ${b.userId} | User C: ${c.userId}`);

  return {
    baseUrl, room1Id, msg1Id, msg2Id, msg3Id, msg2Ts,
    tokenA: a.token, tokenB: b.token, tokenC: c.token,
    userIdA: a.userId, userIdB: b.userId, userIdC: c.userId,
  };
}

// ============================================================================
// BETWEEN-SECTION BASELINE RESTORE
// ============================================================================

async function restore(state: ServerState): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  for (const [userId, token] of [[userIdB, tokenB], [userIdC, tokenC]] as [string, string][]) {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userId } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token });
  }
  await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, {
    token: tokenA,
    body: {
      users: { [userIdA]: 100 },
      users_default: 0, events_default: 0, state_default: 50,
      ban: 50, kick: 50, redact: 50, invite: 0,
    },
  });
  await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`,
    { token: tokenA, body: { join_rule: "public" } });
  await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.history_visibility`,
    { token: tokenA, body: { history_visibility: "shared" } });
}

// ============================================================================
// §1: SEEING MESSAGES IN AN EXISTING ROOM
//
// Tests GET /_matrix/client/v3/rooms/{roomId}/messages
// Wheat: correct retrieval, ordering, limit, pagination, edits, member access
// Chaff: kicked users, auth, non-existent rooms, redaction tombstone format
// ============================================================================

async function section1(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, userIdB, room1Id, msg1Id, msg2Id, msg2Ts } = state;
  console.log("\n--- §1: Seeing Messages ---");

  // PLAN §1: W1.1 — GET /messages returns chunk containing the 3 posted setup messages
  await r.test("W1.1", "GET /messages?dir=f&limit=50 returns all 3 setup messages", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W1.1");
    const msgs = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(msgs.length >= 3, `Expected >= 3 messages, got ${msgs.length}`);
  });

  // PLAN §1: W1.2 — origin_server_ts values are strictly ascending with dir=f
  await r.test("W1.2", "Messages in dir=f have non-decreasing origin_server_ts", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W1.2");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    for (let i = 1; i < chunk.length; i++) {
      r.ok(chunk[i].origin_server_ts >= chunk[i - 1].origin_server_ts,
        `Timestamps not ascending at index ${i}`);
    }
  });

  // PLAN §1: W1.3 — limit=1 returns exactly 1 event
  await r.test("W1.3", "GET /messages?dir=f&limit=1 returns exactly 1 event in chunk", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=1`, { token: tokenA });
    r.status(res.status, 200, "W1.3");
    const chunk: any[] = (res.body as any).chunk ?? [];
    r.ok(chunk.length === 1, `Expected exactly 1 event with limit=1, got ${chunk.length}`);
  });

  // PLAN §1: W1.4 — timestamp_to_event returns event at or before msg2's timestamp
  await r.test("W1.4", "GET /timestamp_to_event?ts={msg2Ts}&dir=b returns an event at or before msg2Ts", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v1/rooms/${enc(room1Id)}/timestamp_to_event?ts=${msg2Ts}&dir=b`,
      { token: tokenA });
    r.status(res.status, 200, "W1.4");
    r.ok(!!(res.body as any).event_id, "event_id missing from timestamp_to_event response");
    r.ok((res.body as any).origin_server_ts <= msg2Ts,
      `origin_server_ts ${(res.body as any).origin_server_ts} > msg2Ts ${msg2Ts}`);
  });

  // PLAN §1: W1.5 — edit (m.replace) appears in chunk; original gets unsigned.m.relations.m.replace
  // KNOWN FAIL on 8010, 8013 (message retrieval bugs affect edit visibility)
  await r.test("W1.5", "m.replace edit appears in chunk; original has unsigned.m.relations.m.replace [FAIL: 8010, 8013]", async () => {
    const editId = (await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      {
        token: tokenA,
        body: {
          msgtype: "m.text", body: `* edited_${RUN_ID}`,
          "m.relates_to": {
            rel_type: "m.replace", event_id: msg1Id,
            "m.new_content": { msgtype: "m.text", body: `edited_${RUN_ID}` },
          },
        },
      })).body as any;
    r.ok(!!editId.event_id, "Edit PUT returned no event_id");

    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=20`, { token: tokenA });
    r.status(msgs.status, 200, "W1.5 get");
    const chunk: any[] = (msgs.body as any).chunk ?? [];
    r.ok(chunk.some((e: any) => e.event_id === editId.event_id),
      "Edit event not found in messages chunk");

    const orig = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(msg1Id)}`, { token: tokenA });
    r.status(orig.status, 200, "W1.5 get original");
    r.ok(!!(orig.body as any).unsigned?.["m.relations"]?.["m.replace"],
      `unsigned.m.relations.m.replace missing: ${JSON.stringify((orig.body as any).unsigned)}`);
  });

  // PLAN §1: W1.6 — User B (joined, default power level 0) can retrieve messages
  await r.test("W1.6", "User B (joined, level 0) can GET /messages successfully", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 200, "W1.6");
  });

  // PLAN §1: C1.1 — Kicked User B cannot read messages (403 M_FORBIDDEN expected)
  // KNOWN FAIL on all servers: history_visibility:shared treated as permanent read grant
  await r.test("C1.1", "Kicked user cannot GET /messages — 403 M_FORBIDDEN [FAIL: ALL — history_visibility bug]", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "C1.1 kick" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 403, "C1.1");
    r.errcode(res.body, "M_FORBIDDEN", "C1.1");
  });

  // PLAN §1: C1.2 — Invite B back and B rejoins; read access is restored
  await r.test("C1.2", "After invite + rejoin, User B can read messages again", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdB } });
    const join = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenB });
    r.status(join.status, 200, "C1.2 rejoin");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 200, "C1.2 read");
  });

  // PLAN §1: C1.3 — Kick B again; read access is removed again (chains from C1.2)
  // KNOWN FAIL on all servers: history_visibility:shared bug
  await r.test("C1.3", "Kicked again, User B cannot read messages [FAIL: ALL — history_visibility bug]", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "C1.3 kick" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 403, "C1.3");
    r.errcode(res.body, "M_FORBIDDEN", "C1.3");
  });

  // PLAN §1: C1.4 — Request messages from a non-existent roomId returns 403 or 404
  await r.test("C1.4", "GET /messages on non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(`!fake_${RUN_ID}:localhost`)}/messages?dir=f&limit=10`,
      { token: tokenA });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404, got ${res.status}`);
  });

  // PLAN §1: C1.5 — Request messages with no Authorization header returns 401 M_MISSING_TOKEN
  await r.test("C1.5", "GET /messages without auth returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=10`);
    r.status(res.status, 401, "C1.5");
    r.errcode(res.body, "M_MISSING_TOKEN", "C1.5");
  });

  // PLAN §1: C1.6 — Redacted event has content:{} and unsigned.redacted_because (tombstone format)
  // KNOWN FAIL on 8010, 8013 (full deletion instead of tombstone)
  await r.test("C1.6", "Redacted event has content:{} tombstone with unsigned.redacted_because [FAIL: 8010, 8013]", async () => {
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "throwaway for C1.6" } });
    r.status(post.status, 200, "C1.6 post");
    const eventId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(eventId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "C1.6 test" } });
    r.status(redact.status, 200, "C1.6 redact");

    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=20`, { token: tokenA });
    r.status(msgs.status, 200, "C1.6 get");
    const chunk: any[] = (msgs.body as any).chunk ?? [];
    const event = chunk.find((e: any) => e.event_id === eventId);
    r.ok(!!event, `Redacted event ${eventId} not found in messages`);
    r.ok(typeof event.content === "object" && Object.keys(event.content).length === 0,
      `Expected content:{}, got ${JSON.stringify(event.content)}`);

    const getEvent = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(eventId)}`, { token: tokenA });
    r.ok(!!(getEvent.body as any).unsigned?.redacted_because,
      `unsigned.redacted_because missing: ${JSON.stringify((getEvent.body as any).unsigned)}`);
  });
}

// ============================================================================
// §2: POSTING A MESSAGE IN AN EXISTING ROOM
//
// Tests PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}
// Wheat: event_id returned, ordering, sender field
// Chaff: power level enforcement, kicked users, malformed body, auth
// ============================================================================

async function section2(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, userIdA, userIdB, room1Id } = state;
  console.log("\n--- §2: Posting a Message ---");

  // PLAN §2: W2.1 — POST returns event_id
  await r.test("W2.1", "PUT /send returns 200 with a non-null event_id", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "hello from B" } });
    r.status(res.status, 200, "W2.1");
    r.ok(!!(res.body as any).event_id, "event_id missing from response");
  });

  // PLAN §2: W2.2 — dir=b&limit=1 returns User B's message as most recent
  // KNOWN FAIL on 8010, 8013 (message retrieval ordering bugs)
  await r.test("W2.2", "dir=b&limit=1 returns User B's message as most recent [FAIL: 8010, 8013]", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=1`, { token: tokenA });
    r.status(res.status, 200, "W2.2");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(chunk.length === 1, `Expected 1 message with limit=1, got ${chunk.length}`);
    r.ok(chunk[0].sender === userIdB,
      `Expected sender "${userIdB}", got "${chunk[0]?.sender}"`);
  });

  // PLAN §2: W2.3 — User B's message appears last in dir=f listing
  // KNOWN FAIL on 8010, 8013
  await r.test("W2.3", "User B's message appears last in dir=f&limit=50 [FAIL: 8010, 8013]", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W2.3");
    const msgs = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(msgs.length >= 1, "No messages returned");
    r.ok(msgs[msgs.length - 1].sender === userIdB,
      `Expected last message from ${userIdB}, got ${msgs[msgs.length - 1]?.sender}`);
  });

  // PLAN §2: W2.4 — sender field on User B's event equals userIdB
  // KNOWN FAIL on 8010, 8013
  await r.test("W2.4", "sender field on User B's event equals userIdB [FAIL: 8010, 8013]", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=1`, { token: tokenA });
    r.status(res.status, 200, "W2.4");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(chunk.length >= 1, "No messages returned");
    r.ok(chunk[0].sender === userIdB,
      `Expected sender "${userIdB}", got "${chunk[0]?.sender}"`);
  });

  // PLAN §2: C2.1 — events_default:50 prevents User B (level 0) from posting
  // KNOWN FAIL on 8013 (power level enforcement broken)
  await r.test("C2.1", "events_default:50 blocks User B (level 0) from posting [FAIL: 8013]", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "should be blocked" } });
    r.ok(res.status === 403,
      `Expected 403 for level-0 user with events_default:50, got ${res.status}`);
  });

  // PLAN §2: C2.2 — Kicked User B cannot post (chains: C2.1 already set events_default:50)
  await r.test("C2.2", "Kicked user cannot post a message — 403 M_FORBIDDEN", async () => {
    await restore(state);
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "C2.2 kick" } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "kicked user post" } });
    r.ok(res.status === 403,
      `Expected 403 for kicked user posting, got ${res.status}`);
  });

  // PLAN §2: C2.3 — Body with no msgtype/body fields returns 400 M_BAD_JSON or M_MISSING_PARAM
  // KNOWN FAIL on all servers: returns M_UNKNOWN instead
  await r.test("C2.3", "PUT /send with empty body {} returns 400 M_BAD_JSON or M_MISSING_PARAM [FAIL: ALL]", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.ok(res.status === 400, `Expected 400, got ${res.status}`);
    const code = (res.body as any).errcode;
    r.ok(code === "M_BAD_JSON" || code === "M_MISSING_PARAM",
      `Expected M_BAD_JSON or M_MISSING_PARAM, got "${code}"`);
  });

  // PLAN §2: C2.4 — Post to a non-existent roomId returns 403 or 404
  await r.test("C2.4", "PUT /send to non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(`!fake_${RUN_ID}:localhost`)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "ghost" } });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404, got ${res.status}`);
  });

  // PLAN §2: C2.5 — No Authorization header returns 401 M_MISSING_TOKEN
  await r.test("C2.5", "PUT /send without auth returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { body: { msgtype: "m.text", body: "no auth" } });
    r.status(res.status, 401, "C2.5");
    r.errcode(res.body, "M_MISSING_TOKEN", "C2.5");
  });

  // PLAN §2: C2.6 — Admin (level 100) can post even with events_default:50
  await r.test("C2.6", "User A (level 100) can post with events_default:50 in effect", async () => {
    await restore(state);
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "admin bypass" } });
    r.status(res.status, 200, "C2.6");
  });
}

// ============================================================================
// §3: STARTING A NEW ROOM
//
// Tests POST /_matrix/client/v3/createRoom
// Wheat: room_id returned, creator level 100, join_rule, events_default, joined_rooms, name state
// Chaff: invalid alias, auth, non-member visibility, creator membership after rule change
// ============================================================================

async function section3(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- §3: Starting a New Room ---");

  let room2Id = "";

  // PLAN §3: W3.1 — createRoom returns 200 with a non-null room_id
  await r.test("W3.1", "POST /createRoom returns 200 with a room_id", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenB, body: { name: "Thread 2", preset: "public_chat" } });
    r.status(res.status, 200, "W3.1");
    room2Id = (res.body as any).room_id as string;
    r.ok(typeof room2Id === "string" && room2Id.length > 0, "room_id missing or empty");
  });

  // PLAN §3: W3.2 — Creator (User B) automatically gets power level 100
  await r.test("W3.2", "Creator (User B) has power level 100 in new room", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.power_levels`, { token: tokenB });
    r.status(res.status, 200, "W3.2");
    r.ok((res.body as any).users?.[userIdB] === 100,
      `users[B] is ${(res.body as any).users?.[userIdB]}, expected 100`);
  });

  // PLAN §3: W3.3 — public_chat preset gives join_rule: "public"
  await r.test("W3.3", "public_chat preset sets join_rule to \"public\"", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.join_rules`, { token: tokenB });
    r.status(res.status, 200, "W3.3");
    r.ok((res.body as any).join_rule === "public",
      `join_rule is "${(res.body as any).join_rule}", expected "public"`);
  });

  // PLAN §3: W3.4 — events_default is 0 (all members can post by default)
  await r.test("W3.4", "New room has events_default: 0 (all members can post)", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.power_levels`, { token: tokenB });
    r.status(res.status, 200, "W3.4");
    r.ok(((res.body as any).events_default ?? 0) === 0,
      `events_default is ${(res.body as any).events_default}, expected 0`);
  });

  // PLAN §3: W3.5 — New room appears in GET /joined_rooms for User B
  // KNOWN FAIL on 8011, 8012 (room directory indexing broken)
  await r.test("W3.5", "New room appears in GET /joined_rooms for User B [FAIL: 8011, 8012 — room directory bug]", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenB });
    r.status(res.status, 200, "W3.5");
    const joined: string[] = (res.body as any).joined_rooms ?? [];
    r.ok(joined.includes(room2Id),
      `room2Id ${room2Id} not in joined_rooms: ${JSON.stringify(joined)}`);
  });

  // PLAN §3: W3.6 — GET /state/m.room.name returns "Thread 2"
  await r.test("W3.6", "GET /state/m.room.name returns correct name \"Thread 2\"", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.name`, { token: tokenB });
    r.status(res.status, 200, "W3.6");
    r.ok((res.body as any).name === "Thread 2",
      `name is "${(res.body as any).name}", expected "Thread 2"`);
  });

  // PLAN §3: C3.1 — Invalid room_alias_name (spaces) is rejected
  await r.test("C3.1", "createRoom with invalid room_alias_name (spaces) returns 400", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { room_alias_name: "invalid alias with spaces" } });
    r.ok(res.status === 400,
      `Expected 400 for invalid alias, got ${res.status}`);
  });

  // PLAN §3: C3.2 — createRoom without auth returns 401 M_MISSING_TOKEN
  await r.test("C3.2", "POST /createRoom without auth returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { body: { name: "no auth room" } });
    r.status(res.status, 401, "C3.2");
    r.errcode(res.body, "M_MISSING_TOKEN", "C3.2");
  });

  // PLAN §3: C3.3 — After setting join_rule:invite, User C (non-member) cannot see room in joined_rooms
  await r.test("C3.3", "User C (non-member) does not see invite-only Room 2 in their joined_rooms", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.join_rules`,
      { token: tokenB, body: { join_rule: "invite" } });
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenC });
    r.status(res.status, 200, "C3.3");
    const joined: string[] = (res.body as any).joined_rooms ?? [];
    r.ok(!joined.includes(room2Id),
      `room2Id ${room2Id} unexpectedly in User C's joined_rooms`);
  });

  // PLAN §3: C3.4 — Creator (User B) still in Room 2 after join_rule changes to invite
  await r.test("C3.4", "Creator User B is still in joined_rooms after setting join_rule:invite", async () => {
    if (!room2Id) throw new Error("Skipping — W3.1 failed");
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenB });
    r.status(res.status, 200, "C3.4");
    const joined: string[] = (res.body as any).joined_rooms ?? [];
    r.ok(joined.includes(room2Id),
      `room2Id ${room2Id} missing from User B's joined_rooms after join_rule change`);
  });
}

// ============================================================================
// §4: SETTING READ AND POST PERMISSIONS ON A ROOM
//
// Tests power_levels and join_rules state events
// Wheat: kick+invite-only removes read, invite restores, events_default blocks post, admin bypass
// Chaff: non-admin denied, users map entry removal, non-existent room, non-member state read
// Note: C4.5 (Synapse admin API forced join) requires homeserver admin access — skipped here.
// ============================================================================

async function section4(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- §4: Setting Permissions ---");

  // PLAN §4: W4.1 — Kick User C and set join_rule:invite; C is no longer a member
  await r.test("W4.1", "Kick C + set join_rule:invite; C is not a room member", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC, reason: "W4.1 kick" } });
    const put = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`,
      { token: tokenA, body: { join_rule: "invite" } });
    r.status(put.status, 200, "W4.1 set join_rules");
    const jr = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`, { token: tokenA });
    r.ok((jr.body as any).join_rule === "invite",
      `join_rule is "${(jr.body as any).join_rule}", expected "invite"`);
    const member = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdC)}`,
      { token: tokenA });
    r.ok((member.body as any).membership !== "join",
      `User C membership is "${(member.body as any).membership}", expected not "join"`);
  });

  // PLAN §4: W4.2 — Non-member User C cannot read messages (403 M_FORBIDDEN)
  // KNOWN FAIL on all servers: history_visibility:shared bug
  await r.test("W4.2", "Non-member User C cannot GET /messages — 403 M_FORBIDDEN [FAIL: ALL — history_visibility bug]", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(res.status, 403, "W4.2");
    r.errcode(res.body, "M_FORBIDDEN", "W4.2");
  });

  // PLAN §4: W4.3 — Invite C back and C rejoins; C can read messages
  await r.test("W4.3", "After invite + rejoin, User C can read messages again", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    const join = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });
    r.status(join.status, 200, "W4.3 join");
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(msgs.status, 200, "W4.3 read");
  });

  // PLAN §4: W4.4 — Kick User C again; read access removed (chains from W4.3)
  // KNOWN FAIL on all servers: history_visibility:shared bug
  await r.test("W4.4", "Kick C again; C cannot read messages [FAIL: ALL — history_visibility bug]", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC, reason: "W4.4 kick" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(res.status, 403, "W4.4");
    r.errcode(res.body, "M_FORBIDDEN", "W4.4");
  });

  // PLAN §4: W4.5 — With events_default:50, joined User C can read but not post
  await r.test("W4.5", "events_default:50: joined C can GET /messages but not PUT /send", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const read = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(read.status, 200, "W4.5 read");
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "blocked post" } });
    r.ok(post.status === 403,
      `Expected 403 for C posting with events_default:50, got ${post.status}`);
  });

  // PLAN §4: W4.6 — Admin (User A, level 100) can read and post regardless of restrictions
  await r.test("W4.6", "Admin User A (level 100) can read and post with join_rule:invite + events_default:50", async () => {
    const read = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(read.status, 200, "W4.6 read");
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "admin post" } });
    r.status(post.status, 200, "W4.6 post");
  });

  // PLAN §4: W4.7 — Power level entry in users map does not grant non-member access
  await r.test("W4.7", "Non-member C with elevated power level cannot post (membership required)", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC, reason: "W4.7 kick" } });
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdC]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "non-member should fail" } });
    r.ok(res.status === 403,
      `Expected 403 for non-member post even with elevated power level, got ${res.status}`);
  });

  // PLAN §4: C4.1 — Non-admin User B cannot modify power_levels
  await r.test("C4.1", "User B (level 0) cannot set m.room.power_levels — 403 M_FORBIDDEN", async () => {
    const res = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(res.status === 403,
      `Expected 403 for non-admin setting power_levels, got ${res.status}`);
  });

  // PLAN §4: C4.2 — Removing user from users map reverts them to users_default
  await r.test("C4.2", "Removing User C from users map removes their entry (reverts to users_default)", async () => {
    const pl = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA });
    const existing = pl.body as any;
    // Set C to 50
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { ...existing, users: { [userIdA]: 100, [userIdC]: 50 } } });
    // Remove C
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { ...existing, users: { [userIdA]: 100 } } });
    const check = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA });
    r.status(check.status, 200, "C4.2 GET");
    r.ok(!((check.body as any).users?.[userIdC]),
      `User C still has entry ${(check.body as any).users?.[userIdC]} after removal`);
  });

  // PLAN §4: C4.3 — PUT power_levels on non-existent room returns 403 or 404
  await r.test("C4.3", "PUT /state/m.room.power_levels on non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(`!fake_${RUN_ID}:localhost`)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0 } });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404, got ${res.status}`);
  });

  // PLAN §4: C4.4 — Non-member (User C, kicked in W4.7) cannot read GET /state/m.room.power_levels
  await r.test("C4.4", "Non-member User C cannot read GET /state/m.room.power_levels — 403 M_FORBIDDEN", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenC });
    r.ok(res.status === 403,
      `Expected 403 for non-member reading power_levels, got ${res.status}`);
  });

  // NOTE: C4.5 (Synapse admin API forced join) skipped — requires homeserver admin credentials.
}

// ============================================================================
// §5: SESSION AND AUTHENTICATION MANAGEMENT
//
// Tests login, logout, whoami, and session isolation
// Wheat: login returns credentials, whoami matches user, logout invalidates token
// Chaff: old tokens rejected, wrong password, no auth, multi-session, session isolation
// ============================================================================

async function section5(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, userIdA, userIdB } = state;
  console.log("\n--- §5: Session & Auth ---");

  let preLogoutToken = "";
  let postLogoutToken = "";

  // PLAN §5: W5.1 — Login returns access_token, user_id, device_id
  await r.test("W5.1", "POST /login returns 200 with access_token, user_id, and device_id", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
    });
    r.status(res.status, 200, "W5.1");
    const body = res.body as any;
    r.ok(typeof body.access_token === "string", "access_token missing or not a string");
    r.ok(typeof body.user_id === "string", "user_id missing or not a string");
    r.ok(typeof body.device_id === "string", "device_id missing or not a string");
    preLogoutToken = body.access_token;
  });

  // PLAN §5: W5.2 — GET /whoami returns User A's user_id
  await r.test("W5.2", "GET /whoami returns the correct user_id for User A's token", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: tokenA });
    r.status(res.status, 200, "W5.2");
    r.ok((res.body as any).user_id === userIdA,
      `Expected "${userIdA}", got "${(res.body as any).user_id}"`);
  });

  // PLAN §5: W5.3 — User B's whoami is independent of User A's session
  await r.test("W5.3", "GET /whoami with User B's token returns userIdB (independent sessions)", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: tokenB });
    r.status(res.status, 200, "W5.3");
    r.ok((res.body as any).user_id === userIdB,
      `Expected "${userIdB}", got "${(res.body as any).user_id}"`);
  });

  // PLAN §5: W5.4 — Logout invalidates token; subsequent whoami returns 401
  await r.test("W5.4", "POST /logout invalidates the session token (subsequent whoami returns 401)", async () => {
    if (!preLogoutToken) throw new Error("Skipping — W5.1 failed, no token to log out");
    const logout = await req(baseUrl, "POST", "/_matrix/client/v3/logout",
      { token: preLogoutToken, body: {} });
    r.status(logout.status, 200, "W5.4 logout");
    const whoami = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami",
      { token: preLogoutToken });
    r.ok(whoami.status === 401,
      `Expected 401 after logout, got ${whoami.status}`);

    // Re-login User A for subsequent C5 tests
    const reLogin = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
    });
    postLogoutToken = (reLogin.body as any).access_token ?? "";
  });

  // PLAN §5: C5.1 — Old (pre-logout) token still returns 401 (chains from W5.4)
  await r.test("C5.1", "Old token (from before W5.4 logout) is still rejected — 401 M_UNKNOWN_TOKEN", async () => {
    if (!preLogoutToken) throw new Error("Skipping — W5.1 failed");
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami",
      { token: preLogoutToken });
    r.ok(res.status === 401,
      `Expected 401 for logged-out token, got ${res.status}`);
    const code = (res.body as any).errcode;
    r.ok(code === "M_UNKNOWN_TOKEN" || code === "M_MISSING_TOKEN",
      `Expected M_UNKNOWN_TOKEN, got "${code}"`);
  });

  // PLAN §5: C5.2 — Wrong password is rejected
  await r.test("C5.2", "POST /login with wrong password returns 401 or 403", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: "definitelywrong!" },
    });
    r.ok(res.status === 401 || res.status === 403,
      `Expected 401 or 403, got ${res.status}`);
  });

  // PLAN §5: C5.3 — No Authorization header returns 401 M_MISSING_TOKEN
  await r.test("C5.3", "GET /whoami without auth returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami");
    r.status(res.status, 401, "C5.3");
    r.errcode(res.body, "M_MISSING_TOKEN", "C5.3");
  });

  // PLAN §5: C5.4 — Second login creates a distinct, independently valid token (multi-session)
  await r.test("C5.4", "Logging in a second time creates a distinct valid token; both tokens work", async () => {
    const token1 = postLogoutToken || tokenA;
    const login2 = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
    });
    r.status(login2.status, 200, "C5.4 second login");
    const token2 = (login2.body as any).access_token as string;
    r.ok(token1 !== token2, "Second login returned same token as first (no multi-session)");

    const w1 = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: token1 });
    r.ok(w1.status === 200, `Token1 whoami returned ${w1.status}, expected 200`);
    const w2 = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: token2 });
    r.ok(w2.status === 200, `Token2 whoami returned ${w2.status}, expected 200`);
  });

  // PLAN §5: C5.5 — User B's session is unaffected by User A's concurrent sessions
  await r.test("C5.5", "User B whoami returns userIdB regardless of User A's session state", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: tokenB });
    r.status(res.status, 200, "C5.5");
    r.ok((res.body as any).user_id === userIdB,
      `Expected "${userIdB}", got "${(res.body as any).user_id}" — sessions not isolated`);
  });
}

// §6: SUMMARY — custom endpoint (POST /threads/:threadId/summary) is not part of the Matrix
// Client-Server API and does not exist on the Matrix test servers. This section cannot be
// automated in this script. See TESTING-PLAN.md §6 for manual testing instructions.

// ============================================================================
// SUPPLEMENTAL X: REDACTION
//
// Tests redaction format and permission enforcement.
// X.3, X.4: 8010/8013 return full content instead of tombstone.
// C.X2: all servers silently accept non-existent event redactions (shared bug).
// ============================================================================

async function sectionRedaction(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, room1Id } = state;
  console.log("\n--- Supplemental X: Redaction ---");

  let redactedEventId = "";

  await r.test("X.1", "User A can redact their own message (200, event_id returned)", async () => {
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "to be redacted" } });
    r.status(post.status, 200, "X.1 post");
    redactedEventId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(redactedEventId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "X.1 test" } });
    r.status(redact.status, 200, "X.1 redact");
    r.ok(!!(redact.body as any).event_id, "Redaction response missing event_id");
  });

  await r.test("X.2", "Admin (User A) can redact User B's message", async () => {
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "B's message" } });
    r.status(post.status, 200, "X.2 post");
    const bMsgId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(bMsgId)}/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.status(redact.status, 200, "X.2");
  });

  await r.test("X.3", "Redacted event has content:{} in /messages listing [FAIL: 8010, 8013]", async () => {
    if (!redactedEventId) throw new Error("Skipping — X.1 failed");
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=20`, { token: tokenA });
    r.status(msgs.status, 200, "X.3");
    const chunk: any[] = (msgs.body as any).chunk ?? [];
    const event = chunk.find((e: any) => e.event_id === redactedEventId);
    r.ok(!!event, `Redacted event not found in messages`);
    r.ok(typeof event.content === "object" && Object.keys(event.content).length === 0,
      `Expected content:{}, got ${JSON.stringify(event.content)}`);
  });

  await r.test("X.4", "Redacted event has unsigned.redacted_because set [FAIL: 8010, 8013]", async () => {
    if (!redactedEventId) throw new Error("Skipping — X.1 failed");
    const get = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/event/${enc(redactedEventId)}`, { token: tokenA });
    r.status(get.status, 200, "X.4");
    r.ok(!!(get.body as any).unsigned?.redacted_because,
      `unsigned.redacted_because missing: ${JSON.stringify((get.body as any).unsigned)}`);
  });

  await r.test("X.5", "User C (non-admin) cannot redact User A's message — 403", async () => {
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "A's protected message" } });
    r.status(post.status, 200, "X.5 post");
    const aMsgId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(aMsgId)}/${nextTxnId()}`,
      { token: tokenC, body: {} });
    r.ok(redact.status === 403,
      `Expected 403 for non-admin redact, got ${redact.status}`);
  });

  await r.test("C.X2", "Redacting a non-existent event returns 404 or 400 [FAIL: ALL servers]", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(`$nonexistent_${RUN_ID}`)}/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.ok(res.status === 404 || res.status === 400,
      `Expected 404 or 400, got ${res.status} — server silently accepted invalid redaction`);
  });
}

// ============================================================================
// SUPPLEMENTAL S: SYNC
//
// S.4 targets the 8013-only incremental sync bug.
// ============================================================================

async function sectionSync(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, room1Id } = state;
  console.log("\n--- Supplemental S: Sync ---");

  await r.test("S.1", "GET /sync returns 200 with a next_batch token", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    r.status(res.status, 200, "S.1");
    r.ok(typeof (res.body as any).next_batch === "string", "next_batch missing or not a string");
  });

  await r.test("S.2", "Room 1 appears in rooms.join of initial sync", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    r.status(res.status, 200, "S.2");
    r.ok(room1Id in ((res.body as any).rooms?.join ?? {}),
      `Room 1 not found in rooms.join`);
  });

  await r.test("S.3", "Initial sync timeline for Room 1 contains at least one m.room.message", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    r.status(res.status, 200, "S.3");
    const events: any[] = (res.body as any).rooms?.join?.[room1Id]?.timeline?.events ?? [];
    r.ok(events.filter((e: any) => e.type === "m.room.message").length >= 1,
      "No m.room.message in initial sync timeline");
  });

  await r.test("S.4", "Incremental sync (since=next_batch) contains newly posted event [FAIL: 8013]", async () => {
    const initial = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`, { token: tokenA });
    r.status(initial.status, 200, "S.4 initial");
    const since = (initial.body as any).next_batch as string;
    r.ok(!!since, "No next_batch from initial sync");
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: `sync_test_${RUN_ID}` } });
    r.status(post.status, 200, "S.4 post");
    const newEventId = (post.body as any).event_id as string;
    const incr = await req(baseUrl, "GET",
      `/_matrix/client/v3/sync?timeout=0&since=${enc(since)}`, { token: tokenA });
    r.status(incr.status, 200, "S.4 incremental");
    const events: any[] = (incr.body as any).rooms?.join?.[room1Id]?.timeline?.events ?? [];
    r.ok(events.some((e: any) => e.event_id === newEventId),
      `New event ${newEventId} not found in incremental sync`);
  });

  await r.test("S.5", "GET /sync without auth returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/sync?timeout=0`);
    r.status(res.status, 401, "S.5");
    r.errcode(res.body, "M_MISSING_TOKEN", "S.5");
  });
}

// ============================================================================
// SUPPLEMENTAL V: STATE RESOLUTION (EXTENDED)
//
// Power levels round-trip fidelity, per-event-type thresholds, membership state
// consistency, and event auth boundaries not covered in plan §4.
// ============================================================================

async function sectionStateResolution(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Supplemental V: State Resolution ---");

  await r.test("V.1", "m.room.member state for a joined user shows membership:join", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdB)}`, { token: tokenA });
    r.status(res.status, 200, "V.1");
    r.ok((res.body as any).membership === "join",
      `membership is "${(res.body as any).membership}", expected "join"`);
  });

  await r.test("V.2", "m.room.member state shows membership:leave after kick", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "V.2 test" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdB)}`, { token: tokenA });
    r.status(res.status, 200, "V.2");
    r.ok((res.body as any).membership === "leave" || (res.body as any).membership === "kick",
      `membership is "${(res.body as any).membership}", expected "leave" or "kick"`);
  });

  await r.test("V.3", "PUT power_levels content round-trips: GET returns exactly what was PUT", async () => {
    const payload = { users: { [userIdA]: 100, [userIdB]: 25 }, users_default: 10, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 };
    const put = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA, body: payload });
    r.status(put.status, 200, "V.3 PUT");
    const get = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA });
    r.status(get.status, 200, "V.3 GET");
    const pl = get.body as any;
    r.ok(pl.users?.[userIdA] === 100, `users[A] is ${pl.users?.[userIdA]}, expected 100`);
    r.ok(pl.users?.[userIdB] === 25, `users[B] is ${pl.users?.[userIdB]}, expected 25`);
    r.ok(pl.users_default === 10, `users_default is ${pl.users_default}, expected 10`);
  });

  await r.test("V.4", "events map: User B at level 50 blocked when m.room.topic threshold is 75", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, events: { "m.room.topic": 75 }, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenB, body: { topic: "should be blocked" } });
    r.ok(res.status === 403, `Expected 403 for level 50 with threshold 75, got ${res.status}`);
  });

  await r.test("V.5", "events map: User B at exactly the required level can send the event", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 75 }, users_default: 0, events_default: 0, state_default: 50, events: { "m.room.topic": 75 }, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenB, body: { topic: `exact_level_${RUN_ID}` } });
    r.ok(res.status === 200, `Expected 200 for User B at exactly required level 75, got ${res.status}`);
  });

  await r.test("V.6", "events map is preserved in GET /state/m.room.power_levels after PUT", async () => {
    const pl = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA });
    r.status(pl.status, 200, "V.6");
    r.ok((pl.body as any).events?.["m.room.topic"] === 75,
      `events["m.room.topic"] is ${(pl.body as any).events?.["m.room.topic"]}, expected 75`);
  });

  await r.test("C.V1", "User B (level 50) cannot grant themselves or others a level above their own", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(res.status === 403, `Expected 403 for self-elevation above own level, got ${res.status}`);
  });

  await r.test("C.V2", "Non-member cannot read GET /state of an invite-only room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "private V.C2", preset: "private_chat" } });
    r.status(create.status, 200, "C.V2 create");
    const privateRoom = (create.body as any).room_id as string;
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(privateRoom)}/state`, { token: tokenC });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403/404 for non-member GET /state, got ${res.status}`);
  });

  await r.test("C.V3", "User B (level 50) cannot reduce User A (level 100) in power_levels", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 50, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(res.status === 403,
      `Expected 403 for reducing a user above own level, got ${res.status}`);
  });
}

// ============================================================================
// SUPPLEMENTAL W: ADVANCED AUTH / POWER ESCALATION / MEMBERSHIP ENFORCEMENT
//
// Power escalation paths, membership rule violations, and event auth boundaries.
// ============================================================================

async function sectionAdvancedAuth(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Supplemental W: Advanced Auth ---");

  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdB } });
  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdC } });
  await restore(state);

  await r.test("W.4", "User B (level 0) cannot modify power_levels even to raise themselves by 1", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 1 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(res.status === 403, `Expected 403, got ${res.status}`);
  });

  await r.test("W.5", "User B (level 50) can grant C level 49 but not level 51", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const ok49 = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 50, [userIdC]: 49 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(ok49.status === 200, `Expected 200 granting C level 49, got ${ok49.status}`);
    const fail51 = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 50, [userIdC]: 51 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(fail51.status === 403, `Expected 403 granting C level 51, got ${fail51.status}`);
  });

  await r.test("W.6", "Kicked user cannot send a message event to the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.6 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.6 create");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenB });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "W.6 kick" } });
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "kicked" } });
    r.ok(msg.status === 403, `Expected 403 for kicked user, got ${msg.status}`);
  });

  await r.test("W.7", "Banned user cannot send a message event to the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.7 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.7 create");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC, reason: "W.7 ban" } });
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "banned" } });
    r.ok(msg.status === 403, `Expected 403 for banned user, got ${msg.status}`);
  });

  await r.test("W.8", "User who never joined cannot send to a private room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.8 private", preset: "private_chat" } });
    r.status(create.status, 200, "W.8 create");
    const privateRoom = (create.body as any).room_id as string;
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(privateRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "outsider" } });
    r.ok(msg.status === 403, `Expected 403 for non-member, got ${msg.status}`);
  });

  await r.test("W.9", "Banned user cannot set state events in the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.9 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.9 create");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC, reason: "W.9 ban" } });
    const stateRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/state/m.room.topic`,
      { token: tokenC, body: { topic: "banned user topic" } });
    r.ok(stateRes.status === 403, `Expected 403 for banned user state send, got ${stateRes.status}`);
  });

  await r.test("W.10", "Sending a message to a non-existent room ID returns 403 or 404", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(`!nonexistent_${RUN_ID}:localhost`)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "ghost" } });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404, got ${res.status}`);
  });

  await r.test("W.11", "User who never joined cannot set state on a private room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.11 exclusive", preset: "private_chat" } });
    r.status(create.status, 200, "W.11 create");
    const exclusiveRoom = (create.body as any).room_id as string;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(exclusiveRoom)}/state/m.room.topic`,
      { token: tokenC, body: { topic: "outsider topic" } });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403/404 for outsider state, got ${res.status}`);
  });

  await r.test("W.12", "User B (level 0) cannot unban User C (requires ban power level)", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.12 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.12 create");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenB });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC });
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(wRoom)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC, reason: "W.12 ban" } });
    const unban = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/unban`,
      { token: tokenB, body: { user_id: userIdC } });
    r.ok(unban.status === 403, `Expected 403 for level-0 unban attempt, got ${unban.status}`);
  });
}

// ============================================================================
// MAIN
// ============================================================================

async function runServer(serverUrl: string): Promise<void> {
  const line = "=".repeat(60);
  console.log(`\n${line}\nSERVER: ${serverUrl}\n${line}`);

  const runner = new TestRunner();
  let state: ServerState;
  try {
    state = await setup(serverUrl);
  } catch (err) {
    console.error(`SETUP FAILED — skipping server: ${err}`);
    return;
  }

  const sections: [string, (s: ServerState, r: TestRunner) => Promise<void>][] = [
    ["§1: Seeing Messages",          section1],
    ["§2: Posting a Message",        section2],
    ["§3: Starting a New Room",      section3],
    ["§4: Setting Permissions",      section4],
    ["§5: Session & Auth",           section5],
    ["Supplemental X: Redaction",    sectionRedaction],
    ["Supplemental S: Sync",         sectionSync],
    ["Supplemental V: State Res.",   sectionStateResolution],
    ["Supplemental W: Adv. Auth",    sectionAdvancedAuth],
  ];

  for (const [label, fn] of sections) {
    try {
      await fn(state, runner);
    } catch (err) {
      console.error(`  ${label} CRASHED — skipping: ${err}`);
    }
  }

  const { passed, failed, results } = runner.summary();
  console.log(`\n--- Results for ${serverUrl} ---`);
  console.log(`Passed: ${passed} / ${passed + failed}`);
  if (failed > 0) {
    console.log("Failed:");
    for (const res of results.filter(res => !res.passed)) {
      console.log(`  FAIL ${res.id}: ${res.name}`);
      console.log(`       -> ${res.message}`);
    }
  }
}

async function main(): Promise<void> {
  if (SERVER_URLS.length === 0) {
    console.error("No servers configured.");
    process.exit(1);
  }
  for (const url of SERVER_URLS) {
    await runServer(url);
  }
}

main().catch(console.error);
