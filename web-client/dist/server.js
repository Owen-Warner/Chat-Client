"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const express_1 = __importDefault(require("express"));
const http_proxy_middleware_1 = require("http-proxy-middleware");
const child_process_1 = require("child_process");
const path_1 = __importDefault(require("path"));
const fs_1 = __importDefault(require("fs"));
const os_1 = __importDefault(require("os"));
const open_1 = __importDefault(require("open"));
let _transcribePipeline = null;
async function getTranscribePipeline() {
    if (_transcribePipeline)
        return _transcribePipeline;
    console.log('[whisper] Loading model on first use — may download ~150 MB on first run…');
    const mod = await (new Function('m', 'return import(m)'))('@xenova/transformers');
    mod.env.cacheDir = path_1.default.join(os_1.default.homedir(), '.cache', 'xenova');
    _transcribePipeline = await mod.pipeline('automatic-speech-recognition', 'Xenova/whisper-base');
    console.log('[whisper] Model ready');
    return _transcribePipeline;
}
/** Parse 16-bit PCM WAV bytes into a Float32Array of normalized [-1, 1] samples. */
function wavBufToFloat32(buf) {
    // Standard PCM WAV: 44-byte header, then 16-bit little-endian int samples.
    const dataOffset = 44;
    const numSamples = (buf.length - dataOffset) / 2;
    const samples = new Float32Array(numSamples);
    for (let i = 0; i < numSamples; i++) {
        samples[i] = buf.readInt16LE(dataOffset + i * 2) / 32768;
    }
    return samples;
}
function loadConfig() {
    let cfg = {};
    const cfgPath = path_1.default.join(__dirname, 'config.json');
    if (fs_1.default.existsSync(cfgPath)) {
        cfg = JSON.parse(fs_1.default.readFileSync(cfgPath, 'utf8'));
    }
    const matrixServerUrl = process.env.MATRIX_SERVER_URL ?? cfg.matrixServerUrl ?? 'http://localhost:8008';
    const port = parseInt(process.env.PORT ?? String(cfg.port ?? 3000), 10);
    try {
        new URL(matrixServerUrl);
    }
    catch {
        console.error(`config: matrixServerUrl "${matrixServerUrl}" is not a valid URL`);
        process.exit(1);
    }
    if (port < 1 || port > 65535) {
        console.error(`config: port ${port} must be between 1 and 65535`);
        process.exit(1);
    }
    return { matrixServerUrl, port };
}
const { matrixServerUrl: MATRIX_SERVER, port: PORT } = loadConfig();
const OLLAMA_URL = process.env.OLLAMA_URL ?? 'http://localhost:11434';
function spawnOllama() {
    const proc = (0, child_process_1.spawn)('ollama', ['serve'], { stdio: ['ignore', 'pipe', 'pipe'] });
    proc.stdout?.on('data', (d) => process.stdout.write(`[ollama] ${d}`));
    proc.stderr?.on('data', (d) => process.stderr.write(`[ollama] ${d}`));
    proc.on('error', (err) => {
        if (err.code === 'ENOENT')
            console.warn('[ollama] not found in PATH — install Ollama or start it manually');
        else
            console.warn(`[ollama] failed to start: ${err.message}`);
    });
    proc.on('exit', (code, signal) => {
        if (signal === null && code !== 0 && code !== null) {
            // Could be a crash or just "address already in use" (Ollama was already running).
            // Only restart if Ollama is not actually reachable.
            fetch(`${OLLAMA_URL}/api/tags`).then(r => {
                if (r.ok) {
                    console.log('[ollama] already running — skipping restart');
                }
                else {
                    console.warn(`[ollama] exited with code ${code} — restarting in 2s`);
                    setTimeout(spawnOllama, 2000);
                }
            }).catch(() => {
                console.warn(`[ollama] exited with code ${code} — restarting in 2s`);
                setTimeout(spawnOllama, 2000);
            });
        }
    });
}
async function waitForOllama(timeoutMs = 15000) {
    const deadline = Date.now() + timeoutMs;
    while (Date.now() < deadline) {
        try {
            const res = await fetch(`${OLLAMA_URL}/api/tags`);
            if (res.ok) {
                console.log('[ollama] ready');
                return;
            }
        }
        catch { /* not up yet */ }
        await new Promise(r => setTimeout(r, 500));
    }
    console.warn('[ollama] did not become ready within timeout — AI features may fail until it starts');
}
spawnOllama();
const app = (0, express_1.default)();
// Proxy all Matrix client API traffic to the remote homeserver.
app.use('/_matrix', (0, http_proxy_middleware_1.createProxyMiddleware)({
    target: MATRIX_SERVER,
    changeOrigin: true,
}));
// AI summary endpoint — accepts { messages: {sender,body,ts}[], instructions?: string }, returns { summary }.
app.post('/api/summary', express_1.default.json(), async (req, res) => {
    const messages = req.body?.messages ?? [];
    const instructions = req.body?.instructions;
    if (messages.length === 0) {
        res.json({ summary: 'No messages in this thread yet.' });
        return;
    }
    const transcript = messages
        .map((m) => `[${new Date(m.ts).toISOString()}] ${m.sender}: ${m.body}`)
        .join('\n');
    const prompt = instructions
        ? `Instructions: ${instructions}\n\nSummarise the following chat thread:\n\n${transcript}`
        : `Summarise the following chat thread in a few concise sentences:\n\n${transcript}`;
    try {
        const ollamaRes = await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                model: 'llama3.2:3b',
                stream: false,
                messages: [{ role: 'user', content: prompt }],
            }),
        });
        if (!ollamaRes.ok) {
            throw new Error(`Ollama returned ${ollamaRes.status}: ${await ollamaRes.text()}`);
        }
        const ollamaJson = await ollamaRes.json();
        const summary = ollamaJson.message?.content ?? 'Summary generation produced no text.';
        res.json({ summary });
    }
    catch (err) {
        res.status(502).json({ error: err.message });
    }
});
// AI autocorrect endpoint — accepts { text: string }, returns { result }.
app.post('/api/autocorrect', express_1.default.json(), async (req, res) => {
    const text = req.body?.text ?? '';
    if (!text.trim()) {
        res.json({ result: text });
        return;
    }
    const prompt = `Correct the grammar and phrasing of this chat message. `
        + `Return only the corrected text, no explanation, no quotes:\n\n${text}`;
    try {
        const r = await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'llama3.2:3b', stream: false,
                messages: [{ role: 'user', content: prompt }] }),
        });
        if (!r.ok)
            throw new Error(`Ollama ${r.status}: ${await r.text()}`);
        const json = await r.json();
        res.json({ result: json.message?.content?.trim() ?? text });
    }
    catch (err) {
        res.status(502).json({ error: err.message });
    }
});
// Emoji translation endpoint — accepts { text: string }, returns { result }.
app.post('/api/emojify', express_1.default.json(), async (req, res) => {
    const text = req.body?.text ?? '';
    if (!text.trim()) {
        res.json({ result: text });
        return;
    }
    const prompt = `Translate the following message into emojis only. `
        + `Use only emoji characters — no words, no punctuation, no explanation:\n\n${text}`;
    try {
        const r = await fetch(`${OLLAMA_URL}/api/chat`, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ model: 'llama3.2:3b', stream: false,
                messages: [{ role: 'user', content: prompt }] }),
        });
        if (!r.ok)
            throw new Error(`Ollama ${r.status}: ${await r.text()}`);
        const json = await r.json();
        res.json({ result: json.message?.content?.trim() ?? text });
    }
    catch (err) {
        res.status(502).json({ error: err.message });
    }
});
// Model readiness probe — returns { ready: true } once the Whisper pipeline is loaded.
app.get('/api/transcribe/ready', (_req, res) => {
    res.json({ ready: _transcribePipeline !== null });
});
// Speech-to-text endpoint — accepts { audio: base64 WAV, mimeType }, returns { text }.
app.post('/api/transcribe', express_1.default.json({ limit: '25mb' }), async (req, res) => {
    const audio = req.body?.audio;
    if (!audio) {
        res.status(400).json({ error: 'No audio data provided' });
        return;
    }
    try {
        const wavBuf = Buffer.from(audio, 'base64');
        const samples = wavBufToFloat32(wavBuf);
        console.log(`[transcribe] decoded ${samples.length} samples from ${wavBuf.length}-byte WAV`);
        const pipe = await getTranscribePipeline();
        const result = await pipe(samples);
        res.json({ text: result.text?.trim() ?? '' });
    }
    catch (err) {
        res.status(502).json({ error: err.message });
    }
});
// Serve the single-page app.
// setHeaders fires after send's Content-Type logic, guaranteeing the override for .wasm files.
app.use(express_1.default.static(path_1.default.join(__dirname, 'public'), {
    setHeaders(res, filePath) {
        if (filePath.endsWith('.wasm')) {
            res.setHeader('Content-Type', 'application/wasm');
            res.setHeader('Cache-Control', 'no-cache');
        }
    },
}));
// Fallback — always serve index.html for any unmatched route.
app.get('*', (_req, res) => {
    res.sendFile(path_1.default.join(__dirname, 'public', 'index.html'));
});
waitForOllama().then(() => {
    app.listen(PORT, () => {
        const url = `http://localhost:${PORT}`;
        console.log(`Matrix Web Client running at ${url}`);
        console.log(`Proxying Matrix API → ${MATRIX_SERVER}`);
        console.log(`Using Ollama at ${OLLAMA_URL} (model: llama3.2:3b)`);
        (0, open_1.default)(url);
    });
});
