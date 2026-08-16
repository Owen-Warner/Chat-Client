# Matrix API Mapping

Maps each endpoint in `SERVER-API.md` to its closest Matrix Client-Server API equivalent.

---

## Endpoint Mappings

### 1. `POST /login` → `POST /_matrix/client/v3/login`
Direct match. Both accept credentials and return a session token. Matrix uses `m.login.password` as the login type, with the token returned as `access_token`. First-user-becomes-admin is a server-side detail handled internally.

### 2. `POST /logout` → `POST /_matrix/client/v3/logout`
Direct match. Both invalidate the current session token. Matrix also offers `POST /_matrix/client/v3/logout/all` to invalidate all sessions simultaneously, which has no equivalent in our API.

### 3. `GET /users` → `GET /_matrix/client/v3/user_directory/search` / homeserver admin API
Loose match. Matrix has no simple "list all users" endpoint in its client API. User discovery is done via directory search, and full user listing is a homeserver admin API concern. Our endpoint is simpler and unconditionally available to authenticated users.

### 4. `GET /users/:userId` → `GET /_matrix/client/v3/profile/{userId}`
Close match. Matrix's profile endpoint returns display name and avatar URL. Our `User` object returns `id`, `username`, and `role` — role is not a native Matrix client-API concept and is managed at the server admin level instead.

### 9. `POST /threads/:threadId/delete` → Synapse admin API `POST /_synapse/admin/v1/rooms/{roomId}/delete`
Loose match. The Matrix client API has no concept of destroying a room — clients can only leave rooms. True deletion requires Synapse's server admin API. Our endpoint is available to any thread admin or global admin through the normal client API.

### 10. `GET /threads/:threadId/messages` → `GET /_matrix/client/v3/rooms/{roomId}/messages`
Close match. Both paginate through a room's message history. Matrix paginates using opaque `from`/`to` tokens and a `dir` (direction) parameter; our API uses a `before` ISO 8601 timestamp and a `limit`. The underlying concept is the same but the pagination model differs.

### 11. `POST /threads/:threadId/messages` → `PUT /_matrix/client/v3/rooms/{roomId}/send/{eventType}/{txnId}`
Close match. Both post a new message to a room/thread. Matrix uses `PUT` with a client-generated transaction ID for idempotency, and wraps content in an `m.room.message` event with a `msgtype` (e.g. `m.text`) and `body`. Our API uses `POST` with just a `content` string.

### 12. `PUT /threads/:threadId/messages/:messageId` → `PUT /_matrix/client/v3/rooms/{roomId}/send/m.room.message/{txnId}` (with `m.replace` relation)
Indirect match. Matrix doesn't edit events in-place — it sends a new event with `m.relates_to: { rel_type: "m.replace" }` pointing to the original, plus an `m.new_content` field. Clients are responsible for rendering the latest version. Our API directly updates the existing message.

---

### 13. `POST /threads/:threadId/messages/:messageId/delete` → `PUT /_matrix/client/v3/rooms/{roomId}/redact/{eventId}/{txnId}`
Close but semantically different. Matrix's equivalent is redaction, not deletion — it strips the event's content but leaves a tombstone event in the timeline. Our API removes the message entirely. Matrix also uses `PUT` with a transaction ID; we use `POST` to a `/delete` sub-path.

### 14. `GET /threads/:threadId/permissions` → `GET /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels` + `m.room.join_rules`
Partial match. Matrix stores permissions across multiple state events — `m.room.power_levels` controls who can post/kick/invite, and `m.room.join_rules` controls who can join (i.e. read). Our single `ThreadPermissions` object with `defaultCanRead`, `defaultCanPost`, and `userOverrides` spans both of these Matrix concepts.

### 15. `PUT /threads/:threadId/permissions` → `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels` + `m.room.join_rules`
Partial match. Updating our default flags maps to sending updated state events for `m.room.power_levels` and/or `m.room.join_rules`. Matrix's power level model is numeric (users have a level; actions require a minimum level), whereas our model is a simple boolean pair.

### 16. `POST /threads/:threadId/admins/:userId` → `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`
Indirect match. Matrix has no explicit admin list — elevated status is represented by assigning a user a high power level (typically 100) in the `m.room.power_levels` state event. Our `admins` array is a discrete list; Matrix's equivalent is a continuous numeric scale baked into a single state event shared by all users.

---

### 17. `POST /threads/:threadId/admins/:userId/remove` → `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`
Indirect match, same mechanism as adding an admin. To remove admin status in Matrix, you send an updated `m.room.power_levels` event with that user's level reduced back to the room default. Our API has an explicit remove action at a dedicated path; Matrix achieves this by overwriting the shared power levels state event.

### 18. `PUT /threads/:threadId/permissions/users/:userId` → `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`
Partial match. Per-user overrides map to the `users` map inside `m.room.power_levels`, where each user gets a single numeric level. Our model allows `canRead` and `canPost` to be overridden independently as booleans — Matrix has no way to grant post access while denying read, or vice versa, through a single power level value.

### 19. `POST /threads/:threadId/permissions/users/:userId/remove` → `PUT /_matrix/client/v3/rooms/{roomId}/state/m.room.power_levels`
Same mechanism as #18. Removing a user override means deleting that user's entry from the `users` map in the power levels event, which reverts them to `users_default`. Our API has a dedicated remove path; Matrix does it by updating the same shared state event.

### 20. `POST /threads/:threadId/summary` → No Matrix equivalent
No match. Matrix has no concept of AI-generated summaries. The closest approximation would be storing a result as a custom room state event (e.g. `com.example.summary`) but there is no native Matrix endpoint or mechanism for triggering or caching AI-generated content.

---

### 21. `GET /session` → `GET /_matrix/client/v3/account/whoami`
Close match. Both return information about the currently authenticated user. Matrix's `whoami` returns `user_id`, `device_id`, and `is_guest`. Our `Session` object is richer — it also includes `activeThreadId` and `role`, neither of which Matrix tracks in its session concept.

### 22. `PUT /session/active-thread` → No Matrix equivalent
No match. Matrix has no concept of a user's currently viewed room tracked server-side. Room navigation is purely client-side state in Matrix. Our active thread is stored in the server session and resets on logout, making it a server-side concept with no Matrix analog.

---

### 5. `PUT /users/:userId` → homeserver admin API (`PUT /_synapse/admin/v2/users/{userId}`)
Loose match. Changing a user's global role has no client-API equivalent in Matrix. Synapse exposes an admin REST API for this, but it is outside the standard Matrix spec and requires homeserver-level access. Our endpoint is accessible to any global admin through the normal authenticated client API.

### 6. `GET /threads` → `GET /_matrix/client/v3/joined_rooms`
Partial match. Matrix returns only a list of room IDs, not full room objects. Assembling the equivalent of our `Thread[]` response would require a follow-up call per room. Our endpoint also filters by effective `canRead` permission and returns full `Thread` objects in a single response.

### 7. `POST /threads` → `POST /_matrix/client/v3/createRoom`
Close match. Both create a new room/thread and automatically make the creator an admin. Matrix's `createRoom` is significantly richer — it supports invites, room aliases, visibility settings, presets, and initial state events. Our endpoint only accepts a `title`.

### 8. `GET /threads/:threadId` → `GET /_matrix/client/v3/rooms/{roomId}/state`
Partial match. In Matrix, room state is a collection of individual state events (name, topic, power levels, membership, etc.) rather than a single structured object. Reconstructing our `Thread` shape would require assembling data from multiple state events. Our endpoint returns one clean, unified object.

---

## Differences: Local vs. Matrix

- **User listing:** Matrix has no client-API equivalent of `GET /users`. Listing all users requires server admin access in Matrix; our API exposes this to any authenticated user.
- **User roles:** Our `role` field (`admin` | `user`) is a first-class field on `User`. Matrix has no equivalent global role concept in the client API — admin status is a homeserver-level concern not exposed to clients.
- **Login type:** Matrix login is typed (`m.login.password`, `m.login.sso`, etc.). Our login endpoint only supports password login and doesn't use a type discriminator.
- **Session token field name:** Matrix returns `access_token`; our API returns `token` inside a `Session` object that also includes user info and `activeThreadId`.
- **Logout all:** Matrix supports logging out all sessions at once (`/logout/all`); our API only invalidates the current token.
- **Role management:** Our `PUT /users/:userId` is a normal client API endpoint. The Matrix equivalent is a Synapse-specific admin API outside the standard spec, requiring homeserver-level access rather than just a privileged user token.
- **Thread listing:** `GET /threads` returns full `Thread` objects filtered by permission. Matrix's `GET /joined_rooms` only returns room IDs; building an equivalent list requires N+1 requests.
- **Thread creation:** Our `POST /threads` only accepts `title`. Matrix's `createRoom` supports a much richer set of options (aliases, presets, invites, visibility, initial state).
- **Thread details:** Our `GET /threads/:threadId` returns a single unified object. Matrix represents room state as a bag of typed state events that must be assembled client-side.
- **Thread deletion:** Our `POST /threads/:threadId/delete` is accessible to thread admins via the client API. Matrix has no client-API room deletion; it requires Synapse's server admin API.
- **Message pagination:** Our API paginates with a `before` ISO 8601 timestamp; Matrix uses opaque pagination tokens with a `dir` parameter for forward/backward traversal.
- **Sending messages:** Matrix uses `PUT` with a client-generated transaction ID for idempotency; our API uses `POST`. Matrix also requires a `msgtype` discriminator (e.g. `m.text`) inside the event content.
- **Editing messages:** Matrix never mutates events — edits are new events with an `m.replace` relation. Our API updates the message in place and tracks `editedAt` on the original record.
- **Message deletion:** Matrix redacts events, leaving a tombstone in the timeline. Our API removes the message entirely with no trace.
- **Permissions model:** Our `ThreadPermissions` uses boolean `defaultCanRead`/`defaultCanPost` flags. Matrix uses a numeric power level system spread across `m.room.power_levels` and `m.room.join_rules` state events — there is no direct boolean equivalent.
- **Thread admin list:** Our API maintains an explicit `admins` string array on the thread. Matrix has no such list — admin status is encoded as a numeric power level in the `m.room.power_levels` state event.
- **Per-user permission overrides:** Our model supports independent boolean overrides for `canRead` and `canPost` per user. Matrix assigns each user a single numeric power level; you cannot grant post access without read access through the power level system alone.
- **Removing user overrides:** Both our API and Matrix revert the user to the room/thread default, but our API has a dedicated endpoint while Matrix requires resending the entire `m.room.power_levels` event with the user's entry removed.
- **AI summary:** `POST /threads/:threadId/summary` has no Matrix equivalent. Matrix has no native mechanism for triggering or storing AI-generated content.
- **Session object:** Our `GET /session` returns a richer object than Matrix's `whoami` — it includes `role` and `activeThreadId` in addition to user identity fields.
- **Active thread:** `PUT /session/active-thread` has no Matrix equivalent. Matrix treats room navigation as purely client-side state; our server tracks which thread the user is currently viewing as part of the session.
