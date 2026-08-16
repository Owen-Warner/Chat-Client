#!/usr/bin/env npx tsx
/**
 * server-tests-all.ts
 * Comprehensive reference test suite — every test written across all scripts.
 *
 * Sections and their origins:
 *   1  Seeing Messages              (v2)
 *   2  Posting a Message            (v2)
 *   3  Starting a New Thread        (v2)
 *   4  Permissions                  (v2)
 *   5  Session and Auth             (v2)
 *   6  Summary (custom endpoint)    (v2 — all expected to fail, not Matrix API)
 *   7  Banning                      (v2)
 *   8  Message Types                (v2)
 *   9  Sync                         (v2)
 *   10 Room State                   (v2)
 *   11 Registration / Invite Flows  (v2)
 *   D  Room Directory / Redaction   (reference.ts)
 *   E  Profile API                  (reference.ts)
 *   F  Account Data                 (reference.ts)
 *   G  Message Editing              (reference.ts)
 *   V  State Resolution (extended)  (v3)
 *   W  Advanced Auth / Conflict     (v3)
 *   X  New/unique tests             (failures.ts)
 *
 * Usage: npx tsx server-tests-all.ts
 * Requires: Node 18+ (built-in fetch)
 */

// ============================================================================
// CONFIGURATION
// ============================================================================

const SERVER_URLS: string[] = [
  "http://1970-kf-vm1.cs.brown.edu:8011",
  "http://1970-kf-vm1.cs.brown.edu:8012",
];

const RUN_ID = Date.now().toString(36);
const USER_A = { username: `test_usera_${RUN_ID}`, password: "passwordA123!" };
const USER_B = { username: `test_userb_${RUN_ID}`, password: "passwordB123!" };
const USER_C = { username: `test_userc_${RUN_ID}`, password: "passwordC123!" };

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
  msg1Id: string;
  msg2Id: string;
  msg3Id: string;
  msg2Ts: number;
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

    if (response.status !== 429) {
      return { status: response.status, body };
    }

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
// TEST RUNNER
// ============================================================================

class TestRunner {
  private results: TestResult[] = [];

  async test(id: string, name: string, fn: () => Promise<void>): Promise<void> {
    try {
      await fn();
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
    body: {
      name: "Thread 1",
      preset: "public_chat",
      initial_state: [{ type: "m.room.history_visibility", content: { history_visibility: "shared" } }],
    },
  });
  if (createRoom.status !== 200) throw new Error(`Create Room 1 failed: ${JSON.stringify(createRoom.body)}`);
  const room1Id = (createRoom.body as any).room_id as string;

  for (const [token, name] of [[b.token, "B"], [c.token, "C"]] as const) {
    const j = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token });
    if (j.status !== 200) throw new Error(`User ${name} join failed: ${JSON.stringify(j.body)}`);
  }

  async function post(body: string) {
    const r = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: a.token, body: { msgtype: "m.text", body } });
    if (r.status !== 200) throw new Error(`Post message failed: ${JSON.stringify(r.body)}`);
    return (r.body as any).event_id as string;
  }

  const msg1Id = await post("Message one from User A");
  await new Promise(r => setTimeout(r, 50));
  const msg2Id = await post("Message two from User A");
  await new Promise(r => setTimeout(r, 50));
  const msg3Id = await post("Message three from User A");

  const msgsRes = await req(baseUrl, "GET",
    `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`,
    { token: a.token });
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
// BASELINE RESTORE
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

async function section1(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, userIdB, room1Id, msg1Id, msg2Ts } = state;
  console.log("\n--- Section 1: Seeing Messages ---");

  await r.test("W1.1", "GET messages as User A contains the 3 posted messages", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W1.1");
    const msgs = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(msgs.length >= 3, `Expected >= 3 messages, got ${msgs.length}`);
  });

  await r.test("W1.2", "Messages dir=f have strictly ascending timestamps", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W1.2");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    for (let i = 1; i < chunk.length; i++) {
      r.ok(chunk[i].origin_server_ts >= chunk[i - 1].origin_server_ts,
        `Timestamps not ascending at index ${i}`);
    }
  });

  await r.test("W1.3", "limit=1 with dir=f returns exactly 1 event", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=1`, { token: tokenA });
    r.status(res.status, 200, "W1.3");
    // Check raw chunk length — limit=1 caps total events returned, not just m.room.message events.
    // State events (e.g. m.room.member) count against the limit and can appear before messages.
    const chunk = (res.body as any).chunk as any[];
    r.ok(chunk.length === 1, `Expected 1 event with limit=1, got ${chunk.length}`);
  });

  await r.test("W1.4", "Paginating to 2nd message timestamp returns only 1st message", async () => {
    // timestamp_to_event returns { event_id, origin_server_ts } — no pagination token.
    // Use context/{eventId}?limit=0 to get the pagination token just before msg2.
    const tsRes = await req(baseUrl, "GET",
      `/_matrix/client/v1/rooms/${enc(room1Id)}/timestamp_to_event?ts=${msg2Ts}&dir=b`,
      { token: tokenA });
    r.status(tsRes.status, 200, "W1.4 timestamp_to_event");
    const anchorEventId = (tsRes.body as any).event_id as string;
    r.ok(!!anchorEventId, "timestamp_to_event returned no event_id");

    const ctxRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/context/${enc(anchorEventId)}?limit=0`,
      { token: tokenA });
    r.status(ctxRes.status, 200, "W1.4 context");
    const paginationToken = (ctxRes.body as any).start as string;
    r.ok(!!paginationToken, "context returned no start token");

    const msgRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=10&to=${enc(paginationToken)}`,
      { token: tokenA });
    r.status(msgRes.status, 200, "W1.4 messages");
    const chunk = ((msgRes.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(chunk.length === 1 && chunk[0].event_id === msg1Id,
      `Expected only msg1, got ${chunk.length} events (first: ${chunk[0]?.event_id})`);
  });

  await r.test("W1.5", "Edit event in chunk; original has unsigned.m.relations.m.replace", async () => {
    const editRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      {
        token: tokenA,
        body: {
          msgtype: "m.text", body: "* edited",
          "m.relates_to": { rel_type: "m.replace", event_id: msg1Id,
            "m.new_content": { msgtype: "m.text", body: "edited" } },
        },
      });
    r.status(editRes.status, 200, "W1.5 send edit");

    const msgsRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(msgsRes.status, 200, "W1.5 get messages");
    const chunk = (msgsRes.body as any).chunk as any[];

    const editEvent = chunk.find((e: any) =>
      e["m.relates_to"]?.rel_type === "m.replace" && e["m.relates_to"]?.event_id === msg1Id);
    r.ok(!!editEvent, "Edit event not found in chunk");

    const original = chunk.find((e: any) => e.event_id === msg1Id);
    r.ok(!!original?.unsigned?.["m.relations"]?.["m.replace"],
      "Original event missing unsigned.m.relations.m.replace");
  });

  await r.test("W1.6", "Joined User B can get messages", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 200, "W1.6");
  });

  await r.test("C1.1", "Kicked User B gets 403 M_FORBIDDEN on messages", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 403, "C1.1");
    r.errcode(res.body, "M_FORBIDDEN", "C1.1");
  });

  await r.test("C1.2", "Invite + rejoin restores read access for User B", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdB } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenB });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 200, "C1.2");
  });

  await r.test("C1.3", "Kicking User B again removes read access", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 403, "C1.3");
    r.errcode(res.body, "M_FORBIDDEN", "C1.3");
  });

  await r.test("C1.4", "Non-existent roomId returns 403 or 404", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc("!nonexistent:server")}/messages?dir=f&limit=50`,
      { token: tokenA });
    r.ok(res.status === 403 || res.status === 404, `Expected 403 or 404, got ${res.status}`);
  });

  await r.test("C1.5", "No Authorization header returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`);
    r.status(res.status, 401, "C1.5");
    r.errcode(res.body, "M_MISSING_TOKEN", "C1.5");
  });

  await r.test("C1.6", "Redacted event has content:{} and unsigned.redacted_because set", async () => {
    const postRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "throwaway" } });
    r.status(postRes.status, 200, "C1.6 post");
    const throwawayId = (postRes.body as any).event_id as string;

    const redactRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(throwawayId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "test" } });
    r.status(redactRes.status, 200, "C1.6 redact");

    const msgsRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    const chunk = (msgsRes.body as any).chunk as any[];
    const redacted = chunk.find((e: any) => e.event_id === throwawayId);
    r.ok(!!redacted, "Redacted event absent from chunk (should be tombstone, not deleted)");
    r.ok(Object.keys(redacted.content ?? {}).length === 0,
      `Redacted event content not empty: ${JSON.stringify(redacted.content)}`);
    r.ok(!!redacted.unsigned?.redacted_because,
      "Redacted event missing unsigned.redacted_because");
  });
}


async function section2(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, userIdA, userIdB, room1Id } = state;
  console.log("\n--- Section 2: Posting a Message ---");

  let userBMsgId: string;

  await r.test("W2.1", "User B posts a message and gets a non-null event_id", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "hello from B" } });
    r.status(res.status, 200, "W2.1");
    userBMsgId = (res.body as any).event_id as string;
    r.ok(!!userBMsgId, "event_id is null or missing");
  });

  await r.test("W2.2", "Most recent message (dir=b, limit=1) is User B's message", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=b&limit=1`, { token: tokenA });
    r.status(res.status, 200, "W2.2");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(chunk.length >= 1, "No messages returned");
    r.ok(chunk[0].event_id === userBMsgId,
      `Most recent event is ${chunk[0].event_id}, expected ${userBMsgId}`);
  });

  await r.test("W2.3", "User B's message appears last in dir=f listing", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W2.3");
    const chunk = ((res.body as any).chunk as any[]).filter((e: any) => e.type === "m.room.message");
    r.ok(chunk.length >= 1, "No messages returned");
    r.ok(chunk[chunk.length - 1].event_id === userBMsgId, "User B's message is not last");
  });

  await r.test("W2.4", "sender field on User B's event equals userIdB", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(res.status, 200, "W2.4");
    const event = ((res.body as any).chunk as any[]).find((e: any) => e.event_id === userBMsgId);
    r.ok(!!event, "User B's event not found");
    r.ok(event.sender === userIdB, `sender is ${event.sender}, expected ${userIdB}`);
  });

  await r.test("C2.1", "events_default:50 prevents User B (level 0) from posting", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "blocked" } });
    r.status(res.status, 403, "C2.1");
    r.errcode(res.body, "M_FORBIDDEN", "C2.1");
  });

  await r.test("C2.2", "Kicked User B cannot post", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "blocked" } });
    r.status(res.status, 403, "C2.2");
    r.errcode(res.body, "M_FORBIDDEN", "C2.2");
  });

  await r.test("C2.3", "POST with empty body returns 400 M_BAD_JSON or M_MISSING_PARAM", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.ok(res.status === 400, `Expected 400, got ${res.status}`);
    const code = (res.body as any).errcode;
    r.ok(code === "M_BAD_JSON" || code === "M_MISSING_PARAM",
      `Expected M_BAD_JSON or M_MISSING_PARAM, got ${code}`);
  });

  await r.test("C2.4", "Post to non-existent roomId returns 403 or 404", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc("!nonexistent:server")}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "hello" } });
    r.ok(res.status === 403 || res.status === 404, `Expected 403 or 404, got ${res.status}`);
  });

  await r.test("C2.5", "Post with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { body: { msgtype: "m.text", body: "hello" } });
    r.status(res.status, 401, "C2.5");
    r.errcode(res.body, "M_MISSING_TOKEN", "C2.5");
  });

  await r.test("C2.6", "User A (level 100) can post even with events_default:50", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "admin bypass" } });
    r.status(res.status, 200, "C2.6");
  });
}


async function section3(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenB, tokenC, userIdB } = state;
  console.log("\n--- Section 3: Starting a New Room ---");

  let room2Id: string;

  await r.test("W3.1", "User B creates Room 2 and gets a non-null room_id", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenB, body: { name: "Thread 2", preset: "public_chat" } });
    r.status(res.status, 200, "W3.1");
    room2Id = (res.body as any).room_id as string;
    r.ok(!!room2Id, "room_id is null or missing");
  });

  await r.test("W3.2", "User B has power level 100 in Room 2", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.power_levels`, { token: tokenB });
    r.status(res.status, 200, "W3.2");
    const level = (res.body as any).users?.[userIdB];
    r.ok(level === 100, `User B power level is ${level}, expected 100`);
  });

  await r.test("W3.3", "Room 2 join_rule is public", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.join_rules`, { token: tokenB });
    r.status(res.status, 200, "W3.3");
    r.ok((res.body as any).join_rule === "public",
      `join_rule is ${(res.body as any).join_rule}, expected public`);
  });

  await r.test("W3.4", "Room 2 events_default is 0", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.power_levels`, { token: tokenB });
    r.status(res.status, 200, "W3.4");
    r.ok((res.body as any).events_default === 0,
      `events_default is ${(res.body as any).events_default}, expected 0`);
  });

  await r.test("W3.5", "Room 2 appears in User B's joined_rooms", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenB });
    r.status(res.status, 200, "W3.5");
    r.ok(((res.body as any).joined_rooms as string[]).includes(room2Id),
      `Room 2 not in User B's joined_rooms`);
  });

  await r.test("W3.6", "Room 2 name state equals Thread 2", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.name`, { token: tokenB });
    r.status(res.status, 200, "W3.6");
    r.ok((res.body as any).name === "Thread 2",
      `name is ${(res.body as any).name}, expected Thread 2`);
  });

  await r.test("C3.1", "createRoom with invalid alias returns 400 M_UNKNOWN or M_INVALID_PARAM", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenB, body: { room_alias_name: "invalid alias with spaces" } });
    r.ok(res.status === 400, `Expected 400, got ${res.status}`);
    const code = (res.body as any).errcode;
    r.ok(code === "M_UNKNOWN" || code === "M_INVALID_PARAM",
      `Expected M_UNKNOWN or M_INVALID_PARAM, got ${code}`);
  });

  await r.test("C3.2", "createRoom with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { body: { name: "unauth room" } });
    r.status(res.status, 401, "C3.2");
    r.errcode(res.body, "M_MISSING_TOKEN", "C3.2");
  });

  await r.test("C3.3", "Room 2 absent from User C's joined_rooms when set to invite-only", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room2Id)}/state/m.room.join_rules`,
      { token: tokenB, body: { join_rule: "invite" } });
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenC });
    r.status(res.status, 200, "C3.3");
    r.ok(!((res.body as any).joined_rooms as string[]).includes(room2Id),
      `Room 2 unexpectedly in User C's joined_rooms`);
  });

  await r.test("C3.4", "Room 2 still in User B's joined_rooms after setting invite-only", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/joined_rooms", { token: tokenB });
    r.status(res.status, 200, "C3.4");
    r.ok(((res.body as any).joined_rooms as string[]).includes(room2Id),
      `Room 2 missing from User B's joined_rooms after setting invite-only`);
  });

  // Note: Room 2 is not deleted (no admin API available). It persists on the server.
}


async function section4(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Section 4: Permissions ---");

  // Local setup: create Room T as User B (invite-only, events_default:50)
  const roomTRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom", {
    token: tokenB,
    body: {
      name: "Thread T", preset: "private_chat",
      initial_state: [{
        type: "m.room.power_levels",
        content: { events_default: 50, users: { [userIdB]: 100 }, users_default: 0 },
      }],
    },
  });
  if (roomTRes.status !== 200) throw new Error(`Create Room T failed: ${JSON.stringify(roomTRes.body)}`);
  // Room T is created but not deleted after (no admin API). It persists on the server.

  await r.test("W4.1", "Kick User C and set join_rule:invite on Room 1", async () => {
    const kick = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC } });
    r.status(kick.status, 200, "W4.1 kick");
    const setJoin = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`,
      { token: tokenA, body: { join_rule: "invite" } });
    r.status(setJoin.status, 200, "W4.1 set join_rules");
    const getJoin = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`, { token: tokenA });
    r.ok((getJoin.body as any).join_rule === "invite", "join_rule not set to invite");
  });

  await r.test("W4.2", "Non-member User C gets 403 M_FORBIDDEN on messages", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(res.status, 403, "W4.2");
    r.errcode(res.body, "M_FORBIDDEN", "W4.2");
  });

  await r.test("W4.3", "Explicit invite lets User C rejoin and read messages", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(res.status, 200, "W4.3");
  });

  await r.test("W4.4", "Kicking User C again removes read access", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(res.status, 403, "W4.4");
  });

  await r.test("W4.5", "Member User C with events_default:50 can read but not post", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });

    const readRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenC });
    r.status(readRes.status, 200, "W4.5 read");

    const postRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "blocked" } });
    r.status(postRes.status, 403, "W4.5 post");
    r.errcode(postRes.body, "M_FORBIDDEN", "W4.5 post");
  });

  await r.test("W4.6", "User A (level 100) reads and posts with invite+events_default:50", async () => {
    const readRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenA });
    r.status(readRes.status, 200, "W4.6 read");
    const postRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "admin bypass" } });
    r.status(postRes.status, 200, "W4.6 post");
  });

  await r.test("W4.7", "Non-member User C cannot post even with elevated power level in users map", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdC]: 100 }, users_default: 0, events_default: 50, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "blocked" } });
    r.status(res.status, 403, "W4.7");
    r.errcode(res.body, "M_FORBIDDEN", "W4.7");
  });

  await r.test("C4.1", "User B (non-admin) cannot set power levels on Room 1", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.status(res.status, 403, "C4.1");
    r.errcode(res.body, "M_FORBIDDEN", "C4.1");
  });

  await r.test("C4.2", "Removing User C from users map reverts them to users_default:0", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdC]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenA });
    r.status(res.status, 200, "C4.2");
    r.ok(!(userIdC in ((res.body as any).users ?? {})),
      `User C still present in users map`);
  });

  await r.test("C4.3", "PUT power_levels on non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc("!nonexistent:server")}/state/m.room.power_levels`,
      { token: tokenA, body: { users: {} } });
    r.ok(res.status === 403 || res.status === 404, `Expected 403 or 404, got ${res.status}`);
  });

  await r.test("C4.4", "Non-member User C cannot read power_levels state", async () => {
    // User C is non-member from W4.7
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`, { token: tokenC });
    r.status(res.status, 403, "C4.4");
    r.errcode(res.body, "M_FORBIDDEN", "C4.4");
  });

  // C4.5 omitted — requires Synapse admin API (/_synapse/admin/v1/join/)
}


async function section5(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, userIdA, userIdB } = state;
  console.log("\n--- Section 5: Session and Auth ---");

  let currentTokenA = state.tokenA;
  let oldTokenA: string;

  await r.test("W5.1", "Login as User A returns access_token, user_id, device_id", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
    });
    r.status(res.status, 200, "W5.1");
    const b = res.body as any;
    r.ok(!!b.access_token, "access_token missing");
    r.ok(b.user_id === userIdA, `user_id is ${b.user_id}, expected ${userIdA}`);
    r.ok(!!b.device_id, "device_id missing");
    currentTokenA = b.access_token;
    state.tokenA = currentTokenA;
  });

  await r.test("W5.2", "whoami with User A's token returns userA", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: currentTokenA });
    r.status(res.status, 200, "W5.2");
    r.ok((res.body as any).user_id === userIdA,
      `user_id is ${(res.body as any).user_id}, expected ${userIdA}`);
  });

  await r.test("W5.3", "whoami with User B's token returns userB (session isolation)", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: state.tokenB });
    r.status(res.status, 200, "W5.3");
    r.ok((res.body as any).user_id === userIdB,
      `user_id is ${(res.body as any).user_id}, expected ${userIdB}`);
  });

  await r.test("W5.4", "Logout invalidates User A's token — whoami returns 401 M_UNKNOWN_TOKEN", async () => {
    oldTokenA = currentTokenA;
    const logout = await req(baseUrl, "POST", "/_matrix/client/v3/logout", { token: currentTokenA });
    r.status(logout.status, 200, "W5.4 logout");
    const whoami = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: oldTokenA });
    r.status(whoami.status, 401, "W5.4 whoami after logout");
    r.errcode(whoami.body, "M_UNKNOWN_TOKEN", "W5.4");
  });

  // Re-login User A (required after W5.4)
  const relogin = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
    body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
  });
  if (relogin.status !== 200) throw new Error(`Re-login User A failed after W5.4: ${JSON.stringify(relogin.body)}`);
  currentTokenA = (relogin.body as any).access_token as string;
  state.tokenA = currentTokenA;

  await r.test("C5.1", "Old (pre-logout) User A token returns 401 M_UNKNOWN_TOKEN", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: oldTokenA });
    r.status(res.status, 401, "C5.1");
    r.errcode(res.body, "M_UNKNOWN_TOKEN", "C5.1");
  });

  await r.test("C5.2", "Login with wrong password returns 401 or 403", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: "wrongpassword!" },
    });
    r.ok(res.status === 401 || res.status === 403, `Expected 401 or 403, got ${res.status}`);
    const code = (res.body as any).errcode;
    r.ok(code === "M_FORBIDDEN" || code === "M_UNAUTHORIZED",
      `Expected M_FORBIDDEN or M_UNAUTHORIZED, got ${code}`);
  });

  await r.test("C5.3", "whoami with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami");
    r.status(res.status, 401, "C5.3");
    r.errcode(res.body, "M_MISSING_TOKEN", "C5.3");
  });

  await r.test("C5.4", "Second login without logout gives a distinct, independently valid token", async () => {
    const login2 = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: USER_A.username }, password: USER_A.password },
    });
    r.status(login2.status, 200, "C5.4 second login");
    const token2 = (login2.body as any).access_token as string;
    r.ok(token2 !== currentTokenA, "Second login returned the same token");

    const w1 = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: currentTokenA });
    r.status(w1.status, 200, "C5.4 first token still valid");
    const w2 = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: token2 });
    r.status(w2.status, 200, "C5.4 second token valid");
  });

  await r.test("C5.5", "User B's token returns userB while User A is concurrently logged in", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/account/whoami", { token: state.tokenB });
    r.status(res.status, 200, "C5.5");
    r.ok((res.body as any).user_id === userIdB,
      `Expected ${userIdB}, got ${(res.body as any).user_id}`);
  });
}


async function section6(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenC, userIdC, room1Id } = state;
  console.log("\n--- Section 6: Summary ---");

  // Local setup: post a message to stale the summary
  await req(baseUrl, "PUT",
    `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
    { token: tokenA, body: { msgtype: "m.text", body: "Staling the summary for section 6" } });

  let w61Summary = "";
  let w63Summary = "";

  await r.test("W6.1", "POST summary on stale thread returns non-null summary and summaryUpToDate:true", async () => {
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`, { token: tokenA });
    r.status(res.status, 200, "W6.1");
    const data = (res.body as any).data;
    r.ok(!!data?.summary, "summary is null or missing");
    r.ok(data?.summaryUpToDate === true, `summaryUpToDate is ${data?.summaryUpToDate}`);
    w61Summary = data.summary;
  });

  await r.test("W6.2", "Calling summary again immediately returns same value (cache hit)", async () => {
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`, { token: tokenA });
    r.status(res.status, 200, "W6.2");
    const data = (res.body as any).data;
    r.ok(data?.summary === w61Summary, `Summary changed on cache hit — expected same value`);
    r.ok(data?.summaryUpToDate === true, "summaryUpToDate not true on cache hit");
  });

  await r.test("W6.3", "New message invalidates cache; next summary reflects new content", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "New message to invalidate summary" } });
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`, { token: tokenA });
    r.status(res.status, 200, "W6.3");
    const data = (res.body as any).data;
    r.ok(!!data?.summary, "summary is null");
    r.ok(data?.summaryUpToDate === true, "summaryUpToDate not true after regeneration");
    w63Summary = data.summary;
  });

  await r.test("W6.4", "Summary on empty room returns non-null summary and summaryUpToDate:true", async () => {
    const createRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "Thread 3", preset: "public_chat" } });
    r.status(createRes.status, 200, "W6.4 createRoom");
    const room3Id = (createRes.body as any).room_id as string;

    const sumRes = await req(baseUrl, "POST", `/threads/${enc(room3Id)}/summary`, { token: tokenA });
    r.status(sumRes.status, 200, "W6.4 summary");
    const data = (sumRes.body as any).data;
    r.ok(!!data?.summary, "summary null for empty room");
    r.ok(data?.summaryUpToDate === true, "summaryUpToDate not true for empty room");

    // Note: Room 3 is not deleted (no admin API available). It persists on the server.
  });

  await r.test("C6.1", "Non-member User C gets PERMISSION_DENIED on summary", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.join_rules`,
      { token: tokenA, body: { join_rule: "invite" } });
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`, { token: tokenC });
    r.status(res.status, 403, "C6.1");
    r.ok((res.body as any).error?.code === "PERMISSION_DENIED",
      `Expected PERMISSION_DENIED, got ${JSON.stringify((res.body as any).error)}`);
  });

  await r.test("C6.2", "Summary on non-existent thread returns THREAD_NOT_FOUND", async () => {
    const res = await req(baseUrl, "POST", `/threads/${enc("!nonexistent:server")}/summary`,
      { token: tokenA });
    r.ok(
      (res.body as any).error?.code === "THREAD_NOT_FOUND" || res.status === 404,
      `Expected THREAD_NOT_FOUND, got status ${res.status} body ${JSON.stringify(res.body)}`);
  });

  await r.test("C6.3", "Summary with no Authorization returns UNAUTHORIZED", async () => {
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`);
    r.ok(res.status === 401, `Expected 401, got ${res.status}`);
    const b = res.body as any;
    r.ok(b.error?.code === "UNAUTHORIZED" || b.errcode === "M_MISSING_TOKEN",
      `Expected UNAUTHORIZED, got ${JSON.stringify(b)}`);
  });

  await r.test("C6.4", "W6.3 summary differs from W6.1 summary (regenerated, not appended or stale)", async () => {
    r.ok(!!w63Summary && w63Summary !== w61Summary,
      `W6.3 and W6.1 summaries are identical — server may not have regenerated`);
  });

  await r.test("C6.5", "Room admin (User A) can get summary with invite-only join_rule active", async () => {
    // join_rule is still invite from C6.1
    const res = await req(baseUrl, "POST", `/threads/${enc(room1Id)}/summary`, { token: tokenA });
    r.status(res.status, 200, "C6.5");
  });
}


async function section7(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdB, room1Id } = state;
  console.log("\n--- Section 7: Banning ---");

  await r.test("W7.1", "Banned User B gets 403 M_FORBIDDEN on messages", async () => {
    const ban = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/ban`,
      { token: tokenA, body: { user_id: userIdB } });
    r.status(ban.status, 200, "W7.1 ban");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(res.status, 403, "W7.1 messages");
    r.errcode(res.body, "M_FORBIDDEN", "W7.1");
  });

  await r.test("W7.2", "Banned User B cannot rejoin even when invited", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdB } });
    const join = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenB });
    r.ok(join.status === 403 || join.status === 401,
      `Expected 403/401 for banned user rejoining, got ${join.status}`);
  });

  await r.test("W7.3", "Unbanned User B can rejoin and read messages", async () => {
    const unban = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
      { token: tokenA, body: { user_id: userIdB } });
    r.status(unban.status, 200, "W7.3 unban");
    const join = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenB });
    r.status(join.status, 200, "W7.3 join");
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(msgs.status, 200, "W7.3 read after unban");
  });

  await r.test("C7.1", "User C (non-admin) cannot ban User B", async () => {
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/ban`,
      { token: tokenC, body: { user_id: userIdB } });
    r.status(res.status, 403, "C7.1");
    r.errcode(res.body, "M_FORBIDDEN", "C7.1");
  });

  await r.test("C7.2", "Ban from non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc("!nonexistent:server")}/ban`,
      { token: tokenA, body: { user_id: userIdB } });
    r.ok(res.status === 403 || res.status === 404, `Expected 403 or 404, got ${res.status}`);
  });

  await r.test("C7.3", "Ban with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/ban`,
      { body: { user_id: userIdB } });
    r.status(res.status, 401, "C7.3");
    r.errcode(res.body, "M_MISSING_TOKEN", "C7.3");
  });
}


async function section8(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, room1Id } = state;
  console.log("\n--- Section 8: Message Types and Idempotency ---");

  await r.test("W8.1", "m.notice message type accepted and appears in timeline", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.notice", body: "notice message" } });
    r.status(res.status, 200, "W8.1 send");
    const eventId = (res.body as any).event_id as string;
    r.ok(!!eventId, "event_id missing");
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=200`, { token: tokenA });
    r.status(msgs.status, 200, "W8.1 get");
    const chunk = (msgs.body as any).chunk as any[];
    r.ok(chunk.some((e: any) => e.event_id === eventId), "m.notice event not found in timeline");
  });

  await r.test("W8.2", "m.emote message type accepted and appears in timeline", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.emote", body: "does a thing" } });
    r.status(res.status, 200, "W8.2 send");
    const eventId = (res.body as any).event_id as string;
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=200`, { token: tokenA });
    const chunk = (msgs.body as any).chunk as any[];
    r.ok(chunk.some((e: any) => e.event_id === eventId), "m.emote event not found in timeline");
  });

  await r.test("W8.3", "Same transaction ID returns same event_id (idempotency)", async () => {
    const txnId = nextTxnId();
    const res1 = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${txnId}`,
      { token: tokenA, body: { msgtype: "m.text", body: "idempotent message" } });
    r.status(res1.status, 200, "W8.3 first send");
    const eventId1 = (res1.body as any).event_id as string;
    const res2 = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${txnId}`,
      { token: tokenA, body: { msgtype: "m.text", body: "idempotent message" } });
    r.status(res2.status, 200, "W8.3 second send");
    const eventId2 = (res2.body as any).event_id as string;
    r.ok(eventId1 === eventId2,
      `Expected same event_id for same txnId, got ${eventId1} vs ${eventId2}`);
  });

  await r.test("W8.4", "Different transaction IDs produce different event IDs", async () => {
    const res1 = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "message alpha" } });
    r.status(res1.status, 200, "W8.4 first");
    const res2 = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "message beta" } });
    r.status(res2.status, 200, "W8.4 second");
    r.ok((res1.body as any).event_id !== (res2.body as any).event_id,
      "Different txnIds produced the same event_id");
  });

  await r.test("C8.1", "Custom/unknown msgtype is accepted by the server", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "com.example.custom", body: "custom type" } });
    r.status(res.status, 200, "C8.1");
  });

  await r.test("C8.2", "Message body content is preserved exactly as sent", async () => {
    const content = "Exact content: unicode \u00e9\u00e0\u00fc special chars & <tags>!";
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: content } });
    r.status(res.status, 200, "C8.2 send");
    const eventId = (res.body as any).event_id as string;
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/messages?dir=f&limit=200`, { token: tokenA });
    const chunk = (msgs.body as any).chunk as any[];
    const event = chunk.find((e: any) => e.event_id === eventId);
    r.ok(!!event, "Sent event not found in messages");
    r.ok(event.content?.body === content,
      `Body mismatch: expected "${content}", got "${event.content?.body}"`);
  });
}


async function section9(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, room1Id } = state;
  console.log("\n--- Section 9: Sync ---");

  let nextBatch = "";

  await r.test("W9.1", "GET /sync?timeout=0 returns 200 with next_batch token", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/sync?timeout=0", { token: tokenA });
    r.status(res.status, 200, "W9.1");
    nextBatch = (res.body as any).next_batch as string;
    r.ok(!!nextBatch, "next_batch missing from sync response");
  });

  await r.test("W9.2", "Room 1 appears in sync joined rooms for User A", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/sync?timeout=0", { token: tokenA });
    r.status(res.status, 200, "W9.2");
    const rooms = (res.body as any).rooms?.join ?? {};
    r.ok(room1Id in rooms, `Room 1 (${room1Id}) not in sync joined rooms`);
  });

  await r.test("W9.3", "Incremental sync with since token contains newly posted event", async () => {
    if (!nextBatch) throw new Error("Skipping — nextBatch not set (W9.1 may have failed)");
    const postRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "sync test message" } });
    r.status(postRes.status, 200, "W9.3 post");
    const newEventId = (postRes.body as any).event_id as string;
    const syncRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/sync?timeout=0&since=${enc(nextBatch)}`, { token: tokenA });
    r.status(syncRes.status, 200, "W9.3 sync");
    const newNextBatch = (syncRes.body as any).next_batch as string;
    r.ok(!!newNextBatch && newNextBatch !== nextBatch, "next_batch unchanged after new event");
    const timeline = (syncRes.body as any).rooms?.join?.[room1Id]?.timeline?.events ?? [];
    r.ok(timeline.some((e: any) => e.event_id === newEventId),
      "Newly posted event not in incremental sync timeline");
  });

  await r.test("W9.4", "sync?timeout=0 returns promptly (under 5 seconds)", async () => {
    const start = Date.now();
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/sync?timeout=0", { token: tokenA });
    const elapsed = Date.now() - start;
    r.status(res.status, 200, "W9.4");
    r.ok(elapsed < 5000, `sync?timeout=0 took ${elapsed}ms — expected < 5000ms`);
  });

  await r.test("C9.1", "sync with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "GET", "/_matrix/client/v3/sync?timeout=0");
    r.status(res.status, 401, "C9.1");
    r.errcode(res.body, "M_MISSING_TOKEN", "C9.1");
  });

  await r.test("C9.2", "sync with invalid since token returns 400 or 401", async () => {
    const res = await req(baseUrl, "GET",
      "/_matrix/client/v3/sync?timeout=0&since=invalid_token_xyz", { token: tokenA });
    r.ok(res.status === 400 || res.status === 401,
      `Expected 400 or 401 for invalid since token, got ${res.status}`);
  });
}


async function section10(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdC, room1Id } = state;
  console.log("\n--- Section 10: Room State Events ---");

  await r.test("W10.1", "Set m.room.topic; GET returns the correct topic", async () => {
    const topic = "Test topic for diagnostics";
    const setRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA, body: { topic } });
    r.status(setRes.status, 200, "W10.1 set");
    const getRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`, { token: tokenA });
    r.status(getRes.status, 200, "W10.1 get");
    r.ok((getRes.body as any).topic === topic,
      `topic is "${(getRes.body as any).topic}", expected "${topic}"`);
  });

  await r.test("W10.2", "GET /rooms/{roomId}/state returns array including m.room.create and m.room.power_levels", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state`, { token: tokenA });
    r.status(res.status, 200, "W10.2");
    r.ok(Array.isArray(res.body), "state response is not an array");
    const types = (res.body as any[]).map((e: any) => e.type);
    r.ok(types.includes("m.room.create"), "m.room.create missing from state");
    r.ok(types.includes("m.room.power_levels"), "m.room.power_levels missing from state");
  });

  await r.test("W10.3", "Custom state event with state key can be set and retrieved", async () => {
    const stateKey = "com.example.test";
    const content = { value: "diagnostic-data-42" };
    const setRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/com.example.diagnostic/${enc(stateKey)}`,
      { token: tokenA, body: content });
    r.status(setRes.status, 200, "W10.3 set");
    const getRes = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/com.example.diagnostic/${enc(stateKey)}`,
      { token: tokenA });
    r.status(getRes.status, 200, "W10.3 get");
    r.ok((getRes.body as any).value === content.value,
      `value is "${(getRes.body as any).value}", expected "${content.value}"`);
  });

  await r.test("W10.4", "Setting a state event again replaces the previous value", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA, body: { topic: "first topic" } });
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA, body: { topic: "second topic" } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`, { token: tokenA });
    r.status(res.status, 200, "W10.4");
    r.ok((res.body as any).topic === "second topic",
      `Expected "second topic", got "${(res.body as any).topic}"`);
  });

  await r.test("C10.1", "Kicked (non-member) User C cannot GET full room state list", async () => {
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdC } });
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state`, { token: tokenC });
    r.status(res.status, 403, "C10.1");
    r.errcode(res.body, "M_FORBIDDEN", "C10.1");
  });

  await r.test("C10.2", "Non-admin User B cannot set m.room.topic state event", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenB, body: { topic: "user b topic" } });
    r.status(res.status, 403, "C10.2");
    r.errcode(res.body, "M_FORBIDDEN", "C10.2");
  });

  await r.test("C10.3", "GET state for non-existent room returns 403 or 404", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc("!nonexistent:server")}/state`, { token: tokenA });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404, got ${res.status}`);
  });
}


async function section11(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenC, userIdA, userIdB, room1Id } = state;
  const serverName = userIdA.split(":")[1]; // e.g. "server3.internal"
  console.log("\n--- Section 11: Registration, Login, and Invite Flows ---");

  await r.test("W11.1", "Registering an already-taken username returns M_USER_IN_USE", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/register", {
      body: { username: USER_A.username, password: USER_A.password, auth: { type: "m.login.dummy" } },
    });
    r.ok(res.status === 400, `Expected 400, got ${res.status}`);
    r.errcode(res.body, "M_USER_IN_USE", "W11.1");
  });

  await r.test("W11.2", "Login with non-existent username returns 401 or 403", async () => {
    const res = await req(baseUrl, "POST", "/_matrix/client/v3/login", {
      body: { type: "m.login.password", identifier: { type: "m.id.user", user: `nosuchuser_${RUN_ID}` }, password: "somepassword!" },
    });
    r.ok(res.status === 401 || res.status === 403,
      `Expected 401 or 403, got ${res.status}`);
  });

  await r.test("W11.3", "User can join a public room without an explicit invite", async () => {
    const createRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "Public open room", preset: "public_chat" } });
    r.status(createRes.status, 200, "W11.3 create");
    const pubRoomId = (createRes.body as any).room_id as string;
    const joinRes = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(pubRoomId)}`, { token: tokenC });
    r.status(joinRes.status, 200, "W11.3 join");
  });

  await r.test("W11.4", "User cannot join an invite-only room without an invite", async () => {
    const createRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "Private room", preset: "private_chat" } });
    r.status(createRes.status, 200, "W11.4 create");
    const privRoomId = (createRes.body as any).room_id as string;
    const joinRes = await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(privRoomId)}`, { token: tokenC });
    r.status(joinRes.status, 403, "W11.4");
    r.errcode(joinRes.body, "M_FORBIDDEN", "W11.4");
  });

  await r.test("C11.1", "Inviting an already-joined member returns 400 or 403", async () => {
    // User B is a member after restore()
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdB } });
    r.ok(res.status === 400 || res.status === 403,
      `Expected 400 or 403 for already-joined user, got ${res.status}`);
  });

  await r.test("C11.2", "Inviting a non-existent local user returns 400, 403, or 404", async () => {
    const fakeUserId = `@nosuchuser_${RUN_ID}:${serverName}`;
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: fakeUserId } });
    r.ok(res.status === 400 || res.status === 403 || res.status === 404,
      `Expected 400/403/404, got ${res.status}`);
  });

  await r.test("C11.3", "Invite with no Authorization returns 401 M_MISSING_TOKEN", async () => {
    const res = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { body: { user_id: userIdB } });
    r.status(res.status, 401, "C11.3");
    r.errcode(res.body, "M_MISSING_TOKEN", "C11.3");
  });
}


async function sectionDiagnose(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, room1Id } = state;

  let pubRoomId = "";
  const pubRoomName = `Diag_Pub_${RUN_ID}`;

  await r.test("DA.1", "Public room (visibility:public) appears in /publicRooms immediately after creation", async () => {
    const createRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom", {
      token: tokenA,
      body: { name: pubRoomName, preset: "public_chat", visibility: "public" },
    });
    r.status(createRes.status, 200, "DA.1 create");
    pubRoomId = (createRes.body as any).room_id;
    r.ok(!!pubRoomId, "room_id missing from createRoom response");

    const dirRes = await req(baseUrl, "POST", "/_matrix/client/v3/publicRooms", {
      token: tokenA,
      body: { filter: { generic_search_term: pubRoomName } },
    });
    r.status(dirRes.status, 200, "DA.1 publicRooms");
    const chunk = (dirRes.body as any).chunk;
    r.ok(chunk.some((e: any) => e.room_id === pubRoomId),
      `Room ${pubRoomId} not found in /publicRooms — room directory indexing may be broken`);
  });

  await r.test("DA.2", "Directory entry for public room has room_id, name, and num_joined_members", async () => {
    if (!pubRoomId) throw new Error("Skipping — pubRoomId not set (DA.1 failed)");
    const dirRes = await req(baseUrl, "POST", "/_matrix/client/v3/publicRooms", {
      token: tokenA,
      body: { filter: { generic_search_term: pubRoomName } },
    });
    r.status(dirRes.status, 200, "DA.2");
    const entry = (dirRes.body as any).chunk.find((e: any) => e.room_id === pubRoomId);
    r.ok(!!entry, "Room not found in directory for field check");
    r.ok(!!entry.room_id, "room_id missing from directory entry");
    r.ok(!!entry.name, "name missing from directory entry");
    r.ok(typeof entry.num_joined_members === "number",
      `num_joined_members missing or not a number: ${JSON.stringify(entry.num_joined_members)}`);
  });

  await r.test("DA.3", "Explicitly setting visibility:public via /directory/list/room adds room to directory", async () => {
    const name = `Diag_Late_${RUN_ID}`;
    const createRes = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom", {
      token: tokenA,
      body: { name, preset: "public_chat" },
    });
    r.status(createRes.status, 200, "DA.3 create");
    const lateRoomId = (createRes.body as any).room_id;

    const setRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/directory/list/room/${enc(lateRoomId)}`,
      { token: tokenA, body: { visibility: "public" } });
    r.status(setRes.status, 200, "DA.3 set visibility:public");

    const dirRes = await req(baseUrl, "POST", "/_matrix/client/v3/publicRooms", {
      token: tokenA,
      body: { filter: { generic_search_term: name } },
    });
    r.status(dirRes.status, 200, "DA.3 publicRooms");
    const chunk = (dirRes.body as any).chunk;
    r.ok(chunk.some((e: any) => e.room_id === lateRoomId),
      `Room not found after explicit /directory/list/room PUT — endpoint may be a no-op`);
  });

  await r.test("DA.4", "Setting visibility:private via /directory/list/room removes room from directory", async () => {
    if (!pubRoomId) throw new Error("Skipping — pubRoomId not set (DA.1 failed)");
    const setRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/directory/list/room/${enc(pubRoomId)}`,
      { token: tokenA, body: { visibility: "private" } });
    r.status(setRes.status, 200, "DA.4 set visibility:private");

    const dirRes = await req(baseUrl, "POST", "/_matrix/client/v3/publicRooms", {
      token: tokenA,
      body: { filter: { generic_search_term: pubRoomName } },
    });
    r.status(dirRes.status, 200, "DA.4 publicRooms");
    const chunk = (dirRes.body as any).chunk;
    r.ok(!chunk.some((e: any) => e.room_id === pubRoomId),
      "Room still appears in /publicRooms after setting visibility:private");
  });

  await r.test("DB.1", "Redacting a non-existent event_id returns 404 or 400", async () => {
    const fakeId = `$totally_fake_event_${RUN_ID}`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(fakeId)}/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.ok(res.status === 404 || res.status === 400,
      `Expected 404 or 400 for non-existent event, got ${res.status}`);
  });

  await r.test("DB.2", "Redacting a non-existent event with a reason also returns 404 or 400", async () => {
    const fakeId = `$also_fake_event_${RUN_ID}`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(fakeId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "testing lax validation" } });
    r.ok(res.status === 404 || res.status === 400,
      `Expected 404 or 400 for non-existent event (with reason), got ${res.status}`);
  });

  await r.test("DB.3", "Redacting an event in a non-existent room returns 403 or 404", async () => {
    const fakeRoomId = `!nonexistent_room_${RUN_ID}:server`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(fakeRoomId)}/redact/${enc("$fake_event")}/${nextTxnId()}`,
      { token: tokenA, body: {} });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403 or 404 for redaction in non-existent room, got ${res.status}`);
  });
}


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

  await r.test("E.5", "Another user can GET a user's profile without auth (unauthenticated)", async () => {
    const res = await req(baseUrl, "GET", `/_matrix/client/v3/profile/${enc(userIdA)}`);
    r.ok(res.status === 200 || res.status === 401,
      `Expected 200 (public) or 401 (auth required), got ${res.status}`);
  });

  await r.test("E.6", "User cannot set another user's displayname", async () => {
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/profile/${enc(userIdA)}/displayname`,
      { token: tokenB, body: { displayname: "stolen name" } });
    r.ok(res.status === 403 || res.status === 401,
      `Expected 403 or 401 when User B sets User A's displayname, got ${res.status}`);
    // NOTE: both servers return 400 here — likely a missing auth check bug
  });

  await r.test("E.7", "Updated displayname is reflected in room membership state event", async () => {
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
    // NOTE: both servers fail — displayname in m.room.member is set at join time and not updated
  });
}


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

  await r.test("C.F1", "User cannot read another user's account data", async () => {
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
    r.ok(!!relations,
      `unsigned.m.relations.m.replace missing on original event`);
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

  await r.test("G.5", "Edit event itself is retrievable by event_id and has m.relates_to", async () => {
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

  await r.test("G.6", "User B cannot edit User A's message (replace event from wrong sender)", async () => {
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


async function sectionStateResolutionExtended(state: ServerState, r: TestRunner): Promise<void> {
  await restore(state);
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Section V: State Resolution (Extended) ---");

  await r.test("V.1", "m.room.member state for a joined user shows membership:join", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdB)}`,
      { token: tokenA });
    r.status(res.status, 200, "V.1 GET");
    r.ok((res.body as any).membership === "join",
      `membership is "${(res.body as any).membership}", expected "join"`);
  });

  await r.test("V.2", "m.room.member state reflects membership:leave after kick", async () => {
    const kick = await req(baseUrl, "POST",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB, reason: "V.2 test" } });
    r.status(kick.status, 200, "V.2 kick");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdB)}`,
      { token: tokenA });
    r.status(res.status, 200, "V.2 GET state");
    r.ok((res.body as any).membership === "leave" || (res.body as any).membership === "kick",
      `membership is "${(res.body as any).membership}", expected "leave" or "kick" after kick`);
  });

  await r.test("V.3", "PUT power_levels content round-trips: GET returns exactly what was PUT", async () => {
    const payload = {
      users: { [userIdA]: 100, [userIdB]: 25 },
      users_default: 10,
      events_default: 0,
      state_default: 50,
      ban: 50, kick: 50, redact: 50, invite: 0,
    };
    const put = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: payload });
    r.status(put.status, 200, "V.3 PUT");
    const get = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA });
    r.status(get.status, 200, "V.3 GET");
    const pl = get.body as any;
    r.ok(pl.users?.[userIdA] === 100, `users[A] is ${pl.users?.[userIdA]}, expected 100`);
    r.ok(pl.users?.[userIdB] === 25, `users[B] is ${pl.users?.[userIdB]}, expected 25`);
    r.ok(pl.users_default === 10, `users_default is ${pl.users_default}, expected 10`);
    r.ok(pl.state_default === 50, `state_default is ${pl.state_default}, expected 50`);
  });

  await r.test("V.4", "events map: setting m.room.topic to level 75 blocks User B at level 50", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenA,
        body: {
          users: { [userIdA]: 100, [userIdB]: 50 },
          users_default: 0, events_default: 0, state_default: 50,
          events: { "m.room.topic": 75 },
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenB, body: { topic: "should be blocked" } });
    r.ok(res.status === 403,
      `Expected 403 for User B (level 50) with event threshold 75, got ${res.status}`);
  });

  await r.test("V.5", "events map: User B at exactly the required event level can send the event", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenA,
        body: {
          users: { [userIdA]: 100, [userIdB]: 75 },
          users_default: 0, events_default: 0, state_default: 50,
          events: { "m.room.topic": 75 },
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenB, body: { topic: `exact_level_${RUN_ID}` } });
    r.ok(res.status === 200,
      `Expected 200 for User B at exactly the required level 75, got ${res.status}`);
  });

  await r.test("V.6", "events map is preserved in GET /state/m.room.power_levels after PUT", async () => {
    const pl = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA });
    r.status(pl.status, 200, "V.6 GET");
    const topicLevel = (pl.body as any).events?.["m.room.topic"];
    r.ok(topicLevel === 75,
      `events["m.room.topic"] is ${topicLevel}, expected 75`);
  });

  await r.test("V.7", "Banned user cannot rejoin even after an explicit invite", async () => {
    // Restore first so C is a member
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });
    // Ban C
    const ban = await req(baseUrl, "POST",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/ban`,
      { token: tokenA, body: { user_id: userIdC, reason: "V.7 test" } });
    r.status(ban.status, 200, "V.7 ban");
    // Invite C back
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/invite`,
      { token: tokenA, body: { user_id: userIdC } });
    // C attempts to join — must be blocked
    const join = await req(baseUrl, "POST",
      `/_matrix/client/v3/join/${enc(room1Id)}`, { token: tokenC });
    r.ok(join.status === 403,
      `Expected 403 for banned user rejoin attempt, got ${join.status}`);
  });

  await r.test("V.8", "m.room.member state shows membership:ban after ban", async () => {
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.member/${enc(userIdC)}`,
      { token: tokenA });
    r.status(res.status, 200, "V.8 GET");
    r.ok((res.body as any).membership === "ban",
      `membership is "${(res.body as any).membership}", expected "ban"`);
  });

  await r.test("C.V1", "User B cannot grant themselves or another user a level above their own", async () => {
    // Restore B to level 50
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenA,
        body: {
          users: { [userIdA]: 100, [userIdB]: 50 },
          users_default: 0, events_default: 0, state_default: 50,
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    // B tries to elevate themselves to 100
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenB,
        body: {
          users: { [userIdA]: 100, [userIdB]: 100 },
          users_default: 0, events_default: 0, state_default: 50,
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    r.ok(res.status === 403,
      `Expected 403 for self-elevation above current level, got ${res.status}`);
  });

  await r.test("C.V2", "Non-member cannot read GET /state of an invite-only room", async () => {
    // Create a fresh invite-only room that C is not in
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      {
        token: tokenA,
        body: { name: "private room V.C2", preset: "private_chat" },
      });
    r.status(create.status, 200, "C.V2 createRoom");
    const privateRoomId = (create.body as any).room_id as string;
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(privateRoomId)}/state`,
      { token: tokenC });
    r.ok(res.status === 403 || res.status === 404,
      `Expected 403/404 for non-member GET /state, got ${res.status}`);
  });

  await r.test("C.V3", "power_levels event type requires level matching the current power_levels sender level", async () => {
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenA,
        body: {
          users: { [userIdA]: 100, [userIdB]: 50 },
          users_default: 0, events_default: 0, state_default: 50,
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      {
        token: tokenB,
        body: {
          users: { [userIdA]: 50, [userIdB]: 50 },
          users_default: 0, events_default: 0, state_default: 50,
          ban: 50, kick: 50, redact: 50, invite: 0,
        },
      });
    r.ok(res.status === 403,
      `Expected 403 for User B attempting to reduce User A's level (above B's level), got ${res.status}`);
  });
}



// ============================================================================
// SECTION W: Conflict Resolution, Power Escalation, Membership Enforcement,
//            and Event Auth Boundaries (from server-tests-v3.ts)
//
// W.1–W.3  Conflicting / rapid state events — last-write-wins consistency
// W.4–W.5  Power level escalation paths not fully covered by Section V
// W.6–W.9  Membership rule violations — kicked/banned users attempting actions
// W.10–W.12 Event auth boundary checks (closest achievable via CS API)
// ============================================================================

async function sectionAdvancedAuth(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Section W: Advanced Auth / State Conflict / Membership ---");

  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdB } });
  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdC } });
  await restore(state);

  await r.test("W.1", "Rapid sequential topic updates: final state reflects only the last accepted write", async () => {
    const topic1 = `rapid_first_${RUN_ID}`;
    const topic2 = `rapid_second_${RUN_ID}`;
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA, body: { topic: topic1 } });
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA, body: { topic: topic2 } });
    const get = await req(baseUrl, "GET", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA });
    r.status(get.status, 200, "W.1 GET");
    r.ok((get.body as any).topic === topic2,
      `topic is "${(get.body as any).topic}", expected "${topic2}" — last write did not win`);
  });

  await r.test("W.2", "Concurrent topic events: final state resolves to exactly one of the two values (no corruption)", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const topicA = `concurrent_a_${RUN_ID}`;
    const topicB = `concurrent_b_${RUN_ID}`;
    const [resA, resB] = await Promise.all([
      req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
        { token: tokenA, body: { topic: topicA } }),
      req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
        { token: tokenB, body: { topic: topicB } }),
    ]);
    r.ok(resA.status === 200 || resA.status === 429, `Unexpected status from A: ${resA.status}`);
    r.ok(resB.status === 200 || resB.status === 429, `Unexpected status from B: ${resB.status}`);
    const get = await req(baseUrl, "GET", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.topic`,
      { token: tokenA });
    r.status(get.status, 200, "W.2 GET");
    const finalTopic = (get.body as any).topic as string | undefined;
    r.ok(finalTopic === topicA || finalTopic === topicB,
      `topic is "${finalTopic}", expected one of "${topicA}" or "${topicB}" — state may be corrupted`);
  });

  await r.test("W.3", "GET /state after concurrent writes has at most one m.room.topic entry", async () => {
    const allState = await req(baseUrl, "GET", `/_matrix/client/v3/rooms/${enc(room1Id)}/state`,
      { token: tokenA });
    r.status(allState.status, 200, "W.3 GET /state");
    const stateArray: any[] = allState.body as any[];
    r.ok(Array.isArray(stateArray), "GET /state did not return an array");
    const topicEntries = stateArray.filter(
      (e: any) => e.type === "m.room.topic" && (e.state_key === "" || e.state_key === undefined));
    r.ok(topicEntries.length <= 1,
      `Found ${topicEntries.length} m.room.topic entries — should be at most 1`);
  });

  await r.test("W.4", "User B (level 0) cannot modify power_levels even to raise themselves by 1", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const res = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 1 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(res.status === 403, `Expected 403 for User B raising own level to 1, got ${res.status}`);
  });

  await r.test("W.5", "User B (level 50) cannot grant User C a level above B's own (51)", async () => {
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100, [userIdB]: 50 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    const ok49 = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 50, [userIdC]: 49 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(ok49.status === 200, `Expected 200 for B granting C level 49, got ${ok49.status}`);
    const fail51 = await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(room1Id)}/state/m.room.power_levels`,
      { token: tokenB, body: { users: { [userIdA]: 100, [userIdB]: 50, [userIdC]: 51 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.ok(fail51.status === 403, `Expected 403 for B granting C level 51 (above B's 50), got ${fail51.status}`);
  });

  await r.test("W.6", "Kicked user cannot send a message event to the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.6 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.6 createRoom");
    const wRoom = (create.body as any).room_id as string;
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenB })).status, 200, "W.6 join");
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/kick`,
      { token: tokenA, body: { user_id: userIdB } })).status, 200, "W.6 kick");
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "kicked user message" } });
    r.ok(msg.status === 403, `Expected 403 for kicked user, got ${msg.status}`);
  });

  await r.test("W.7", "Banned user cannot send a message event to the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.7 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.7 createRoom");
    const wRoom = (create.body as any).room_id as string;
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC })).status, 200, "W.7 join");
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC } })).status, 200, "W.7 ban");
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "banned user message" } });
    r.ok(msg.status === 403, `Expected 403 for banned user, got ${msg.status}`);
  });

  await r.test("W.8", "User who never joined cannot send a message to a private room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.8 private", preset: "private_chat" } });
    r.status(create.status, 200, "W.8 createRoom");
    const privateRoom = (create.body as any).room_id as string;
    const msg = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(privateRoom)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenC, body: { msgtype: "m.text", body: "outsider message" } });
    r.ok(msg.status === 403, `Expected 403 for non-member, got ${msg.status}`);
  });

  await r.test("W.9", "Banned user cannot set state events in the room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.9 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.9 createRoom");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC });
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC } })).status, 200, "W.9 ban");
    const stateRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(wRoom)}/state/m.room.topic`,
      { token: tokenC, body: { topic: "banned user topic" } });
    r.ok(stateRes.status === 403, `Expected 403 for banned user setting state, got ${stateRes.status}`);
  });

  await r.test("W.10", "Sending a message to a non-existent room ID returns 403 or 404", async () => {
    const fakeRoomId = `!nonexistent_${RUN_ID}:localhost`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(fakeRoomId)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "ghost message" } });
    r.ok(res.status === 403 || res.status === 404, `Expected 403/404 for non-existent room, got ${res.status}`);
  });

  await r.test("W.11", "User who never joined cannot set state on a private room", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.11 exclusive", preset: "private_chat" } });
    r.status(create.status, 200, "W.11 createRoom");
    const exclusiveRoom = (create.body as any).room_id as string;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(exclusiveRoom)}/state/m.room.topic`,
      { token: tokenC, body: { topic: "outsider topic" } });
    r.ok(res.status === 403 || res.status === 404, `Expected 403/404 for outsider state, got ${res.status}`);
  });

  await r.test("W.12", "User B (level 0) cannot unban User C (requires ban power level)", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W.12 room", preset: "public_chat" } });
    r.status(create.status, 200, "W.12 createRoom");
    const wRoom = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenB });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(wRoom)}`, { token: tokenC });
    await req(baseUrl, "PUT", `/_matrix/client/v3/rooms/${enc(wRoom)}/state/m.room.power_levels`,
      { token: tokenA, body: { users: { [userIdA]: 100 }, users_default: 0, events_default: 0, state_default: 50, ban: 50, kick: 50, redact: 50, invite: 0 } });
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/ban`,
      { token: tokenA, body: { user_id: userIdC } })).status, 200, "W.12 ban");
    const unban = await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(wRoom)}/unban`,
      { token: tokenB, body: { user_id: userIdC } });
    r.ok(unban.status === 403, `Expected 403 for User B unbanning, got ${unban.status}`);
  });
}

// ============================================================================
// SECTION X: New tests from server-tests-failures.ts not covered above
//
// C1.N4  Kicked user read (no history_visibility override)
// W4.N8  history_visibility:joined enforcement
// C5A.2  Kicked user read receipt
// W12.2  Public room directory visibility
// W12.3  Directory entry shape
// W14.5  Admin redacts another user's message
// W14.6  User self-redacts
// C14.2  Redacting non-existent event
// ============================================================================

async function sectionNewTests(state: ServerState, r: TestRunner): Promise<void> {
  const { baseUrl, tokenA, tokenB, tokenC, userIdA, userIdB, userIdC, room1Id } = state;
  console.log("\n--- Section X: New / Additional Tests ---");

  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdB } });
  await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/unban`,
    { token: tokenA, body: { user_id: userIdC } });
  await restore(state);

  await r.test("C1.N4", "Kicked user cannot read messages (default room, no history_visibility override)", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "C1.N4 room", preset: "public_chat" } });
    r.status(create.status, 200, "C1.N4 create");
    const roomId = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(roomId)}`, { token: tokenB });
    await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(roomId)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "visible to members" } });
    r.status((await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(roomId)}/kick`,
      { token: tokenA, body: { user_id: userIdB } })).status, 200, "C1.N4 kick");
    const res = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(roomId)}/messages?dir=f&limit=50`, { token: tokenB });
    r.ok(res.status === 403, `Expected 403 for kicked user reading messages, got ${res.status}`);
  });

  await r.test("W4.N8", "history_visibility:joined prevents kicked-then-rejoined user from reading prior messages", async () => {
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: "W4.N8 room", preset: "public_chat",
        initial_state: [{ type: "m.room.history_visibility", content: { history_visibility: "joined" } }] } });
    r.status(create.status, 200, "W4.N8 create");
    const roomId = (create.body as any).room_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(roomId)}`, { token: tokenB });
    const msgRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(roomId)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "old message before kick" } });
    r.status(msgRes.status, 200, "W4.N8 post");
    const oldMsgId = (msgRes.body as any).event_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(roomId)}/kick`,
      { token: tokenA, body: { user_id: userIdB } });
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(roomId)}/invite`,
      { token: tokenA, body: { user_id: userIdB } });
    await req(baseUrl, "POST", `/_matrix/client/v3/join/${enc(roomId)}`, { token: tokenB });
    const msgs = await req(baseUrl, "GET",
      `/_matrix/client/v3/rooms/${enc(roomId)}/messages?dir=f&limit=50`, { token: tokenB });
    r.status(msgs.status, 200, "W4.N8 read");
    const chunk: any[] = (msgs.body as any).chunk ?? [];
    r.ok(!chunk.some((e: any) => e.event_id === oldMsgId),
      `Old message visible to re-joined user — history_visibility:joined not enforced`);
  });

  await r.test("C5A.2", "Kicked non-member cannot POST a read receipt", async () => {
    await restore(state);
    const msgRes = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenA, body: { msgtype: "m.text", body: "receipt target" } });
    r.status(msgRes.status, 200, "C5A.2 post");
    const eventId = (msgRes.body as any).event_id as string;
    await req(baseUrl, "POST", `/_matrix/client/v3/rooms/${enc(room1Id)}/kick`,
      { token: tokenA, body: { user_id: userIdB } });
    const res = await req(baseUrl, "POST",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/receipt/m.read/${enc(eventId)}`,
      { token: tokenB, body: {} });
    r.ok(res.status === 403, `Expected 403 for kicked user posting read receipt, got ${res.status}`);
  });

  await r.test("W12.2", "Newly created public room appears in /publicRooms directory", async () => {
    const roomName = `public_dir_${RUN_ID}`;
    const create = await req(baseUrl, "POST", "/_matrix/client/v3/createRoom",
      { token: tokenA, body: { name: roomName, preset: "public_chat", visibility: "public" } });
    r.status(create.status, 200, "W12.2 create");
    const pubRoomId = (create.body as any).room_id as string;
    await new Promise(res => setTimeout(res, 500));
    const dir = await req(baseUrl, "GET", `/_matrix/client/v3/publicRooms?limit=100`, { token: tokenA });
    r.status(dir.status, 200, "W12.2 GET /publicRooms");
    const chunk: any[] = (dir.body as any).chunk ?? [];
    r.ok(chunk.some((e: any) => e.room_id === pubRoomId),
      `Public room ${pubRoomId} not found in /publicRooms — directory indexing may be broken`);
  });

  await r.test("W12.3", "Public room directory entry includes room_id and num_joined_members", async () => {
    const dir = await req(baseUrl, "GET", `/_matrix/client/v3/publicRooms?limit=50`, { token: tokenA });
    r.status(dir.status, 200, "W12.3 GET /publicRooms");
    const chunk: any[] = (dir.body as any).chunk ?? [];
    r.ok(chunk.length > 0, "No rooms in /publicRooms — cannot check entry shape");
    const entry = chunk[0];
    r.ok(typeof entry.room_id === "string", `room_id missing: ${JSON.stringify(entry)}`);
    r.ok(typeof entry.num_joined_members === "number",
      `num_joined_members missing: ${JSON.stringify(entry)}`);
  });

  await r.test("W14.5", "Admin (User A) can redact User B's message", async () => {
    await restore(state);
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "B's message to redact" } });
    r.status(post.status, 200, "W14.5 post");
    const bMsgId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(bMsgId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "admin redact test" } });
    r.status(redact.status, 200, "W14.5 redact");
    r.ok(!!(redact.body as any).event_id, "Redaction response missing event_id");
  });

  await r.test("W14.6", "User B can redact their own message", async () => {
    const post = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/send/m.room.message/${nextTxnId()}`,
      { token: tokenB, body: { msgtype: "m.text", body: "B's self-redact message" } });
    r.status(post.status, 200, "W14.6 post");
    const bMsgId = (post.body as any).event_id as string;
    const redact = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(bMsgId)}/${nextTxnId()}`,
      { token: tokenB, body: { reason: "self-redact test" } });
    r.status(redact.status, 200, "W14.6 redact");
    r.ok(!!(redact.body as any).event_id, "Redaction response missing event_id");
  });

  await r.test("C14.2", "Redacting a non-existent event returns 404 or 400 (not 200)", async () => {
    const fakeEventId = `$nonexistent_${RUN_ID}`;
    const res = await req(baseUrl, "PUT",
      `/_matrix/client/v3/rooms/${enc(room1Id)}/redact/${enc(fakeEventId)}/${nextTxnId()}`,
      { token: tokenA, body: { reason: "redacting fake event" } });
    r.ok(res.status === 404 || res.status === 400,
      `Expected 404 or 400 for non-existent event, got ${res.status}`);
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
    ["Section 1:  Seeing Messages",              section1],
    ["Section 2:  Posting a Message",            section2],
    ["Section 3:  Starting a New Thread",        section3],
    ["Section 4:  Permissions",                  section4],
    ["Section 5:  Session and Auth",             section5],
    ["Section 6:  Summary (custom endpoint)",    section6],
    ["Section 7:  Banning",                      section7],
    ["Section 8:  Message Types",                section8],
    ["Section 9:  Sync",                         section9],
    ["Section 10: Room State",                   section10],
    ["Section 11: Registration / Invite Flows",  section11],
    ["Section D:  Room Directory / Redaction",   sectionDiagnose],
    ["Section E:  Profile API",                  sectionProfile],
    ["Section F:  Account Data",                 sectionAccountData],
    ["Section G:  Message Editing",              sectionEditing],
    ["Section V:  State Resolution (extended)",  sectionStateResolutionExtended],
    ["Section W:  Advanced Auth / Conflict",     sectionAdvancedAuth],
    ["Section X:  New / Additional Tests",       sectionNewTests],
  ];

  for (const [label, fn] of sections) {
    try {
      await fn(state, runner);
    } catch (err) {
      console.error(`  ${label} CRASHED: ${err}`);
    }
  }

  const { passed, failed, results } = runner.summary();
  console.log(`\n--- Results for ${serverUrl} ---`);
  console.log(`Passed: ${passed} / ${passed + failed}`);
  if (failed > 0) {
    console.log("Failed:");
    for (const res of results.filter(r => !r.passed)) {
      console.log(`  FAIL ${res.id}: ${res.name}`);
      console.log(`       -> ${res.message}`);
    }
  }
}

async function main(): Promise<void> {
  for (const url of SERVER_URLS) {
    await runServer(url);
  }
}

main().catch(console.error);
