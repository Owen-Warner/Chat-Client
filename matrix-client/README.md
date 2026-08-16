# Matrix Chat Client

A TypeScript CLI client that communicates with a Matrix homeserver to implement
the six functional areas from the chat-client specification:

1. Seeing messages in an existing thread
2. Posting a message in an existing thread
3. Starting a new thread
4. Setting read and post permissions on a thread
5. Switching which existing thread is being viewed
6. Getting a summary of the active thread

The client targets the Matrix Client-Server API (v3), which one of the Matrix
test servers (ports 8008–8013) exposes. Servers 8011 and 8012 are the most
complete implementations.

---

## How to Run

### Prerequisites

- Node.js 18 or later (for native `fetch`)
- npm

### Install dependencies

```bash
cd matrix-client
npm install
```

### Configure the server

By default the client connects to `http://localhost:8011`.
Override with the `MATRIX_SERVER_URL` environment variable:

```bash
export MATRIX_SERVER_URL=http://localhost:8012
```

### (Optional) Enable AI summaries

Set `ANTHROPIC_API_KEY` to enable Claude-powered thread summaries.
Without it the client falls back to showing the raw message transcript.

```bash
export ANTHROPIC_API_KEY=sk-ant-...
```

### Start the client

```bash
npm start
```

This runs `ts-node client.ts` directly — no build step needed.

### Or build first, then run

```bash
npm run build      # emits to ./dist/
npm run run:built  # node dist/client.js
```

---

## Usage

### First run

Start the client with `npm start`. You will see the main menu:

```
╭────────────────────────────────────────────────────────────╮
│                         Main Menu                          │
╰────────────────────────────────────────────────────────────╯
Server : http://localhost:8011

  1. Login
  0. Exit

Choice:
```

Type `1` and press Enter to log in. Enter a username and password. If the
username does not exist on the server it will be created automatically; if it
does exist the password will be verified. The first account registered on a
fresh server automatically becomes the global admin.

```
Choice: 1
Username: alice
Password: hunter2

Logged in as @alice:localhost
```

After logging in the main menu expands to show all options:

```
╭────────────────────────────────────────────────────────────╮
│                         Main Menu                          │
╰────────────────────────────────────────────────────────────╯
Server : http://localhost:8011
User   : @alice:localhost
Active : (none)

  1. List threads
  2. View messages in a thread
  3. Post a message
  4. Create a new thread
  5. Set thread permissions
  6. Switch active thread
  7. Get thread summary
  8. Join a room
  9. Logout
  0. Exit
```

---

### Menu options

#### 1 — List threads

Fetches all rooms you are currently a member of and prints their names and
room IDs. The active thread (if any) is marked with `▶`.

Room IDs look like `!abc123:localhost`. You will need to copy a room ID when
using options 2–7.

---

#### 2 — View messages in a thread

Prompts for a room ID and an optional message limit (default 50). Attempts to
join the room automatically if you are not already a member, then prints
messages oldest-to-newest:

```
  [4/14/2026, 3:00:00 PM] @alice:localhost
    Hello everyone
  [4/14/2026, 3:01:00 PM] @bob:localhost
    Hey Alice!
```

---

#### 3 — Post a message

Prompts for a room ID (defaults to the active thread if one is set) and the
message text. Attempts to join the room automatically before sending.

```
Room ID [!abc123:localhost]:
Message: This is my message
Sent. event_id: $xyz...
```

---

#### 4 — Create a new thread

Prompts for a thread name and whether it should be public. A public thread
uses `join_rule: public` so anyone can join and read. A private thread uses
`join_rule: invite` — only invited users can join.

```
Thread name: Project Discussion
Public (anyone can read/join)? [Y/n]:
Created: !newroom123:localhost
```

---

#### 5 — Set thread permissions

Prompts for a room ID, then shows the current permissions before asking for
new values:

```
Current: defaultCanRead=true  defaultCanPost=true

Default can read? [Y/n]:
Default can post? [Y/n]:
```

You will then be asked whether to set a per-user override. Enter a fully-
qualified user ID (e.g. `@bob:localhost`) and choose `y` (can post), `n`
(read-only), or `remove` (clear override, revert to default).

The mapping to Matrix state events:

| Setting | Matrix equivalent |
|---|---|
| `defaultCanRead: true` | `join_rule: "public"` |
| `defaultCanRead: false` | `join_rule: "invite"` |
| `defaultCanPost: true` | `events_default: 0` |
| `defaultCanPost: false` | `events_default: 50` |

---

#### 6 — Switch active thread

Sets the active thread, which is used as the default room ID in options 2, 3,
5, and 7. Also sends a read receipt and sets `m.read` / `m.fully_read` markers
on the server — the closest Matrix approximation of the custom API's
`PUT /session/active-thread`.

Enter a room ID to activate it, or press Enter with no input to deselect.

```
Room ID to activate (blank to deselect): !abc123:localhost
  Read receipt sent for event $xyz...
  Read markers updated.

Active thread: !abc123:localhost
```

---

#### 7 — Get thread summary

Prompts for a room ID (defaults to the active thread). If a cached summary
exists it is shown first and you can choose whether to regenerate.

With `ANTHROPIC_API_KEY` set, the client fetches the last 100 messages and
calls `claude-sonnet-4-6` to produce a concise summary. You are then asked
whether to store the result as a `com.example.summary` room state event so it
persists across sessions.

Without the API key, the raw message transcript is printed instead.

---

#### 8 — Join a room

Explicitly joins a room by ID or alias. Options 2, 3, and 6 attempt an
automatic join before their main action, but this option lets you join without
doing anything else.

---

#### 9 — Logout

Invalidates the current session token on the server and clears all local
state including the active thread.

---

### Typical workflow

```
1  Login as alice / hunter2
1  List threads               ← copy a room ID from the output
6  Switch active thread       ← paste the room ID; sets the default
1  List threads               ← room now shows ▶
2  View messages              ← press Enter to use the active room default
3  Post a message             ← press Enter to use the active room default
7  Get summary                ← press Enter to use the active room default
```

---

## API Endpoints Used

### Mapped endpoints (covered by MATRIX-MAPPING.md)

| Functional area | Matrix endpoint | Mapping entry |
|---|---|---|
| Auth | `POST /_matrix/client/v3/login` | #1 |
| Auth | `POST /_matrix/client/v3/logout` | #2 |
| List threads | `GET /_matrix/client/v3/joined_rooms` | #6 |
| Create thread | `POST /_matrix/client/v3/createRoom` | #7 |
| View messages | `GET /_matrix/client/v3/rooms/{roomId}/messages` | #10 |
| Post message | `PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}` | #11 |
| Set permissions | `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels` | #15/#16/#18 |
| Set permissions | `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules` | #15 |

---

### Missing endpoints — not covered by MATRIX-MAPPING.md

The following endpoints are required by this client but have **no corresponding
row in MATRIX-MAPPING.md**. Each entry explains why the gap exists.

---

#### 1. `POST /_matrix/client/v3/join/{roomIdOrAlias}`

**Functional area:** Seeing messages / Posting messages

**Why it's missing:**
The mapping has no "join room" entry because our custom API has no equivalent
step. In the custom API, canRead permission implicitly grants access — there is
no join handshake. In Matrix a client must explicitly join a room before it can
read its event timeline or send messages. This endpoint is therefore an
invisible prerequisite for functional areas 1 and 2 that the mapping never
needed to consider.

---

#### 2. `GET /_matrix/client/v3/rooms/{roomId}/state/m.room.name`

**Functional area:** Seeing messages (displaying thread titles)

**Why it's missing:**
Mapping entry #8 mentions `GET /_matrix/client/v3/rooms/{roomId}/state` (the
full state collection) as the analog for `GET /threads/:threadId`. A real
client never fetches the entire state bag just to display a name — it requests
the specific state event type. This sub-path is the standard way to read a
room's display name and must be called once per room when listing threads, but
the mapping only records the generic parent endpoint.

---

#### 3. `GET /_matrix/client/v3/sync`

**Functional area:** Seeing messages (efficient room discovery)

**Why it's missing:**
The mapping lists `GET /joined_rooms` (#6) as the analog for `GET /threads`,
but `/joined_rooms` returns only a list of room IDs — every room name then
requires a separate state call. In practice, Matrix clients use
`GET /_matrix/client/v3/sync` for the initial load because it returns room
names, membership state, and the latest events in a single response, avoiding
many round-trips. The mapping does not address sync at all because the custom
API has a single `GET /threads` endpoint that returns fully-populated `Thread`
objects; the N+1 problem that makes sync necessary simply does not arise in the
custom model.

---

#### 4. `GET /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`

**Functional area:** Setting read and post permissions

**Why it's missing:**
Mapping entries #15–#19 cover only the PUT (write) side of permissions. Reading
the current power levels is not mapped. However, Matrix requires the entire
`m.room.power_levels` state event to be re-sent on every update — you cannot
send a partial diff. A client must therefore GET the current event before
PUTting an updated version, or it would overwrite every field it doesn't
mention. The GET side is a mandatory prerequisite for the mapped PUT operations
but was omitted from the mapping because the mapping focused on logical
equivalence rather than implementation workflow.

---

#### 5. `GET /_matrix/client/v3/rooms/{roomId}/state/m.room.join_rules`

**Functional area:** Setting read and post permissions

**Why it's missing:**
Same reason as #4. The mapping covers only `PUT /_matrix/client/.../m.room.join_rules`
(#15) as the analog for `defaultCanRead`. Reading the current join rule before
updating it is not represented in the mapping.

---

#### 6. `POST /_matrix/client/v3/rooms/{roomId}/receipt/m.read/{eventId}`

**Functional area:** Switching which existing thread is being viewed

**Why it's missing:**
Mapping entry #22 correctly notes that `PUT /session/active-thread` has **no
Matrix equivalent** — Matrix treats room navigation as purely client-side state
and stores nothing server-side. This read-receipt endpoint is the best available
proxy: it tells the homeserver (and other clients) that the user has read up to
a given event in a specific room. That is semantically different from "currently
viewing", but it is the closest signal Matrix provides. Because #22 concludes
"no match", the mapping never lists any approximation, leaving this endpoint
entirely undocumented relative to the custom API.

---

#### 7. `POST /_matrix/client/v3/rooms/{roomId}/read_markers`

**Functional area:** Switching which existing thread is being viewed

**Why it's missing:**
Same reason as #6. This endpoint updates `m.fully_read` and `m.read` markers
in a room — another server-side signal about how far the user has read. Together
with the receipt endpoint it constitutes the two-pronged Matrix approximation of
an "active thread" switch. Neither appears in the mapping because the mapping
declared no equivalent and stopped there.

---

#### 8. `PUT /_matrix/client/v3/rooms/{roomId}/state/com.example.summary`
#### 9. `GET /_matrix/client/v3/rooms/{roomId}/state/com.example.summary`

**Functional area:** Getting a summary of the active thread

**Why they're missing:**
Mapping entry #20 correctly states that `POST /threads/:threadId/summary` has
no Matrix equivalent. Matrix has no native mechanism for triggering or caching
AI-generated content. These two endpoints are a **custom extension** used by
this client: the summary text is stored and retrieved as a room state event
under the non-standard event type `com.example.summary`. They are not Matrix
spec endpoints and therefore deliberately absent from the mapping — but a
complete client implementation still needs them to persist summaries across
sessions.

---

## Design Notes

### Summary generation

If `ANTHROPIC_API_KEY` is set, the client calls `claude-sonnet-4-6` with the
full message transcript to produce a concise summary. The result is optionally
stored as the `com.example.summary` custom state event so it survives
subsequent sessions. Without the API key the raw transcript is displayed
instead.

### Active thread tracking

Matrix has no server-side "active room" concept. This client tracks the active
room in memory (`activeRoomId`). Switching rooms sends a read receipt and sets
`m.read` / `m.fully_read` markers as the closest available Matrix signal, but
this state is lost when the process exits — mirroring the custom API's
per-session semantics.

### Permissions model differences

Our API uses boolean `defaultCanRead` / `defaultCanPost` flags. The Matrix
mapping is:

| Custom API | Matrix equivalent |
|---|---|
| `defaultCanRead: true` | `join_rule: "public"` — anyone can join and read |
| `defaultCanRead: false` | `join_rule: "invite"` — must be invited to see history |
| `defaultCanPost: true` | `events_default: 0` — any member can send messages |
| `defaultCanPost: false` | `events_default: 50` — only moderators (level ≥ 50) can send |

Per-user `canPost` overrides map to the `users` map in `m.room.power_levels`.
Matrix has no independent `canRead` override for an existing member — a user
either is or is not in the room.
