# Matrix Web Client

A browser-based single-page chat client for a Matrix homeserver. An Express proxy server keeps credentials and AI keys server-side and handles CORS.

## Prerequisites

- Node.js 18+
- A running Matrix homeserver (default: `http://localhost:8008`, configurable via `config.json` or `MATRIX_SERVER_URL`)
- [Ollama](https://ollama.com) with the `llama3.2:3b` model for AI features (auto-started on launch)
- Optional: `ANTHROPIC_API_KEY` is not used by the web client (Ollama handles AI features here)

## Setup

```bash
cd web-client
npm install
```

## Running

```bash
npm run dev
```

Builds the frontend, starts Express on port 3000, opens `http://localhost:3000` in your browser, and launches `ollama serve` automatically.

**Change the port:**
```bash
PORT=4000 npm run dev
```

**Change the target homeserver:** edit `config.json` or set `MATRIX_SERVER_URL`:
```bash
MATRIX_SERVER_URL=http://1970-kf-vm1.cs.brown.edu:8010 npm run dev
```

**Change the Ollama URL:**
```bash
OLLAMA_URL=http://my-ollama-host:11434 npm run dev
```

## Running Tests

Unit tests require no server, homeserver, or Ollama:

```bash
npm run test:unit
```

See `TESTING.md` for the full testing plan and manual test checklist.

## What It Does

| Feature | UI element |
|---|---|
| Login / Register | Login screen with Sign in / Register tabs |
| View messages | Click a room in the sidebar; backward pagination via "Load older messages" |
| Post a message | Compose bar at the bottom (Enter or Send button) |
| Image upload | 📷 button in compose bar — JPEG/PNG/GIF only, max 10 MB |
| Message reactions | Emoji picker on each message bubble — toggle reactions via Matrix `m.reaction` events |
| Create a thread | **+ New Room** button in the sidebar |
| Join a room | **Join Room** button in the sidebar |
| Set permissions | **Permissions** button in the room header (power levels + join rules + per-user overrides) |
| Switch active thread | Clicking a room (sends read receipt + read\_markers) |
| AI thread summary | **Summary** button in the room header (Ollama `llama3.2:3b`, custom instructions, cached) |
| Per-room nickname | **Nickname** button in the room header |
| Room members list | **Members** button in the room header |
| Typing indicators | 1–3 typers listed by name; 4+ shows "Multiple users are typing…" |
| Message search | **Search** button in room header — filters loaded messages |
| Speech-to-text | 🎤 button — records audio, transcribes via Whisper (`Xenova/whisper-base`, ~150 MB download on first use) |
| Settings | **⚙** button — theme, party mode, AI autocorrect, emoji translation, message decoration |

## Settings

| Setting | Default | Description |
|---|---|---|
| Theme | Dark | Light/dark toggle |
| Party Mode | Off | Falling emoji overlay |
| AI Autocorrect (Speech) | Off | Passes Whisper transcript through Ollama before inserting into compose box |
| AI Autocorrect (Typed) | Off | Passes typed message through Ollama before sending |
| Emoji Translation | Off | Translates typed message to emojis via Ollama before sending |
| Message Decoration | Off | Adds emoji decorations to typed message via Ollama before sending |

## Architecture

| File | Role |
|---|---|
| `server.ts` | Express server: proxies `/_matrix`, exposes `/api/summary`, `/api/autocorrect`, `/api/decorate`, `/api/emojify`, `/api/transcribe` via Ollama/Whisper; auto-starts `ollama serve` |
| `public/index.html` | Single-page app shell — HTML and CSS |
| `src/app.ts` | Controller — event wiring, room orchestration, settings state, audio recording |
| `src/api.ts` | Model — all Matrix API calls |
| `src/adapters.ts` | Converts matrix-js-sdk events to local `MatrixEvent` format |
| `src/render.ts` | View — pure DOM rendering functions |
| `src/state.ts` | Shared mutable session state |
| `src/types.ts` | Shared TypeScript interfaces |
| `src/config.ts` | Named constants (`TOAST_DURATION_MS`, `POWER_LEVEL_MODERATOR`, etc.) |
| `tests/unit.test.ts` | 31 unit tests — run with `npm run test:unit` |
| `TESTING.md` | Testing plan and manual test checklist |
