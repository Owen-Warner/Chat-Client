/**
 * Integration tests for the Ollama llama3.2 summary feature.
 *
 * Prerequisites:
 *   - ollama serve running on localhost:11434 (or OLLAMA_URL env var)
 *   - llama3.2 model pulled: ollama pull llama3.2
 *   - web-client dev server running on localhost:3000 (or SERVER_URL env var)
 *
 * Run: npm run test:ollama
 */

import assert from 'assert';

const OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://localhost:11434';
const SERVER_URL = process.env.SERVER_URL ?? 'http://localhost:3000';

let passed = 0;
let failed = 0;

async function test(name: string, fn: () => Promise<void>): Promise<void> {
  try {
    await fn();
    console.log(`  ✓ ${name}`);
    passed++;
  } catch (err) {
    console.error(`  ✗ ${name}`);
    console.error(`    ${(err as Error).message}`);
    failed++;
  }
}

async function run(): Promise<void> {
  console.log('\nOllama integration tests\n');

  // ------------------------------------------------------------------
  // Test 1: Ollama is reachable
  // ------------------------------------------------------------------
  let tagsRes: Response;
  await test('Ollama is reachable at ' + OLLAMA_URL, async () => {
    tagsRes = await fetch(`${OLLAMA_URL}/api/tags`);
    assert.ok(tagsRes.ok, `Expected 200, got ${tagsRes.status}`);
  });

  // ------------------------------------------------------------------
  // Test 2: llama3.2 model is available
  // ------------------------------------------------------------------
  await test('llama3.2 model is pulled', async () => {
    const json = await tagsRes!.clone().json() as { models: { name: string }[] };
    const names = json.models.map(m => m.name);
    assert.ok(
      names.some(n => n.startsWith('llama3.2')),
      `llama3.2 not found in pulled models: [${names.join(', ')}]`,
    );
  });

  // ------------------------------------------------------------------
  // Test 3: /api/summary returns a non-empty summary
  // ------------------------------------------------------------------
  await test('POST /api/summary returns a non-empty string', async () => {
    const res = await fetch(`${SERVER_URL}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { sender: 'alice', body: 'Hello everyone', ts: 1000 },
          { sender: 'bob',   body: 'Hi Alice!',      ts: 2000 },
          { sender: 'alice', body: 'What should we work on today?', ts: 3000 },
          { sender: 'bob',   body: 'Let us fix the login bug first.', ts: 4000 },
        ],
      }),
    });
    assert.ok(res.ok, `Expected 200, got ${res.status}`);
    const json = await res.json() as { summary?: string; error?: string };
    assert.ok(
      typeof json.summary === 'string' && json.summary.length > 0,
      `summary must be a non-empty string, got: ${JSON.stringify(json)}`,
    );
  });

  // ------------------------------------------------------------------
  // Test 4: custom instructions field is accepted (smoke test)
  // ------------------------------------------------------------------
  await test('POST /api/summary with custom instructions returns a non-empty string', async () => {
    const res = await fetch(`${SERVER_URL}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        messages: [
          { sender: 'alice', body: 'We need to ship the feature by Friday.', ts: 1000 },
          { sender: 'bob',   body: 'I will have it ready by Thursday.', ts: 2000 },
        ],
        instructions: 'List only the action items as bullet points.',
      }),
    });
    assert.ok(res.ok, `Expected 200, got ${res.status}`);
    const json = await res.json() as { summary?: string; error?: string };
    assert.ok(
      typeof json.summary === 'string' && json.summary.length > 0,
      `summary with instructions must be non-empty, got: ${JSON.stringify(json)}`,
    );
  });

  // ------------------------------------------------------------------
  // Test 5: empty messages array does not crash the server
  // ------------------------------------------------------------------
  await test('POST /api/summary with empty messages does not return 500', async () => {
    const res = await fetch(`${SERVER_URL}/api/summary`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ messages: [] }),
    });
    assert.notStrictEqual(res.status, 500, 'Server must not crash on empty messages');
    const json = await res.json() as { summary?: string };
    assert.ok(typeof json.summary === 'string', 'Response should contain a summary field');
  });

  // ------------------------------------------------------------------
  // Summary
  // ------------------------------------------------------------------
  console.log(`\n${passed + failed} tests: ${passed} passed, ${failed} failed\n`);
  if (failed > 0) process.exit(1);
}

run().catch(err => { console.error(err); process.exit(1); });
