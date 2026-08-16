# Matrix Analysis — Mapping, Testing, and Server Results

## Matrix Mapping

`MATRIX-MAPPING.md` maps every endpoint in `SERVER-API.md` to its closest Matrix Client-Server API equivalent. Key findings:
- **Direct matches:** login/logout, user profile, message listing/posting, session whoami
- **Partial matches:** thread listing (Matrix returns IDs only), thread creation (Matrix is richer), permissions (Matrix uses numeric power levels across multiple state events, not boolean flags), thread admin list (encoded as power levels)
- **No Matrix equivalent:** `POST /threads/:threadId/summary` (AI summary), `PUT /session/active-thread` (server-side active thread tracking)
- **Semantic differences:** Matrix redacts messages (tombstone left); we delete entirely. Matrix edits are new events with `m.replace`; we mutate in place.

## Testing Plan

`TESTING-PLAN.md` contains a diagnostic test plan for identifying which of a set of Matrix servers is correct vs. bugged. Tests cover six functional areas:
1. Seeing messages in an existing thread
2. Posting a message in an existing thread
3. Starting a new thread
4. Setting read and post permissions on a thread
5. Switching which existing thread is being viewed
6. Getting a summary of the active thread

Each section has **wheat tests** (correct behavior that must hold) and **chaff tests** (edge cases and permission boundaries), with every chaff test annotated with what a failure specifically indicates.

**Setup:** 3 test users (A = global admin, B and C = regular users) and Thread 1 created and summarized once before all tests. Between sections, Thread 1 is restored to `defaultCanRead: true`, `defaultCanPost: true`, no per-user overrides. Section 3 additionally deletes Thread 2 after completing. Section 5 requires re-authenticating User A after W5.4 (logout/re-login test).

**Temporary threads:** Section 4 creates Thread T (as User B, all permissions locked down) to isolate global admin bypass from thread admin bypass in C4.5; deleted inline after C4.5. Section 6 creates Thread 3 (no messages) to test summary on an empty thread in W6.4; deleted inline after W6.4.

**Key chaff coverage:** per-user override precedence, effective-canRead gating of canPost, admin bypass (thread admin and global admin tested separately), null-override clearing via PUT, session isolation across users, summary caching and invalidation.

## Test Scripts

Four automated test scripts exist, each targeting a different scope:

| Script | Servers | Tests | Notes |
|---|---|---|---|
| `server-tests-v1.ts` | All reachable servers | Original suite, no admin API | Renamed from `server-tests-no-admin.ts` |
| `server-tests-v2.ts` | 8010–8013 | 93 tests | Excludes 8008 (broken registration) and 8009 (extreme rate limiting) |
| `server-tests.ts` | All 6 servers (8008–8013) | 95+ tests | Current active script; expanded to all servers with per-server bug triggers |
| `server-tests-failures.ts` | 8011–8012 | 21 tests | Known-failure regression suite — all tests expected to fail |

`server-tests.ts` is the current active script. It runs on all 6 servers, includes general feature tests (auth, messaging, rooms, permissions, redaction, sync) plus targeted tests that expose known bugs on specific servers, and expands coverage across 10 sections:
- **Sections 1–4:** Seeing messages, posting, starting threads, permissions — new wheat and chaff tests for each
- **Section 5 (new):** Active thread / read markers — tests `POST /receipt/m.read` and `POST /read_markers` as the Matrix equivalent of `PUT /session/active-thread`
- **Section 6:** Summary — only C6.2 retained (non-existent thread returns THREAD_NOT_FOUND)
- **Section 12:** Room directory — `/publicRooms` listing, visibility, filtering
- **Section 13:** User search — `/user_directory/search` by username, limit, auth
- **Section 14:** Redactions — redact own/others' messages, idempotency, tombstone format, permission enforcement
- **Section V:** State resolution (extended) — membership state, power level round-trips, per-event-type thresholds, ban/kick enforcement
- **Section W (new):** Advanced auth — conflicting/concurrent state events, power level escalation paths, membership rule violations (kicked/banned/non-member sending messages and state), event auth boundaries

## Server Results

`SERVER-RESULTS.md` contains full results from running `server-tests-v2.ts` against 8010–8013 and Section V+W results from `server-tests.ts`.

| Server | Score (v2) | Notes |
|---|---|---|
| :8008 | — | Registration broken; untestable |
| :8009 | — | Rate limiting too aggressive; untestable |
| :8010 | 65/93 | Message retrieval bugs, redaction format, message type handling |
| :8011 | 73/93 | Only shared failures; no unique bugs |
| :8012 | 73/93 | Identical to 8011 |
| :8013 | 61/93 | All 8010 bugs plus broken power level enforcement and incremental sync |

**v3 results — Sections V+W (8011 and 8012, 23 tests):** Both scored **22/23** with identical failures:
- `V.5` — Server uses strict `>` instead of `>=` when comparing user power level to a per-event-type threshold; users at exactly the required level are incorrectly rejected. Spec violation.

**v3 results — prior run (8011 and 8012, 84 tests):** Both scored **75/84** with identical failures:
- `C1.N4`, `W4.N8`, `C5A.2` — Kicked users retain read access and can post receipts; same root cause as the v2 shared `history_visibility:shared` failures
- `W3.N8`, `W12.2`, `W12.3` — Public rooms don't appear in `/publicRooms`; room directory indexing appears broken or the `visibility` field in `createRoom` is ignored
- `W14.5`, `W14.6` — Rate limit interference during Section 14 setup; likely not a real server bug
- `C14.2` — Redacting a non-existent event returns 200 instead of 404/400

**`server-tests-failures.ts` run (8011 and 8012, 21 tests):** Both scored **16/21 failing** (identical). The 5 unexpected passes reveal bugs that have since been fixed or were misattributed:
- `C4.2` — Users correctly removed from power_levels map (was a v2 false alarm)
- `C7.1` — Non-admin ban correctly rejected (was a v2 false alarm)
- `W14.5`, `W14.6` — Admin and self-redaction work correctly (v3 rate-limit interference was the issue, not a server bug)
- `V.5` — Power level `>=` comparison is now correct (was a v3 transient or has since been fixed)

**Confirmed still-broken on both 8011 and 8012 (16 failures):**
- Kicked/non-member users can still read messages, post receipts, and GET room state (root cause: `history_visibility:shared` treated as permanent read grant)
- `history_visibility:joined` not enforced — kicked/re-joined users can see pre-kick messages
- Empty message body returns `M_UNKNOWN` instead of `M_BAD_JSON`/`M_MISSING_PARAM`
- Inviting a non-existent local user returns 200 instead of an error
- Room directory indexing broken — public rooms never appear in `/publicRooms`
- Redacting a non-existent event silently returns 200

**Potential unique bugs in 8011/8012** (not seen in 8010/8013): broken room directory indexing; lax validation on redaction targets (non-existent events silently accepted). Both servers are almost certainly the same implementation.

## Missing endpoints (not in MATRIX-MAPPING.md)

Nine endpoints used by the matrix-client have no row in `MATRIX-MAPPING.md`. See `matrix-client/README.md` for the full explanation of each gap. In brief:

1. `POST /join/{roomId}` — no join step exists in the custom API
2. `GET /state/m.room.name` — mapping only lists the generic `/state` parent
3. `GET /sync` — no N+1 problem in the custom API so sync was never mapped
4. `GET /state/m.room.power_levels` — only the PUT side was mapped
5. `GET /state/m.room.join_rules` — only the PUT side was mapped
6. `POST /receipt/m.read/{eventId}` — mapping declared "no equivalent" and stopped
7. `POST /read_markers` — same reason as #6
8. `PUT /state/com.example.summary` — custom extension, not in the Matrix spec
9. `GET /state/com.example.summary` — custom extension, not in the Matrix spec
