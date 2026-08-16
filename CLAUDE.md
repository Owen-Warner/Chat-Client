# Claude Context — Chat Client Server API

## Project Summary

This project is a chat client server API. The full API specification lives in `SERVER-API.md`. A Matrix-protocol CLI client lives in the `matrix-client/` folder. Do not read anything inside `Transcript Storage/` or `Testing Files/` — those folders are off-limits.

## What This Server Does

The server supports:
- User login and account creation (username + password)
- Listing, getting, and updating users (role changes)
- Creating, editing, and deleting threads
- Posting, editing, and deleting messages within threads
- Role-based and per-user read/post permissions on threads
- Tracking which thread a user is currently viewing (active thread)
- An AI-generated summary field on each thread, produced by calling Claude with all thread messages

## Key Design Decisions

- **Language:** TypeScript
- **Architecture:** MVC (Model, View, Controller)
- **Data format:** All requests and responses use JSON
- **HTTP methods:** Only `GET`, `POST`, and `PUT` are used. Deletions are performed via `POST` to a `/delete` or `/remove` sub-path (e.g. `POST /threads/:threadId/delete`).
- **Auth:** Username + password via `POST /login`. If the username doesn't exist, a new account is created. If it does, the password is verified. Returns a session token used as `Authorization: Bearer <token>` on all subsequent requests. `POST /logout` invalidates the token.
- **Global roles:** Two roles — `admin` and `user`. The first registered user is automatically a global admin. Global admins can promote other users. Global admins have full access everywhere.
- **Thread admins:** Each thread has an admin list (always includes the creator). Thread admins and global admins can edit/delete the thread, manage permissions, and manage the thread's admin list.
- **Permissions:** Each thread has `defaultCanRead` and `defaultCanPost` flags, plus per-user overrides that can grant or deny access to specific users. If a user cannot read, they also cannot post. Thread admins and global admins always have full access regardless of permissions.
- **Messages:** Always returned oldest-to-newest. Editable only by the original author or a global admin. Deletable by the original author, a thread admin, or a global admin. `GET /threads/:threadId/messages` supports `before` (ISO 8601 timestamp) and `limit` (integer, default 50) query parameters.
- **Threads:** Editable and deletable by thread admins or global admins.
- **Summary:** An AI-generated plain text field on the thread, produced by calling Claude with all thread messages. Cached on the thread (`summaryUpToDate: boolean`) and only regenerated when a new message has been posted since the last generation. Any user with effective `canRead` access can trigger generation via `POST /threads/:threadId/summary`.
- **Session/Active Thread:** Stored per-user in memory. Resets on logout — not persisted.
- **Multiple users:** Multiple clients can connect to the same server simultaneously, each with their own independent session.

## Controllers

| Controller             | Responsibility                                           |
|------------------------|----------------------------------------------------------|
| `AuthController`       | User login and logout                                    |
| `UserController`       | Listing, getting, and updating users                     |
| `ThreadController`     | Creating, editing, deleting, and listing threads         |
| `MessageController`    | Fetching, posting, editing, and deleting messages        |
| `PermissionController` | Reading, setting permissions, and managing thread admins |
| `SummaryController`    | Generating AI summaries for threads via Claude           |
| `SessionController`    | Managing which thread the user is currently viewing      |

## Error Codes

| Code                        | HTTP Status | Description                                                     |
|-----------------------------|-------------|-----------------------------------------------------------------|
| `INVALID_BODY`              | 400         | The request body is missing or malformed                        |
| `INVALID_CREDENTIALS`       | 401         | The provided password is incorrect                              |
| `UNAUTHORIZED`              | 401         | No valid session token was provided                             |
| `PERMISSION_DENIED`         | 403         | The authenticated user does not have permission for this action |
| `THREAD_NOT_FOUND`          | 404         | The requested thread does not exist                             |
| `MESSAGE_NOT_FOUND`         | 404         | The requested message does not exist                            |
| `USER_NOT_FOUND`            | 404         | The requested user does not exist                               |
| `SUMMARY_GENERATION_FAILED` | 502         | The Claude API call failed to generate a summary                |

## Response Format

All responses use a consistent envelope:
- Success: `{ success: true, data: T }`
- Error: `{ success: false, error: { code: string, message: string } }`

## Matrix Client (`matrix-client/`)

A working TypeScript CLI client that talks to one of the Matrix test servers using the Matrix Client-Server API (v3). It implements all six functional areas from the spec. The client follows MVC: models own Matrix API calls and state, the view owns console rendering, and the controller owns menu logic.

### Files

| File | Purpose |
|---|---|
| `index.ts` | Entry point — main menu loop |
| `types.ts` | Shared TypeScript interfaces |
| `models/state.ts` | Shared mutable session state (token, userId, activeRoom, etc.) |
| `models/api.ts` | `matrixRequest` HTTP helper and server config |
| `models/auth.ts` | `login` / `logout` |
| `models/rooms.ts` | `listRooms` / `createRoom` / `joinRoom` |
| `models/messages.ts` | `getMessages` / `postMessage` |
| `models/permissions.ts` | Power levels and join rules |
| `models/session.ts` | `setActiveThread` (read receipt + read\_markers) |
| `models/summary.ts` | `getCachedSummary` / `storeSummary` / `generateSummary` |
| `views/console.ts` | `ask` / `header` / `printRoom` / `printMessage` |
| `controllers/menu.ts` | All `menuXxx` handlers |
| `client.ts` | Original monolith (superseded by MVC structure above) |
| `package.json` | Dependencies: `@anthropic-ai/sdk`, `ts-node`, `typescript`, `@types/node` |
| `tsconfig.json` | TypeScript config targeting ES2020 / CommonJS |

### How to run

```bash
cd matrix-client
npm install
npm start          # runs ts-node index.ts
```

Target a different server with `MATRIX_SERVER_URL=http://localhost:8012 npm start`. Set `ANTHROPIC_API_KEY` to enable AI-generated thread summaries via `claude-sonnet-4-6`.

### What it does

| Menu option | Functional area | Key Matrix endpoints |
|---|---|---|
| 1 | List threads | `GET /joined_rooms` + `GET /state/m.room.name` per room |
| 2 | View messages | `POST /join/{roomId}` (auto), `GET /rooms/{roomId}/messages` |
| 3 | Post message | `POST /join/{roomId}` (auto), `PUT /send/m.room.message/{txnId}` |
| 4 | Create thread | `POST /createRoom` |
| 5 | Set permissions | `GET/PUT /state/m.room.power_levels`, `GET/PUT /state/m.room.join_rules` |
| 6 | Switch active thread | `POST /receipt/m.read/{eventId}`, `POST /read_markers` |
| 7 | Get summary | `GET/PUT /state/com.example.summary` (custom), Anthropic SDK |
| 8 | Join a room | `POST /join/{roomId}` |

## Web Client (`web-client/`)

A browser-based single-page app backed by a small Express proxy server. All Matrix API calls go through the local proxy (avoiding CORS), and the Anthropic API key stays server-side. Follows MVC: `api.ts` owns Matrix API calls, `render.ts` owns DOM rendering, `app.ts` owns event wiring and orchestration.

### Files

| File | Purpose |
|---|---|
| `server.ts` | Express server: proxies `/_matrix`, exposes `/api/summary`, `/api/autocorrect`, `/api/decorate`, `/api/emojify` via Ollama, `/api/transcribe` via Whisper, serves `public/`; auto-starts `ollama serve` on launch |
| `public/index.html` | Single-page app shell — HTML, CSS (dark/light/party themes), all modals |
| `src/app.ts` | Controller — event wiring, room orchestration, settings state, audio recording |
| `src/api.ts` | Model — all Matrix API calls (`matrixFetch`, `syncOnce`, `getRoomMembers`, etc.) |
| `src/adapters.ts` | Converts matrix-js-sdk events to local `MatrixEvent` format (`sdkEventToLocal`) |
| `src/render.ts` | View — pure DOM rendering functions, display name resolution, typing indicator |
| `src/state.ts` | Shared mutable session state (token, userId, rooms, sync token, timers, etc.) |
| `src/types.ts` | Shared TypeScript interfaces (`Room`, `MatrixEvent`, `RoomShellCallbacks`, `ReactionSummary`, etc.) |
| `src/config.ts` | Constants (`TOAST_DURATION_MS`, `POWER_LEVEL_MODERATOR`, `LOAD_MORE_LIMIT`, `SUMMARY_MESSAGE_LIMIT`) |
| `tests/unit.test.ts` | 31 unit tests (no server required) — run with `npm run test:unit` |
| `TESTING.md` | Testing plan and manual test checklist |
| `package.json` | Dependencies: `express`, `http-proxy-middleware`, `@anthropic-ai/sdk`, `open`, `@xenova/transformers` |

### How to run

```bash
cd web-client
npm install
npm run dev        # builds frontend, starts Express on port 3000, opens the browser, starts Ollama
```

Run unit tests (no server needed):
```bash
npm run test:unit
```

Change the port with `PORT=4000 npm run dev`. Change the target homeserver in `config.json` or via `MATRIX_SERVER_URL` env var.

### What it does

| Feature | UI element |
|---|---|
| Login / Register | Login screen with Sign in / Register tabs |
| View messages | Click a room in the sidebar; backward pagination via "Load older messages" |
| Post a message | Compose bar at the bottom (Enter or Send button) |
| Image upload | 📷 button in compose bar — JPEG/PNG/GIF only, max 10 MB; uploaded via Matrix content API |
| Message reactions | Emoji picker on each message bubble — toggle reactions via Matrix `m.reaction` events |
| Create a thread | **+ New Room** button in the sidebar |
| Join a room | **Join Room** button in the sidebar |
| Set permissions | **Permissions** button in the room header (power levels + join rules + per-user overrides, invite, kick) |
| Switch active thread | Clicking a room (sends read receipt + read\_markers) |
| AI thread summary | **Summary** button in the room header (Ollama `llama3.2:3b`, custom instructions, cached) |
| Per-room nickname | **Nickname** button in the room header (display name + name color via `com.example.name_color` state event) |
| Room members list | **Members** button in the room header |
| Typing indicators | 1–3 typers listed by name; 4+ shows "Multiple users are typing…" (SDK `RoomMemberEvent.Typing`) |
| Message search | **Search** button in room header — filters loaded messages and highlights keywords |
| Speech-to-text | 🎤 button in compose bar — MediaRecorder captures audio, client encodes 16 kHz mono WAV, server transcribes via Whisper (`Xenova/whisper-base`, lazy-loaded ~150 MB) |
| Settings | **⚙** button in header — persisted in `localStorage` |

### Settings (⚙ menu)

| Setting | Default | Description |
|---|---|---|
| Theme | Dark | Toggles `body.light` CSS override for light mode |
| Party Mode | Off | Rainbow animation on title/header; 25 falling emoji confetti pieces |
| AI Autocorrect (Speech) | Off | Passes Whisper transcript through `/api/autocorrect` (Ollama) before inserting into compose box |
| AI Autocorrect (Typed) | Off | Passes manually typed message through `/api/autocorrect` (Ollama) before sending; aborts send on failure |
| Emoji Translation | Off | Passes typed message through `/api/emojify` (Ollama) before sending; aborts send on failure |
| Message Decoration | Off | Adds emoji decorations to typed message via `/api/decorate` (Ollama) before sending; aborts send on failure |

### Server endpoints

| Endpoint | Purpose |
|---|---|
| `POST /api/summary` | Summarise chat messages via Ollama (`llama3.2:3b`) |
| `POST /api/autocorrect` | Correct grammar/phrasing of text via Ollama — used for both speech and typed autocorrect |
| `POST /api/decorate` | Add emoji decorations to a message via Ollama |
| `POST /api/emojify` | Translate a typed message into emojis via Ollama |
| `POST /api/transcribe` | Speech-to-text — accepts `{ audio: base64 WAV }`, returns `{ text }` via Whisper (`Xenova/whisper-base`) |
| `GET /api/transcribe/ready` | Returns `{ ready: boolean }` — true once the Whisper model has finished loading |

---

## What Has Not Been Decided Yet

- The specific server runtime or framework (e.g. Node.js, Deno, Bun, Express, etc.)
- How the server is hosted or deployed
- Database or storage layer
- Password hashing strategy
- How session tokens are generated and stored (e.g. JWT, random token in an in-memory map)

## Notes
- Ignore Old Assorted Files and Transcript Storage
