# Testing Plan — Matrix Web Client

## Overview

Testing is split into two layers:

1. **Unit tests** — pure logic with no server, homeserver, or Ollama required. Run in Node.js with the built-in `assert` module. Located in `tests/unit.test.ts`.
2. **Manual / integration tests** — features that depend on a live Matrix homeserver, Ollama, or a browser (DOM, audio, reactions). These are described below as a structured checklist.

---

## Running Unit Tests

```bash
cd web-client
npm run test:unit
```

No environment variables or running services needed.

---

## Unit Test Coverage

### `escHtml` — HTML-entity escaping
Tests that `&`, `<`, `>`, and `"` are each replaced correctly, that plain text passes through unchanged, and that the function does not double-escape already-escaped entities.

### `localpart` — Matrix user-ID parsing
Tests extraction of the localpart from standard IDs (`@alice:server.com`), IDs with port numbers, numeric localparts, and fallback for malformed input.

### `senderLabel` — Display-name resolution
Tests that a known display name is preferred over the localpart, that the fallback chain works when the name map is empty or the user is absent, and that a malformed user ID passes through unchanged.

### `typingLabel` — Typing indicator text
Tests the four display cases: zero typers (empty string), one typer ("X is typing…"), two typers ("X and Y are typing…"), three typers listed by name ("X, Y, and Z are typing…"), and four-or-more ("Multiple users are typing…"). The boundary between named list and generic message is 3 → 4.

### `buildTranscript` — Message transcript formatting
Tests that an empty message list produces an empty string, that a single message is formatted with an ISO 8601 timestamp and `sender: body`, that two messages are joined with a newline, and that order is preserved.

### `buildSystemPrompt` — AI summary system message
Tests that the default (no custom instructions) system prompt contains the word "concise" and no instruction marker, and that a non-empty `instructions` string is embedded with the "Follow these additional instructions" prefix. Also verifies that an empty string is treated as falsy (same as no instructions).

---

## Manual / Integration Test Checklist

Run these with a local Matrix homeserver (e.g. Synapse on `localhost:8008`) and Ollama running.

### Authentication
- [ ] Register a new account — login screen shows, successful registration logs in directly
- [ ] Log in with existing credentials — reaches room list
- [ ] Wrong password shows an error toast
- [ ] Logging out returns to the login screen and clears session

### Room list and navigation
- [ ] Joined rooms appear in the sidebar
- [ ] Clicking a room opens it and renders messages
- [ ] Creating a new room via "+ New Room" and it appears in the sidebar
- [ ] Joining an existing room via "Join Room" by room ID

### Messages
- [ ] Sending a message appears immediately (local echo)
- [ ] Another connected client's messages appear without a page reload
- [ ] Editing own message via the edit button updates the body in place
- [ ] Deleting a message removes it from the list
- [ ] "Load older messages" paginates backwards and preserves scroll position

### Permissions and admin controls
- [ ] Room creator can open Permissions modal and toggle join rules
- [ ] Promoting another user to moderator via power-level controls
- [ ] Non-admin cannot edit or delete other users' messages (no buttons shown)

### AI features (require Ollama)
- [ ] Summary button generates a summary from loaded messages
- [ ] Summary button with custom instructions uses those instructions
- [ ] Autocorrect (typed) corrects a grammatically wrong message before sending
- [ ] Emoji translation converts a typed message to emojis
- [ ] Message decoration adds emoji to the message body

### Speech-to-text (require microphone + Whisper model)
- [ ] Clicking the mic button starts recording (button shows ⏹)
- [ ] Stopping recording transcribes and inserts text into compose box
- [ ] Autocorrect (speech) option further corrects the transcription

### Edge cases
- [ ] Sending an empty message does nothing
- [ ] Sending a message with `<`, `>`, `&` renders safely (XSS guard)
- [ ] Uploading an image over 10 MB shows an error toast
- [ ] Uploading a non-image file type shows an error toast
- [ ] Switching rooms mid-operation (e.g. during "Load older") does not render into the wrong room

### Settings
- [ ] Dark / light theme toggle persists across page reload
- [ ] Party mode displays falling emoji overlay
- [ ] Disabling party mode removes the overlay
