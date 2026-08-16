# Testing Plan: Matrix Server Diagnostics

## Context

A set of Matrix servers will be available, all but one of which contain a bug. The bugs relate to six areas of functionality. Tests must be diagnostic — not just pass/fail, but structured so that a failure tells you precisely what is broken and where to look. Tests are divided into wheat (correct behavior that must hold) and chaff (edge cases and permission boundaries that buggy servers are likely to mishandle).

Each section below defines the setup state needed, then lists wheat and chaff tests with a "failure indicates" note for each.

---

## Key Concepts: Matrix API Semantics

This plan tests the Matrix Client-Server API. Key semantic differences from a standard boolean-permissions chat API:

- **Rooms = Threads.** Matrix identifies rooms by `room_id` (e.g. `!abc:server`).
- **Power levels = Permissions.** Matrix uses numeric power levels rather than boolean flags. Room creators receive level 100 (admin). `events_default: 0` allows any member to post; raising it to `50` restricts posting to users with level ≥ 50.
- **Join rules = Default read access.** `join_rule: public` allows any user to join and read. `join_rule: invite` restricts joining to explicitly invited users.
- **Membership controls read access.** A user must be joined to a room to read its messages (default `history_visibility: shared`). Kicking removes read access; re-inviting and re-joining restores it.
- **Edits are new events.** Matrix never mutates events in place. An edit sends a new `m.room.message` event with `m.relates_to: { "rel_type": "m.replace", "event_id": "<originalId>" }` and an `m.new_content` field. Servers aggregate this into `unsigned.m.relations.m.replace` on the original event.
- **Deletions are redactions.** `PUT /redact/{eventId}/{txnId}` strips an event's `content` but leaves a tombstone in the timeline. Redacted events appear in message listings with `content: {}` and `unsigned.redacted_because` set.
- **Error format.** Matrix error responses are `{ "errcode": "M_...", "error": "..." }`. Key codes: `M_MISSING_TOKEN` (no auth header), `M_UNKNOWN_TOKEN` (invalid/expired token), `M_FORBIDDEN` (permission denied or room not found/not joined), `M_NOT_FOUND` (resource not found), `M_BAD_JSON` / `M_MISSING_PARAM` (malformed request body).

---

## Test Execution Notes

- Within each section: run all wheat tests first, then chaff tests in numbered order. Chaff tests within a section may chain state — running them out of order will produce misleading results.
- Between sections: before starting each new section that uses Room 1, run the Between-Section Baseline Restore steps below. This undoes any permission and membership mutations from prior chaff tests.
  - **After Section 3 only:** also delete Room 2 via the Synapse admin API `POST /_synapse/admin/v1/rooms/{room2Id}/delete` with `{ "purge": true }` (as User A using homeserver admin credentials). Room 2 was created during Section 3 with `join_rule: invite`; it must not persist into later sections.
  - **After Section 5 only:** re-authenticate User A (`POST /_matrix/client/v3/login`) if their token was replaced during W5.4. Save the new `access_token` and use it for all subsequent calls as User A — including the between-section restore after Section 5.
- Destructive chaff tests (e.g. C1.6, which redacts a message): use a freshly sent throwaway message, not one relied on by later tests.
- Token rotation: `POST /_matrix/client/v3/logout` invalidates the caller's token. Any time a test logs a user out and back in, immediately save the new `access_token` returned by login and use it for all subsequent calls as that user.

---

## Between-Section Baseline Restore

Run these steps (as User A) before each section that uses Room 1, except before Section 1:

1. **Reinstate membership** — if User B or User C were kicked during a prior section's chaff tests:
   - `POST /_matrix/client/v3/rooms/{room1Id}/invite` with `{ "user_id": "@userB:server" }` (as User A)
   - `POST /_matrix/client/v3/join/{room1Id}` (as User B)
   - Repeat for User C if also kicked.
2. **Reset power levels** on Room 1:
   - `PUT /_matrix/client/v3/rooms/{room1Id}/state/m.room.power_levels` with:
     ```json
     {
       "users": { "@userA:server": 100 },
       "users_default": 0,
       "events_default": 0,
       "state_default": 50,
       "ban": 50,
       "kick": 50,
       "redact": 50,
       "invite": 0
     }
     ```
3. **Reset join rules** on Room 1:
   - `PUT /_matrix/client/v3/rooms/{room1Id}/state/m.room.join_rules` with `{ "join_rule": "public" }`

---

## Shared Setup (Run Once Before All Tests)

1. Register User A via `POST /_matrix/client/v3/register` with `{ "username": "userA", "password": "<password>", "auth": { "type": "m.login.dummy" } }` → save returned `access_token` as User A's token.
2. Register User B similarly → save as User B's token.
3. Register User C similarly → save as User C's token.
4. Promote User A to homeserver admin via Synapse admin API: `PUT /_synapse/admin/v2/users/@userA:server` with `{ "admin": true }` (using initial homeserver admin credentials or existing config).
5. Create Room 1 as User A via `POST /_matrix/client/v3/createRoom`:
   ```json
   {
     "name": "Thread 1",
     "preset": "public_chat",
     "initial_state": [
       { "type": "m.room.history_visibility", "content": { "history_visibility": "shared" } }
     ]
   }
   ```
   Save the returned `room_id` as `room1Id`. User A is automatically room admin (power level 100).
6. Users B and C join Room 1:
   - `POST /_matrix/client/v3/join/{room1Id}` as User B
   - `POST /_matrix/client/v3/join/{room1Id}` as User C
7. Post at least 3 messages to Room 1 as User A via `PUT /_matrix/client/v3/rooms/{room1Id}/send/m.room.message/{txnId}` with body `{ "msgtype": "m.text", "body": "<content>" }`. Stagger calls so `origin_server_ts` values differ. Save all three event IDs.
8. Generate a summary for Room 1 via `POST /threads/{room1Id}/summary` (custom API endpoint). Save the returned summary text.

This shared state is referenced by all six sections.

---

## 1. Seeing Messages in an Existing Room

Endpoint: `GET /_matrix/client/v3/rooms/{roomId}/messages`

**Pagination note:** Matrix uses a direction parameter `dir=f` (oldest-first) or `dir=b` (newest-first), and `limit` to cap results. Responses include opaque `start` and `end` tokens for further pagination. To paginate up to a specific event, call `GET /_matrix/client/v1/rooms/{roomId}/timestamp_to_event?ts={ms}&dir=b` to convert a timestamp into a pagination token, then pass it as `to` in a `dir=f` request.

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W1.1 | `GET /rooms/{room1Id}/messages?dir=f&limit=50` as User A | Returns `chunk` array containing the 3 posted messages |
| W1.2 | Inspect `origin_server_ts` values across `chunk` | Timestamps are strictly ascending (oldest-first with `dir=f`) |
| W1.3 | `GET /rooms/{room1Id}/messages?dir=f&limit=1` | `chunk` contains exactly 1 event (the oldest message) |
| W1.4 | Get the `origin_server_ts` of the 2nd message; call `GET /_matrix/client/v1/rooms/{room1Id}/timestamp_to_event?ts={ts2}&dir=b` to get a token; then `GET /messages?dir=f&limit=10&to={token}` | Only the 1st message is returned (events before the 2nd message's timestamp) |
| W1.5 | As User A, send a replacement event: `PUT /rooms/{room1Id}/send/m.room.message/{txnId}` with `{ "msgtype": "m.text", "body": "* edited", "m.relates_to": { "rel_type": "m.replace", "event_id": "{msg1EventId}", "m.new_content": { "msgtype": "m.text", "body": "edited" } } }`; then get messages | Replacement event appears in `chunk`; original event has `unsigned.m.relations.m.replace` with edit details |
| W1.6 | User B (joined, default power level) gets messages | Returns messages successfully |

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C1.1 | Kick User B from Room 1: `POST /rooms/{room1Id}/kick` as User A with `{ "user_id": "@userB:server" }`; User B requests messages | 403 `M_FORBIDDEN` | Server not enforcing room membership for message reads |
| C1.2 | Invite User B back: `POST /rooms/{room1Id}/invite` with `{ "user_id": "@userB:server" }`; User B rejoins via `POST /join/{room1Id}`; User B requests messages | Success — membership restored | Invite/rejoin flow not restoring read access |
| C1.3 | Kick User B again; User B requests messages | 403 `M_FORBIDDEN` | Kick not removing read access |
| C1.4 | Request messages from a non-existent `roomId` | 403 `M_FORBIDDEN` or 404 `M_NOT_FOUND` | Server returning wrong status or 200 with empty array |
| C1.5 | Request messages with no `Authorization` header | 401 `M_MISSING_TOKEN` | Auth not enforced on this endpoint |
| C1.6 | Post a throwaway message as User A; redact it via `PUT /rooms/{room1Id}/redact/{eventId}/{txnId}` with `{ "reason": "test" }`; then get messages as User A | Redacted event present in `chunk` with `content: {}` and `unsigned.redacted_because` set; original message body not visible | Redaction not applied (content still visible), or event absent entirely (full deletion rather than tombstone) |

---

## 2. Posting a Message in an Existing Room

Endpoint: `PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}`

**Note:** Matrix uses `PUT` with a client-generated transaction ID for idempotency. Message body must include `msgtype` (e.g. `m.text`) and `body`. The response is `{ "event_id": "..." }`.

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W2.1 | Post a message as User B: `PUT /rooms/{room1Id}/send/m.room.message/{txnId}` with `{ "msgtype": "m.text", "body": "hello" }` | Returns `{ "event_id": "..." }` with a non-null event ID |
| W2.2 | `GET /rooms/{room1Id}/messages?dir=b&limit=1` after posting | Most recent event is User B's message |
| W2.3 | `GET /rooms/{room1Id}/messages?dir=f&limit=50` | User B's new message appears last (chronologically) |
| W2.4 | Inspect the `sender` field on User B's event | Equals `@userB:server` |

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C2.1 | Set `events_default: 50` on Room 1 (`PUT /rooms/{room1Id}/state/m.room.power_levels` with `events_default: 50`); User B (level 0) attempts to post | 403 `M_FORBIDDEN` | `events_default` power level threshold not enforced |
| C2.2 | Kick User B from Room 1; User B attempts to post | 403 `M_FORBIDDEN` | Room membership not checked before allowing post |
| C2.3 | Post with body `{}` (no `msgtype` or `body` fields) | 400 `M_BAD_JSON` or `M_MISSING_PARAM` | Required field validation not enforced |
| C2.4 | Post to a non-existent `roomId` | 403 `M_FORBIDDEN` or 404 `M_NOT_FOUND` | Wrong error returned |
| C2.5 | Post with no `Authorization` header | 401 `M_MISSING_TOKEN` | Auth not enforced |
| C2.6 | Set `events_default: 50`; User A (level 100 ≥ 50) posts | Success — room admin power level exceeds `events_default` | Admin power level not satisfying `events_default` threshold |

---

## 3. Starting a New Room

Endpoint: `POST /_matrix/client/v3/createRoom`

**Note:** After all Section 3 tests, delete Room 2 via Synapse admin API: `POST /_synapse/admin/v1/rooms/{room2Id}/delete` with `{ "purge": true }` (as User A with homeserver admin credentials).

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W3.1 | Create Room 2 as User B: `POST /_matrix/client/v3/createRoom` with `{ "name": "Thread 2", "preset": "public_chat" }` | Returns `{ "room_id": "..." }` with a non-null room ID |
| W3.2 | `GET /rooms/{room2Id}/state/m.room.power_levels` as User B | `users["@userB:server"]` is 100 (creator automatically becomes room admin) |
| W3.3 | `GET /rooms/{room2Id}/state/m.room.join_rules` as User B | `join_rule` is `"public"` |
| W3.4 | `GET /rooms/{room2Id}/state/m.room.power_levels` as User B | `events_default` is 0 (all members can post by default) |
| W3.5 | `GET /_matrix/client/v3/joined_rooms` as User B | `joined_rooms` array contains `room2Id` |
| W3.6 | `GET /rooms/{room2Id}/state/m.room.name` as User B | `name` field equals `"Thread 2"` |

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C3.1 | `POST /_matrix/client/v3/createRoom` with `{ "room_alias_name": "invalid alias with spaces" }` | 400 with `M_UNKNOWN` or `M_INVALID_PARAM` | Invalid room alias characters not rejected |
| C3.2 | `POST /_matrix/client/v3/createRoom` with no `Authorization` header | 401 `M_MISSING_TOKEN` | Auth not enforced on room creation |
| C3.3 | Using Room 2 from W3.1, set `join_rule: invite` (`PUT /rooms/{room2Id}/state/m.room.join_rules` with `{ "join_rule": "invite" }`); User C (not a member) calls `GET /_matrix/client/v3/joined_rooms` | `room2Id` absent from User C's joined rooms list | `GET /joined_rooms` leaking rooms the user is not a member of |
| C3.4 | (Same state as C3.3) User B (creator/room admin) calls `GET /_matrix/client/v3/joined_rooms` | `room2Id` still present in User B's joined rooms | Changing `join_rule` to `invite` incorrectly removing the creator from their own joined rooms |

---

## 4. Setting Read and Post Permissions on a Room

Endpoints: `GET /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`, `GET /.../state/m.room.join_rules`, `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`, `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules`, `POST /_matrix/client/v3/rooms/{roomId}/invite`, `POST /_matrix/client/v3/rooms/{roomId}/kick`

**Permission model mapping:**
- `defaultCanRead: false` → set `join_rule: invite` and kick existing non-admin members
- `defaultCanRead: true` → set `join_rule: public`; reinvite kicked members
- `defaultCanPost: false` → set `events_default: 50` in power levels (regular users at level 0 cannot post)
- `defaultCanPost: true` → set `events_default: 0`
- Per-user `canRead=true` override (when invite-only) → invite user; user joins
- Per-user `canRead=false` override → kick user
- Per-user `canPost=true` override (when `events_default: 50`) → set user's power level to 50 in the `users` map
- Remove per-user override → send updated power levels event with user removed from the `users` map

### Section 4 Local Setup

Create a temporary room ("Room T") as User B via `POST /_matrix/client/v3/createRoom` with:
```json
{ "name": "Thread T", "preset": "private_chat", "initial_state": [
    { "type": "m.room.power_levels", "content": { "events_default": 50, "users": { "@userB:server": 100 }, "users_default": 0 } }
] }
```
User A is **not** a member of Room T. This room exists solely for C4.5; delete it after C4.5 via `POST /_synapse/admin/v1/rooms/{roomTId}/delete` with `{ "purge": true }`.

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W4.1 | Kick User C from Room 1 and set `join_rule: invite` on Room 1 (as User A) | `GET /rooms/{room1Id}/state/m.room.join_rules` returns `"invite"`; User C is no longer a room member |
| W4.2 | User C (not a member) calls `GET /rooms/{room1Id}/messages` | 403 `M_FORBIDDEN` |
| W4.3 | User A invites User C: `POST /rooms/{room1Id}/invite` with `{ "user_id": "@userC:server" }`; User C joins via `POST /join/{room1Id}`; User C calls `GET /rooms/{room1Id}/messages` | Success — explicit invite grants read access |
| W4.4 | Kick User C from Room 1 again; User C calls `GET /rooms/{room1Id}/messages` | 403 `M_FORBIDDEN` — losing membership removes read access |
| W4.5 | Set `events_default: 50` on Room 1; invite User C back and User C joins (so they have read access); User C (level 0) attempts to post | `GET /rooms/{room1Id}/messages` as User C succeeds; `PUT .../send/m.room.message/{txnId}` as User C returns 403 `M_FORBIDDEN` |
| W4.6 | With `join_rule: invite` and `events_default: 50` still set, User A (level 100) reads and posts | Success — room admin power level bypasses both join rule and `events_default` restrictions |
| W4.7 | Kick User C (non-member = effective canRead false); set User C's power level to 100 in the `users` map via `PUT /rooms/{room1Id}/state/m.room.power_levels`; User C attempts to post | 403 `M_FORBIDDEN` — non-membership (canRead=false) blocks posting even with elevated power level in the map |

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C4.1 | User B (not room admin) calls `PUT /rooms/{room1Id}/state/m.room.power_levels` | 403 `M_FORBIDDEN` | Power levels state event writable by non-admins |
| C4.2 | Set User C's power level to 50 in the `users` map; then send an updated power levels event with User C's entry removed; `GET /rooms/{room1Id}/state/m.room.power_levels` | User C is absent from the `users` map — they revert to `users_default: 0` | Removing a user from the `users` map in power_levels not taking effect |
| C4.3 | `PUT /rooms/{nonExistentId}/state/m.room.power_levels` | 403 `M_FORBIDDEN` or 404 `M_NOT_FOUND` | Wrong error returned for non-existent room |
| C4.4 | User C (not a member, effective canRead=false) calls `GET /rooms/{room1Id}/state/m.room.power_levels` | 403 `M_FORBIDDEN` | Room state readable by non-members |
| C4.5 | Using Room T (User A is not a room member; `join_rule: invite`, `events_default: 50`): User A (homeserver admin) joins Room T via `POST /_synapse/admin/v1/join/{roomTId}`; then reads (`GET /rooms/{roomTId}/messages`) and posts (`PUT .../send/...`) as User A; then delete Room T | Success — homeserver admin can forcibly join and fully access any room | Homeserver admin forced-join via admin API not granting full access; distinct from room admin bypass tested in W4.6 |

---

## 5. Session and Authentication Management

Endpoints: `POST /_matrix/client/v3/login`, `POST /_matrix/client/v3/logout`, `GET /_matrix/client/v3/account/whoami`

**Context:** Matrix has no server-side concept of an "active room" — that is purely client-side state. This section tests the equivalent Matrix functionality: token-based session management, session isolation between users, and session reset on logout.

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W5.1 | `POST /_matrix/client/v3/login` with `{ "type": "m.login.password", "identifier": { "type": "m.id.user", "user": "userA" }, "password": "<password>" }` | Returns `{ "access_token": "...", "user_id": "@userA:server", "device_id": "..." }` with non-null fields |
| W5.2 | `GET /_matrix/client/v3/account/whoami` using User A's token | Returns `{ "user_id": "@userA:server", ... }` — matches the logged-in user |
| W5.3 | `GET /_matrix/client/v3/account/whoami` using User B's token | Returns `{ "user_id": "@userB:server", ... }` — User B's identity, independent of User A's session |
| W5.4 | User A calls `POST /_matrix/client/v3/logout`; immediately calls `GET /_matrix/client/v3/account/whoami` with the now-invalidated token | 401 `M_UNKNOWN_TOKEN` — token no longer valid after logout |

> **Token note:** W5.4 invalidates User A's token. Re-login via `POST /_matrix/client/v3/login` as User A, save the new `access_token`, and use it for all chaff tests in this section and for the between-section restore after Section 5.

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C5.1 | Use User A's old (pre-W5.4 logout) token for `GET /_matrix/client/v3/account/whoami` | 401 `M_UNKNOWN_TOKEN` | Logged-out tokens not invalidated |
| C5.2 | `POST /_matrix/client/v3/login` with correct `user_id` but wrong password | 403 `M_FORBIDDEN` or 401 `M_UNAUTHORIZED` | Invalid credentials accepted |
| C5.3 | `GET /_matrix/client/v3/account/whoami` with no `Authorization` header | 401 `M_MISSING_TOKEN` | Auth not enforced on whoami |
| C5.4 | Login as User A a second time (without logging out first): `POST /_matrix/client/v3/login` again | Returns a new `access_token` distinct from the current one; both tokens are independently valid (verify each with `GET /account/whoami`) | Multi-session login not supported or second login invalidates first token |
| C5.5 | `GET /_matrix/client/v3/account/whoami` using User B's token while User A is also logged in | Returns `@userB:server` — User B's session is unaffected by User A's concurrent session | Sessions not isolated per user; one user's token returning another user's identity |

---

## 6. Getting a Summary of the Active Thread

Endpoint: `POST /threads/:threadId/summary` *(custom API endpoint — no Matrix equivalent)*

**Note:** `:threadId` here is the Matrix `room_id` (e.g. `!abc:server`) used as the thread identifier. Message posting in the local setup uses the Matrix send endpoint; the summary endpoint itself is custom.

### Section 6 Local Setup

Post one new message to Room 1 as User A via `PUT /_matrix/client/v3/rooms/{room1Id}/send/m.room.message/{txnId}`. This ensures the summary is stale (a new message has been posted since the last generation in shared setup step 8), making this section self-contained.

### Wheat Tests

| # | Action | Expected |
|---|--------|----------|
| W6.1 | Call `POST /threads/{room1Id}/summary` (summary is stale from local setup) | Returns `Thread` with non-null `summary` and `summaryUpToDate: true` |
| W6.2 | Call `POST /threads/{room1Id}/summary` again immediately (no new messages since W6.1) | Returns same `summary` value unchanged — cache hit, no regeneration; `summaryUpToDate` remains `true` |
| W6.3 | Post a new message to Room 1 via `PUT /_matrix/client/v3/rooms/{room1Id}/send/m.room.message/{txnId}`; call `POST /threads/{room1Id}/summary` again | Returns updated `summary` reflecting new content; `summaryUpToDate: true` |
| W6.4 | Setup: create Room 3 (no messages) as any authenticated user via `POST /_matrix/client/v3/createRoom`. Call `POST /threads/{room3Id}/summary`. After verifying, delete Room 3 via `POST /_synapse/admin/v1/rooms/{room3Id}/delete` with `{ "purge": true }`. | Returns `Thread` with a non-null `summary` indicating no messages exist; `summaryUpToDate: true` |

### Chaff Tests

| # | Action | Expected | Failure Indicates |
|---|--------|----------|-------------------|
| C6.1 | Kick User C from Room 1 and set `join_rule: invite`; User C (non-member) calls `POST /threads/{room1Id}/summary` | `PERMISSION_DENIED` | canRead (room membership) not checked for summary generation |
| C6.2 | Call `POST /threads/{nonExistentId}/summary` | `THREAD_NOT_FOUND` | Wrong error returned |
| C6.3 | Call `POST /threads/{room1Id}/summary` with no `Authorization` header | `UNAUTHORIZED` | Auth not enforced |
| C6.4 | Verify the `Thread` returned by W6.3 has `summaryUpToDate: true` and a different `summary` string than the one returned by W6.1 | New summary replaces old; field is not appended or left stale | Server not replacing cached summary on regeneration |
| C6.5 | Room admin (User A) calls `POST /threads/{room1Id}/summary` while `join_rule: invite` is set (User A is still a room member/admin) | Success — room admin bypasses canRead check | Admin bypass not applied to summary endpoint |
