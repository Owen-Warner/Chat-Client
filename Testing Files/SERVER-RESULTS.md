# Server Test Results

## v2 results — 93 tests, ports 8010–8013 (`server-tests-v2.ts`)

| Server | Score | Failures |
|--------|-------|----------|
| :8010  | 65/93 | 28       |
| :8011  | 73/93 | 20       |
| :8012  | 73/93 | 20       |
| :8013  | 61/93 | 32       |

## v3 results — Section V + W, ports 8011–8012 (`server-tests.ts`)

Sections V and W only (state resolution, event auth, membership enforcement). 23 tests total.

| Server | Score  | Failures |
|--------|--------|----------|
| :8011  | 22/23  | 1        |
| :8012  | 22/23  | 1        |

**Failure (both servers):**
- `V.5` — User B at exactly the required event level (75) cannot send the event; server uses strict `>` instead of `>=` when comparing power level to per-event-type threshold. This violates the Matrix spec.

**All 12 Section W tests pass on both servers:**
- W.1–W.3: State conflict / rapid/concurrent writes resolve deterministically with no duplicate state entries
- W.4–W.5: Power level escalation correctly rejected (level-0 can't touch power_levels; level-50 can't grant above own level)
- W.6–W.9: Kicked, banned, and non-member users correctly blocked from sending messages and state events
- W.10–W.12: Non-existent room returns 403/404; non-member blocked from state; low-level user cannot unban

---

## Failures shared by all four servers

These 20 failures appeared on every server. They likely reflect either deliberate Synapse behavior (e.g. `history_visibility: shared` allowing kicked users to read history) or custom endpoints not implemented on a standard Matrix server (Section 6).

**Section 1 — Seeing Messages**
- `W1.5` Edit event in chunk; original has `unsigned.m.relations.m.replace`
- `C1.1` Kicked User B gets 403 M_FORBIDDEN on messages
- `C1.3` Kicking User B again removes read access

**Section 2 — Posting Messages**
- `C2.3` POST with empty body returns 400 M_BAD_JSON or M_MISSING_PARAM

**Section 4 — Permissions**
- `W4.2` Non-member User C gets 403 M_FORBIDDEN on messages
- `W4.4` Kicking User C again removes read access
- `C4.2` Removing User C from users map reverts them to `users_default:0`
- `C4.4` Non-member User C cannot read power_levels state

**Section 6 — Summary (all 8 tests)** *(custom endpoint, not a Matrix API)*
- `W6.1` POST summary on stale thread returns non-null summary and `summaryUpToDate:true`
- `W6.2` Calling summary again immediately returns same value (cache hit)
- `W6.3` New message invalidates cache; next summary reflects new content
- `W6.4` Summary on empty room returns non-null summary and `summaryUpToDate:true`
- `C6.1` Non-member User C gets PERMISSION_DENIED on summary
- `C6.3` Summary with no Authorization returns UNAUTHORIZED
- `C6.4` W6.3 summary differs from W6.1 summary (regenerated, not appended or stale)
- `C6.5` Room admin (User A) can get summary with invite-only join_rule active

**Section 7 — Banning**
- `C7.1` User C (non-admin) cannot ban User B

**Section 10 — Room State**
- `C10.1` Kicked (non-member) User C cannot GET full room state list

**Section 11 — Registration / Invite Flows**
- `C11.1` Inviting an already-joined member returns 400 or 403
- `C11.2` Inviting a non-existent local user returns 400, 403, or 404

---

## :8010 — 65/93

### Unique failures (8 extra beyond shared, 28 total)

- `W1.1` GET messages as User A contains the 3 posted messages
- `W1.4` Paginating to 2nd message timestamp returns only 1st message
- `C1.6` Redacted event has `content:{}` and `unsigned.redacted_because` set
- `W2.3` User B's message appears last in dir=f listing
- `W2.4` `sender` field on User B's event equals `userIdB`
- `W8.1` m.notice message type accepted and appears in timeline
- `W8.2` m.emote message type accepted and appears in timeline
- `C8.2` Message body content is preserved exactly as sent

### Passing tests (65)

**Section 1:** W1.2, W1.3, W1.6, C1.2, C1.4, C1.5
**Section 2:** W2.1, W2.2, C2.1, C2.2, C2.4, C2.5, C2.6
**Section 3:** W3.1, W3.2, W3.3, W3.4, W3.5, W3.6, C3.1, C3.2, C3.3, C3.4
**Section 4:** W4.1, W4.3, W4.5, W4.6, W4.7, C4.1, C4.3
**Section 5:** W5.1, W5.2, W5.3, W5.4, C5.1, C5.2, C5.3, C5.4, C5.5
**Section 6:** C6.2
**Section 7:** W7.1, W7.2, W7.3, C7.2, C7.3
**Section 8:** W8.3, W8.4, C8.1
**Section 9:** W9.1, W9.2, W9.3, W9.4, C9.1, C9.2
**Section 10:** W10.1, W10.2, W10.3, W10.4, C10.2, C10.3
**Section 11:** W11.1, W11.2, W11.3, W11.4, C11.3

---

## :8011 — 73/93

### Unique failures

None beyond the shared failures above.

### Passing tests (73)

**Section 1:** W1.1, W1.2, W1.3, W1.4, W1.6, C1.2, C1.4, C1.5, C1.6
**Section 2:** W2.1, W2.2, W2.3, W2.4, C2.1, C2.2, C2.4, C2.5, C2.6
**Section 3:** W3.1, W3.2, W3.3, W3.4, W3.5, W3.6, C3.1, C3.2, C3.3, C3.4
**Section 4:** W4.1, W4.3, W4.5, W4.6, W4.7, C4.1, C4.3
**Section 5:** W5.1, W5.2, W5.3, W5.4, C5.1, C5.2, C5.3, C5.4, C5.5
**Section 6:** C6.2
**Section 7:** W7.1, W7.2, W7.3, C7.2, C7.3
**Section 8:** W8.1, W8.2, W8.3, W8.4, C8.1, C8.2
**Section 9:** W9.1, W9.2, W9.3, W9.4, C9.1, C9.2
**Section 10:** W10.1, W10.2, W10.3, W10.4, C10.2, C10.3
**Section 11:** W11.1, W11.2, W11.3, W11.4, C11.3

---

## :8012 — 73/93

### Unique failures

None beyond the shared failures above. Identical results to :8011.

### Passing tests (73)

**Section 1:** W1.1, W1.2, W1.3, W1.4, W1.6, C1.2, C1.4, C1.5, C1.6
**Section 2:** W2.1, W2.2, W2.3, W2.4, C2.1, C2.2, C2.4, C2.5, C2.6
**Section 3:** W3.1, W3.2, W3.3, W3.4, W3.5, W3.6, C3.1, C3.2, C3.3, C3.4
**Section 4:** W4.1, W4.3, W4.5, W4.6, W4.7, C4.1, C4.3
**Section 5:** W5.1, W5.2, W5.3, W5.4, C5.1, C5.2, C5.3, C5.4, C5.5
**Section 6:** C6.2
**Section 7:** W7.1, W7.2, W7.3, C7.2, C7.3
**Section 8:** W8.1, W8.2, W8.3, W8.4, C8.1, C8.2
**Section 9:** W9.1, W9.2, W9.3, W9.4, C9.1, C9.2
**Section 10:** W10.1, W10.2, W10.3, W10.4, C10.2, C10.3
**Section 11:** W11.1, W11.2, W11.3, W11.4, C11.3

---

## :8013 — 61/93

### Unique failures (12 extra beyond shared, 32 total)

- `W1.1` GET messages as User A contains the 3 posted messages
- `W1.4` Paginating to 2nd message timestamp returns only 1st message
- `C1.6` Redacted event has `content:{}` and `unsigned.redacted_because` set
- `W2.2` Most recent message (dir=b, limit=1) is User B's message
- `W2.3` User B's message appears last in dir=f listing
- `W2.4` `sender` field on User B's event equals `userIdB`
- `C2.1` `events_default:50` prevents User B (level 0) from posting
- `W4.5` Member User C with `events_default:50` can read but not post
- `W8.1` m.notice message type accepted and appears in timeline
- `W8.2` m.emote message type accepted and appears in timeline
- `C8.2` Message body content is preserved exactly as sent
- `W9.3` Incremental sync with `since` token contains newly posted event

### Passing tests (61)

**Section 1:** W1.2, W1.3, W1.6, C1.2, C1.4, C1.5
**Section 2:** W2.1, C2.2, C2.4, C2.5, C2.6
**Section 3:** W3.1, W3.2, W3.3, W3.4, W3.5, W3.6, C3.1, C3.2, C3.3, C3.4
**Section 4:** W4.1, W4.3, W4.6, W4.7, C4.1, C4.3
**Section 5:** W5.1, W5.2, W5.3, W5.4, C5.1, C5.2, C5.3, C5.4, C5.5
**Section 6:** C6.2
**Section 7:** W7.1, W7.2, W7.3, C7.2, C7.3
**Section 8:** W8.3, W8.4, C8.1
**Section 9:** W9.1, W9.2, W9.4, C9.1, C9.2
**Section 10:** W10.1, W10.2, W10.3, W10.4, C10.2, C10.3
**Section 11:** W11.1, W11.2, W11.3, W11.4, C11.3
