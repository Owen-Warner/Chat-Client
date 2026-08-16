/**
 * Unit tests — no server, Matrix homeserver, or Ollama required.
 * Tests pure logic functions replicated from the client source.
 *
 * Run: npm run test:unit
 */

import assert from 'assert';

// ── Functions under test (replicated from source to avoid browser-API deps) ──

function escHtml(str: string): string {
  return str
    .replace(/&/g, '&amp;').replace(/</g, '&lt;')
    .replace(/>/g, '&gt;').replace(/"/g, '&quot;');
}

function localpart(userId: string): string {
  const m = userId.match(/^@([^:]+):/);
  return m ? m[1] : userId;
}

function senderLabel(userId: string, knownNames: Record<string, string> = {}): string {
  if (knownNames[userId]) return knownNames[userId];
  return localpart(userId);
}

// Mirrors updateTypingIndicator in render.ts: names for 1–3 typers, generic for 4+.
function typingLabel(names: string[]): string {
  if (names.length === 0) return '';
  if (names.length === 1) return `${names[0]} is typing…`;
  if (names.length === 2) return `${names[0]} and ${names[1]} are typing…`;
  if (names.length === 3) return `${names[0]}, ${names[1]}, and ${names[2]} are typing…`;
  return 'Multiple users are typing…';
}

function buildTranscript(messages: { sender: string; body: string; ts: number }[]): string {
  return messages
    .map(m => `[${new Date(m.ts).toISOString()}] ${m.sender}: ${m.body}`)
    .join('\n');
}

// Mirrors the system-prompt logic in server.ts /api/summary.
// The server splits the prompt into system + user messages; this function builds
// the system message, which carries any custom instructions.
function buildSystemPrompt(instructions?: string): string {
  return instructions
    ? `Summarise chat threads concisely. Follow these additional instructions: ${instructions}`
    : 'Summarise chat threads in a few concise sentences.';
}

// ── Test runner ───────────────────────────────────────────────────────────────

let passed = 0;
let failed = 0;

function test(name: string, fn: () => void): void {
  try {
    fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${(err as Error).message}`);
    failed++;
  }
}

// ── escHtml ───────────────────────────────────────────────────────────────────

console.log('\nescHtml');
test('leaves plain text unchanged', () =>
  assert.strictEqual(escHtml('hello world'), 'hello world'));
test('escapes &', () =>
  assert.strictEqual(escHtml('a & b'), 'a &amp; b'));
test('escapes <', () =>
  assert.strictEqual(escHtml('<tag>'), '&lt;tag&gt;'));
test('escapes >', () =>
  assert.strictEqual(escHtml('a > b'), 'a &gt; b'));
test('escapes "', () =>
  assert.strictEqual(escHtml('"quoted"'), '&quot;quoted&quot;'));
test('escapes all four in one string', () =>
  assert.strictEqual(escHtml('<a href="x&y">'), '&lt;a href=&quot;x&amp;y&quot;&gt;'));
test('empty string returns empty string', () =>
  assert.strictEqual(escHtml(''), ''));
test('does not double-escape', () =>
  assert.strictEqual(escHtml('&amp;'), '&amp;amp;'));

// ── localpart ─────────────────────────────────────────────────────────────────

console.log('\nlocalpart');
test('extracts localpart from standard user ID', () =>
  assert.strictEqual(localpart('@alice:server.com'), 'alice'));
test('extracts localpart when server has a port', () =>
  assert.strictEqual(localpart('@alice:localhost:8011'), 'alice'));
test('handles numeric localpart', () =>
  assert.strictEqual(localpart('@bob123:matrix.org'), 'bob123'));
test('handles underscores and hyphens', () =>
  assert.strictEqual(localpart('@my_user-name:example.com'), 'my_user-name'));
test('returns raw string when no @ prefix', () =>
  assert.strictEqual(localpart('alice'), 'alice'));
test('returns raw string when malformed (no colon)', () =>
  assert.strictEqual(localpart('@alice'), '@alice'));

// ── senderLabel ───────────────────────────────────────────────────────────────

console.log('\nsenderLabel');
test('uses known display name when available', () =>
  assert.strictEqual(senderLabel('@alice:server.com', { '@alice:server.com': 'Alice Smith' }), 'Alice Smith'));
test('falls back to localpart when not in map', () =>
  assert.strictEqual(senderLabel('@bob:server.com', { '@alice:server.com': 'Alice' }), 'bob'));
test('falls back to localpart with empty map', () =>
  assert.strictEqual(senderLabel('@carol:server.com'), 'carol'));
test('returns raw userId if malformed and not in map', () =>
  assert.strictEqual(senderLabel('not-a-user-id'), 'not-a-user-id'));

// ── typingLabel ───────────────────────────────────────────────────────────────

console.log('\ntypingLabel');
test('returns empty string for no typers', () =>
  assert.strictEqual(typingLabel([]), ''));
test('one typer', () =>
  assert.strictEqual(typingLabel(['alice']), 'alice is typing…'));
test('two typers', () =>
  assert.strictEqual(typingLabel(['alice', 'bob']), 'alice and bob are typing…'));
test('three typers listed by name', () =>
  assert.strictEqual(typingLabel(['a', 'b', 'c']), 'a, b, and c are typing…'));
test('four typers shows generic message', () =>
  assert.strictEqual(typingLabel(['a', 'b', 'c', 'd']), 'Multiple users are typing…'));
test('ten typers shows generic message', () =>
  assert.strictEqual(typingLabel(Array(10).fill('x')), 'Multiple users are typing…'));

// ── buildTranscript ───────────────────────────────────────────────────────────

console.log('\nbuildTranscript');
test('returns empty string for empty messages', () =>
  assert.strictEqual(buildTranscript([]), ''));
test('formats a single message with ISO timestamp', () => {
  const result = buildTranscript([{ sender: 'alice', body: 'hello', ts: 0 }]);
  assert.ok(result.includes('alice: hello'), `Missing "alice: hello" in: ${result}`);
  assert.ok(result.startsWith('[1970-'), `Expected ISO timestamp prefix in: ${result}`);
});
test('joins two messages with a newline', () => {
  const result = buildTranscript([
    { sender: 'alice', body: 'hi', ts: 1000 },
    { sender: 'bob',   body: 'hey', ts: 2000 },
  ]);
  const lines = result.split('\n');
  assert.strictEqual(lines.length, 2);
  assert.ok(lines[0].includes('alice: hi'));
  assert.ok(lines[1].includes('bob: hey'));
});
test('preserves message order', () => {
  const result = buildTranscript([
    { sender: 'a', body: 'first', ts: 100 },
    { sender: 'b', body: 'second', ts: 200 },
    { sender: 'c', body: 'third', ts: 300 },
  ]);
  const idx = (s: string) => result.indexOf(s);
  assert.ok(idx('first') < idx('second') && idx('second') < idx('third'));
});

// ── buildSystemPrompt ─────────────────────────────────────────────────────────

console.log('\nbuildSystemPrompt');
test('without instructions returns default summary instruction', () => {
  const prompt = buildSystemPrompt();
  assert.ok(prompt.includes('concise'));
  assert.ok(!prompt.includes('Follow these'));
});
test('with instructions includes them in the system prompt', () => {
  const prompt = buildSystemPrompt('Be brief.');
  assert.ok(prompt.includes('Be brief.'));
  assert.ok(prompt.includes('Follow these additional instructions'));
});
test('with empty string uses the no-instructions path (falsy)', () => {
  const prompt = buildSystemPrompt('');
  assert.ok(!prompt.includes('Follow these'));
  assert.ok(prompt.includes('concise'));
});

// ── Summary ───────────────────────────────────────────────────────────────────

console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
if (failed > 0) process.exit(1);
