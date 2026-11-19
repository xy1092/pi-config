import { createServer } from 'node:http';
import { LocalEmbeddingProvider } from '../../vendor/node_modules/@cortexkit/pi-magic-context/dist/index-j24916mq.js';

process.env.MAGIC_CONTEXT_STORAGE_DIR = '/home/xy/.pi/agent/magic-context-storage';
const model = 'Xenova/paraphrase-multilingual-MiniLM-L12-v2';
// 'auto' resolves to onnxruntime-node (native) on this host: ~590MB peak and ~4x faster than the
// WASM backend (~1.2GB peak), and it still falls back to WASM if the native binding is missing.
const provider = new LocalEmbeddingProvider(model, 128, 'q8', 'auto');
if (!await provider.initialize()) throw new Error(JSON.stringify(provider.getLastFailureReason()));

// Keep ONNX in Node: the compiled Pi host has an incompatible embedding worker IPC lane.
let queue = Promise.resolve();
const server = createServer(async (request, response) => {
  if (request.method === 'GET' && request.url === '/health') {
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ status: 'ok', model }));
    return;
  }
  if (request.method !== 'POST' || request.url !== '/v1/embeddings') {
    response.writeHead(404); response.end(); return;
  }
  try {
    let body = '';
    for await (const part of request) body += part;
    const { input } = JSON.parse(body);
    const texts = typeof input === 'string' ? [input] : input;
    if (!Array.isArray(texts) || !texts.every(text => typeof text === 'string')) {
      response.writeHead(400); response.end('input must be a string or string array'); return;
    }
    const run = queue.then(async () => {
      const data = [];
      for (const [index, text] of texts.entries()) {
        const vector = await provider.embed(text);
        if (!vector) throw new Error(JSON.stringify(provider.getLastFailureReason()));
        data.push({ object: 'embedding', index, embedding: Array.from(vector) });
      }
      return data;
    });
    queue = run.catch(() => {});
    const data = await run;
    response.writeHead(200, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ object: 'list', model, data, usage: { prompt_tokens: 0, total_tokens: 0 } }));
  } catch (error) {
    console.error(error);
    response.writeHead(500, { 'Content-Type': 'application/json' });
    response.end(JSON.stringify({ error: { message: String(error) } }));
  }
});
server.listen(19384, '127.0.0.1', () => console.log(`Magic Context embeddings ready on 127.0.0.1:19384 (${model})`));
process.on('SIGTERM', async () => { server.close(); await provider.dispose(); process.exit(0); });
