import express from 'express';
import { createProxyMiddleware } from 'http-proxy-middleware';
import { spawn } from 'child_process';
import path from 'path';
import fs from 'fs';
import os from 'os';
import open from 'open';

// Lazily-loaded Whisper pipeline — downloaded from HuggingFace on first use (~150 MB).
// new Function trick prevents TypeScript from compiling import() to require() in CJS mode.
// In Node.js pass a Float32Array directly — @xenova/transformers v2 has no AudioContext fallback for paths.
type ASRPipeline = (input: Float32Array) => Promise<{ text: string }>;
let _transcribePipeline: ASRPipeline | null = null;
async function getTranscribePipeline(): Promise<ASRPipeline> {
  if (_transcribePipeline) return _transcribePipeline;
  console.log('[whisper] Loading model on first use — may download ~150 MB on first run…');
  const mod = await (new Function('m', 'return import(m)'))('@xenova/transformers') as {
    pipeline: (task: string, model: string) => Promise<ASRPipeline>;
    env: { cacheDir: string };
  };
  mod.env.cacheDir = path.join(os.homedir(), '.cache', 'xenova');
  _transcribePipeline = await mod.pipeline('automatic-speech-recognition', 'Xenova/whisper-base');
  console.log('[whisper] Model ready');
  return _transcribePipeline;
}

/** Parse 16-bit PCM WAV bytes into a Float32Array of normalized [-1, 1] samples. */
function wavBufToFloat32(buf: Buffer): Float32Array {
  if (buf.length < 44) throw new Error('WAV buffer too small');
  if (buf.toString('ascii', 0, 4) !== 'RIFF') throw new Error('Not a RIFF file');
  if (buf.toString('ascii', 8, 12) !== 'WAVE') throw new Error('Not a WAVE file');
  // Walk chunks to find the actual "data" chunk — header size can vary (e.g. 44 or 46 bytes).
  let offset = 12;
  let dataOffset = -1;
  while (offset + 8 <= buf.length) {
    const chunkId = buf.toString('ascii', offset, offset + 4);
    const chunkSize = buf.readUInt32LE(offset + 4);
    offset += 8;
    if (chunkId === 'data') { dataOffset = offset; break; }
    offset += chunkSize;
  }
  if (dataOffset < 0) throw new Error('No data chunk found in WAV');
  const numSamples = (buf.length - dataOffset) / 2;
  const samples = new Float32Array(numSamples);
  for (let i = 0; i < numSamples; i++) {
    samples[i] = buf.readInt16LE(dataOffset + i * 2) / WAV_PCM_NORMALIZATION;
  }
  return samples;
}

interface ServerConfig { matrixServerUrl: string; port: number; }

function loadConfig(): ServerConfig {
  let cfg: Partial<ServerConfig> = {};
  const cfgPath = path.join(__dirname, 'config.json');
  if (fs.existsSync(cfgPath)) {
    cfg = JSON.parse(fs.readFileSync(cfgPath, 'utf8')) as Partial<ServerConfig>;
  }
  const matrixServerUrl = process.env.MATRIX_SERVER_URL ?? cfg.matrixServerUrl ?? 'http://localhost:8008';
  const port = parseInt(process.env.PORT ?? String(cfg.port ?? 3000), 10);
  try { new URL(matrixServerUrl); } catch {
    console.error(`config: matrixServerUrl "${matrixServerUrl}" is not a valid URL`); process.exit(1);
  }
  if (port < 1 || port > 65535) {
    console.error(`config: port ${port} must be between 1 and 65535`); process.exit(1);
  }
  return { matrixServerUrl, port };
}

const { matrixServerUrl: MATRIX_SERVER, port: PORT } = loadConfig();
const OLLAMA_URL = (() => {
  const raw = process.env.OLLAMA_URL ?? 'http://localhost:11434';
  try { new URL(raw); } catch {
    console.error(`config: OLLAMA_URL "${raw}" is not a valid URL`); process.exit(1);
  }
  return raw;
})();

const OLLAMA_MODEL = 'llama3.2:3b';
const OLLAMA_TIMEOUT_MS = 30000;
const OLLAMA_RESTART_DELAY_MS = 2000;
const OLLAMA_POLL_INTERVAL_MS = 500;
const OLLAMA_WAIT_TIMEOUT_MS = 15000;
// 2^15 — divisor to normalize signed 16-bit PCM integers to [-1, 1] floats.
const WAV_PCM_NORMALIZATION = 32768;

function ollamaFetch(body: object): Promise<Response> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), OLLAMA_TIMEOUT_MS);
  return fetch(`${OLLAMA_URL}/api/chat`, {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).finally(() => clearTimeout(timer));
}

function spawnOllama(): void {
  const proc = spawn('ollama', ['serve'], { stdio: ['ignore', 'pipe', 'pipe'] });
  proc.stdout?.on('data', (d: Buffer) => process.stdout.write(`[ollama] ${d}`));
  proc.stderr?.on('data', (d: Buffer) => process.stderr.write(`[ollama] ${d}`));
  proc.on('error', (err: NodeJS.ErrnoException) => {
    if (err.code === 'ENOENT') console.warn('[ollama] not found in PATH — install Ollama or start it manually');
    else console.warn(`[ollama] failed to start: ${err.message}`);
  });
  proc.on('exit', (code, signal) => {
    if (signal === null && code !== 0 && code !== null) {
      // Could be a crash or just "address already in use" (Ollama was already running).
      // Only restart if Ollama is not actually reachable.
      fetch(`${OLLAMA_URL}/api/tags`).then(r => {
        if (r.ok) {
          console.log('[ollama] already running — skipping restart');
        } else {
          console.warn(`[ollama] exited with code ${code} — restarting in ${OLLAMA_RESTART_DELAY_MS}ms`);
          setTimeout(spawnOllama, OLLAMA_RESTART_DELAY_MS);
        }
      }).catch(() => {
        console.warn(`[ollama] exited with code ${code} — restarting in ${OLLAMA_RESTART_DELAY_MS}ms`);
        setTimeout(spawnOllama, OLLAMA_RESTART_DELAY_MS);
      });
    }
  });
}

async function waitForOllama(timeoutMs = OLLAMA_WAIT_TIMEOUT_MS): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${OLLAMA_URL}/api/tags`);
      if (res.ok) { console.log('[ollama] ready'); return; }
    } catch { /* not up yet */ }
    await new Promise(r => setTimeout(r, OLLAMA_POLL_INTERVAL_MS));
  }
  console.warn('[ollama] did not become ready within timeout — AI features may fail until it starts');
}

spawnOllama();

const app = express();

// Proxy all Matrix client API traffic to the remote homeserver.
app.use(
  '/_matrix',
  createProxyMiddleware({
    target: MATRIX_SERVER,
    changeOrigin: true,
  }),
);

// AI summary endpoint — accepts { messages: {sender,body,ts}[], instructions?: string }, returns { summary }.
app.post('/api/summary', express.json(), async (req, res) => {
  const messages: { sender: string; body: string; ts: number }[] = req.body?.messages ?? [];
  const instructions: string | undefined = req.body?.instructions;

  if (messages.length === 0) {
    res.json({ summary: 'No messages in this thread yet.' });
    return;
  }

  const transcript = messages
    .map((m) => `[${new Date(m.ts).toISOString()}] ${m.sender}: ${m.body}`)
    .join('\n');

  const systemPrompt = instructions
    ? `Summarise chat threads concisely. Follow these additional instructions: ${instructions}`
    : 'Summarise chat threads in a few concise sentences.';

  try {
    const ollamaRes = await ollamaFetch({
      model: OLLAMA_MODEL,
      stream: false,
      messages: [
        { role: 'system', content: systemPrompt },
        { role: 'user', content: `Summarise the following chat thread:\n\n${transcript}` },
      ],
    });
    if (!ollamaRes.ok) {
      throw new Error(`Ollama returned ${ollamaRes.status}: ${await ollamaRes.text()}`);
    }
    const ollamaJson = await ollamaRes.json() as { message?: { content?: string } };
    const summary = ollamaJson.message?.content ?? 'Summary generation produced no text.';
    res.json({ summary });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// System prompts for each text-transform feature.
const AUTOCORRECT_PROMPT = 'Correct the grammar and phrasing of chat messages. Return only the corrected text, no explanation, no quotes.';
const DECORATE_PROMPT = 'Add decorations to chat messages by inserting relevant emoji, icons, or symbols based on content and tone. Keep every word of the original message intact — only add emoji/icons before, after, or naturally within the text. Return only the decorated message, no explanation.';
const EMOJIFY_PROMPT = 'Translate messages into emojis only. Use only emoji characters — no words, no punctuation, no explanation.';

// Shared handler for single-text-in / single-text-out AI endpoints.
// All three text-transform features (autocorrect, decorate, emojify) use the same
// request/response shape and differ only in their system prompt.
async function textTransformEndpoint(
  req: express.Request,
  res: express.Response,
  systemPrompt: string,
): Promise<void> {
  const text: string = req.body?.text ?? '';
  if (!text.trim()) { res.json({ result: text }); return; }
  try {
    const r = await ollamaFetch({
      model: OLLAMA_MODEL, stream: false,
      messages: [{ role: 'system', content: systemPrompt }, { role: 'user', content: text }],
    });
    if (!r.ok) throw new Error(`Ollama ${r.status}: ${await r.text()}`);
    const json = await r.json() as { message?: { content?: string } };
    res.json({ result: json.message?.content?.trim() ?? text });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
}

// AI autocorrect endpoint — accepts { text: string }, returns { result }.
app.post('/api/autocorrect', express.json(), (req, res) => textTransformEndpoint(req, res, AUTOCORRECT_PROMPT));

// Message decoration endpoint — accepts { text: string }, returns { result }.
app.post('/api/decorate', express.json(), (req, res) => textTransformEndpoint(req, res, DECORATE_PROMPT));

// Emoji translation endpoint — accepts { text: string }, returns { result }.
app.post('/api/emojify', express.json(), (req, res) => textTransformEndpoint(req, res, EMOJIFY_PROMPT));

// Model readiness probe — returns { ready: true } once the Whisper pipeline is loaded.
app.get('/api/transcribe/ready', (_req, res) => {
  res.json({ ready: _transcribePipeline !== null });
});

// Speech-to-text endpoint — accepts { audio: base64 WAV, mimeType }, returns { text }.
app.post('/api/transcribe', express.json({ limit: '25mb' }), async (req, res) => {
  const audio: string | undefined = req.body?.audio;
  if (!audio) { res.status(400).json({ error: 'No audio data provided' }); return; }
  try {
    const wavBuf = Buffer.from(audio, 'base64');
    const samples = wavBufToFloat32(wavBuf);
    console.log(`[transcribe] decoded ${samples.length} samples from ${wavBuf.length}-byte WAV`);
    const pipe = await getTranscribePipeline();
    const result = await pipe(samples);
    res.json({ text: result.text?.trim() ?? '' });
  } catch (err) {
    res.status(502).json({ error: (err as Error).message });
  }
});

// Serve the single-page app.
// setHeaders fires after send's Content-Type logic, guaranteeing the override for .wasm files.
app.use(express.static(path.join(__dirname, 'public'), {
  setHeaders(res, filePath) {
    if (filePath.endsWith('.wasm')) {
      res.setHeader('Content-Type', 'application/wasm');
      res.setHeader('Cache-Control', 'no-cache');
    }
  },
}));

// Fallback — always serve index.html for any unmatched route.
app.get('*', (_req, res) => {
  res.sendFile(path.join(__dirname, 'public', 'index.html'));
});

waitForOllama().then(() => {
  app.listen(PORT, () => {
    const url = `http://localhost:${PORT}`;
    console.log(`Matrix Web Client running at ${url}`);
    console.log(`Proxying Matrix API → ${MATRIX_SERVER}`);
    console.log(`Using Ollama at ${OLLAMA_URL} (model: ${OLLAMA_MODEL})`);
    open(url);
  });
});
