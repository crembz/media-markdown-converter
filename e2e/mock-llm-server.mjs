// Mock OpenAI-compatible LLM server for the Electron e2e smoke test (lane Q).
//
// Plain node:http, no dependencies. Implements exactly the endpoints the app
// hits with provider `openai-compatible` and a baseUrl ending in /v1:
//   GET  /v1/models            → model listing (Settings dropdown; the smoke
//                                spec doesn't open Settings, but the route
//                                mirrors a real server)
//   POST /v1/chat/completions  → the vision/OCR call. Honors the request
//                                shape src/services/providers/shared/chat.ts
//                                sends: stream: true +
//                                stream_options.include_usage → proper SSE
//                                (delta chunks, empty-choices usage chunk,
//                                `data: [DONE]`); a stream:false body gets a
//                                plain JSON completion instead.
//   POST */audio/transcriptions → flat {text} JSON (audio path, untested here
//                                but cheap to answer correctly).
//
// CORS: the renderer runs on a file:// origin, so the SDK's
// Authorization/Content-Type POST triggers a preflight — every response
// carries permissive CORS headers and OPTIONS answers 204.
//
// Chunk pacing (lane D0): the env var MMC_MOCK_CHUNK_DELAY_MS inserts a delay
// between streamed SSE deltas (and before the audio response) so the UI
// screenshot harness can catch mid-stream states. Default 0 = as fast as
// possible, i.e. exactly the historical behaviour the smoke spec relies on.
// startMockLlmServer() additionally accepts { documents, audioText } to serve
// richer round-robin markdown; defaults keep the smoke spec byte-identical.
//
// Run standalone for manual debugging: `node e2e/mock-llm-server.mjs [port]`
// (port 0 → ephemeral, prints the bound URL). One line per request on stdout.

import http from 'node:http';

export const MOCK_MODEL = 'mock-ocr';
export const MOCK_TEXT = '# Mock transcription';

// Sent as two SSE delta chunks so the test exercises the streaming loop
// (concatenation must still equal MOCK_TEXT exactly).
const MOCK_CHUNKS = ['# Mock', ' transcription'];

// Read per request so standalone runs and in-process callers both honour it.
function chunkDelayMs() {
  const raw = Number(process.env.MMC_MOCK_CHUNK_DELAY_MS ?? '0');
  return Number.isFinite(raw) && raw > 0 ? raw : 0;
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// Word-group chunking for caller-supplied documents (3 words per delta —
// small enough that the live panel visibly grows between screenshots).
// The built-in MOCK_TEXT keeps its exact two-chunk split.
function piecesFor(text) {
  if (text === MOCK_TEXT) return MOCK_CHUNKS;
  const words = text.match(/\S+\s*/g) ?? [];
  const groups = [];
  for (let i = 0; i < words.length; i += 3) groups.push(words.slice(i, i + 3).join(''));
  return groups.length > 0 ? groups : [text];
}

function log(...parts) {
  console.log(`[mock-llm ${new Date().toISOString()}]`, ...parts);
}

function chunkPayload(model, delta, finishReason) {
  return {
    id: `chatcmpl-mock-${Math.random().toString(36).slice(2, 8)}`,
    object: 'chat.completion.chunk',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{ index: 0, delta, logprobs: null, finish_reason: finishReason ?? null }],
  };
}

export const MOCK_USAGE = { prompt_tokens: 123, completion_tokens: 12, total_tokens: 135 };

function corsHeaders() {
  return {
    'Access-Control-Allow-Origin': '*',
    'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
    'Access-Control-Allow-Headers': '*',
    'Access-Control-Max-Age': '86400',
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'Content-Type': 'application/json',
    'Content-Length': Buffer.byteLength(payload),
    ...corsHeaders(),
  });
  res.end(payload);
}

function readBody(req) {
  return new Promise((resolve, reject) => {
    let data = '';
    req.on('data', (c) => { data += c; });
    req.on('end', () => resolve(data));
    req.on('error', reject);
  });
}

async function handleChatCompletions(req, res, doc) {
  let body;
  try {
    body = JSON.parse(await readBody(req) || '{}');
  } catch {
    sendJson(res, 400, { error: { message: 'invalid JSON body' } });
    return;
  }
  const model = body.model || MOCK_MODEL;
  const includeUsage = body.stream_options?.include_usage === true;
  const delay = chunkDelayMs();

  if (body.stream) {
    res.writeHead(200, {
      'Content-Type': 'text/event-stream',
      'Cache-Control': 'no-cache',
      Connection: 'keep-alive',
      ...corsHeaders(),
    });
    // Role delta, then the content split across the document's chunks, then
    // the stop delta — matching what the OpenAI SDK's SSE parser expects.
    res.write(`data: ${JSON.stringify(chunkPayload(model, { role: 'assistant', content: '' }, null))}\n\n`);
    for (const piece of piecesFor(doc)) {
      res.write(`data: ${JSON.stringify(chunkPayload(model, { content: piece }, null))}\n\n`);
      // Tiny gap so deltas actually arrive as separate reads; MMC_MOCK_CHUNK_DELAY_MS
      // stretches it so the screenshot harness can catch mid-stream states.
      await sleep(delay > 0 ? delay : 20);
    }
    res.write(`data: ${JSON.stringify(chunkPayload(model, {}, 'stop'))}\n\n`);
    // The final empty-choices usage chunk rides only when requested
    // (chat.ts always requests it, mirroring the real API).
    if (includeUsage) {
      res.write(`data: ${JSON.stringify({
        id: `chatcmpl-mock-${Math.random().toString(36).slice(2, 8)}`,
        object: 'chat.completion.chunk',
        created: Math.floor(Date.now() / 1000),
        model,
        choices: [],
        usage: MOCK_USAGE,
      })}\n\n`);
    }
    res.write('data: [DONE]\n\n');
    res.end();
    log(`POST ${req.url} -> 200 SSE model=${model} usage=${includeUsage ? 'included' : 'none'}`);
    return;
  }

  sendJson(res, 200, {
    id: `chatcmpl-mock-${Math.random().toString(36).slice(2, 8)}`,
    object: 'chat.completion',
    created: Math.floor(Date.now() / 1000),
    model,
    choices: [{
      index: 0,
      message: { role: 'assistant', content: MOCK_TEXT },
      finish_reason: 'stop',
    }],
    usage: MOCK_USAGE,
  });
  log(`POST ${req.url} -> 200 JSON model=${model}`);
}

const DEFAULT_OPTIONS = { documents: [MOCK_TEXT], audioText: MOCK_TEXT };

function createMockServer(counters, options = DEFAULT_OPTIONS) {
  const { documents, audioText } = { ...DEFAULT_OPTIONS, ...options };
  return http.createServer((req, res) => {
    const url = new URL(req.url ?? '/', 'http://localhost');
    const path = url.pathname;

    if (req.method === 'OPTIONS') {
      res.writeHead(204, corsHeaders());
      res.end();
      log(`OPTIONS ${path} -> 204`);
      return;
    }

    if (req.method === 'GET' && path.endsWith('/models')) {
      sendJson(res, 200, {
        object: 'list',
        data: [{ id: MOCK_MODEL, object: 'model', created: 0, owned_by: 'mock' }],
      });
      log(`GET ${path} -> 200 [${MOCK_MODEL}]`);
      return;
    }

    if (req.method === 'POST' && path.endsWith('/chat/completions')) {
      const doc = documents[counters.chat % documents.length];
      counters.chat += 1;
      void handleChatCompletions(req, res, doc).catch((err) => {
        log(`POST ${path} -> 500 ${err.message}`);
        if (!res.headersSent) sendJson(res, 500, { error: { message: String(err?.message ?? err) } });
        else res.end();
      });
      return;
    }

    if (req.method === 'POST' && path.endsWith('/audio/transcriptions')) {
      // Consume the multipart body so the socket closes cleanly; the chunk
      // delay doubles as the audio-response delay (0 = immediate, as before).
      const delay = chunkDelayMs();
      void (async () => {
        try { await readBody(req); } catch { /* body already gone */ }
        if (delay > 0) await sleep(delay);
        sendJson(res, 200, { text: audioText });
      })();
      log(`POST ${path} -> 200 text`);
      return;
    }

    sendJson(res, 404, { error: { message: `mock-llm: no route for ${req.method} ${path}` } });
    log(`${req.method} ${path} -> 404`);
  });
}

/**
 * Starts the mock on an ephemeral port. Returns { url, port, close(), chatRequests() }.
 * Options: { documents: string[] } served round-robin by /chat/completions
 * (default: the single MOCK_TEXT) and { audioText } for transcriptions.
 */
export function startMockLlmServer(options) {
  const counters = { chat: 0 };
  const server = createMockServer(counters, options);
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const { port } = server.address();
      log(`listening on http://127.0.0.1:${port}`);
      resolve({
        url: `http://127.0.0.1:${port}`,
        port,
        chatRequests: () => counters.chat,
        close: () => new Promise((done) => { server.close(done); server.closeAllConnections?.(); }),
      });
    });
  });
}

// Direct execution mode: node e2e/mock-llm-server.mjs [port]
if (process.argv[1] && import.meta.url === `file://${process.argv[1]}`) {
  const requested = Number(process.argv[2] ?? 0);
  const server = createMockServer({ chat: 0 });
  server.listen(Number.isFinite(requested) ? requested : 0, '127.0.0.1', () => {
    log(`listening on http://127.0.0.1:${server.address().port} (standalone, Ctrl-C to stop)`);
  });
}
