import test from 'node:test';
import assert from 'node:assert/strict';
import http from 'node:http';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';

import {
  createProxyServer,
  isLoopbackHost,
  loadConfig,
  mergeConfig,
  normalizeConfig,
  readConfigFile,
  resolveUpstreamUrl,
  webSearchHint,
  fillMissingReasoning,
  PLACEHOLDER_REASONING,
  DEFAULTS,
} from '../server.mjs';

function listen(server) {
  return new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server.address()));
  });
}

function closeServer(server) {
  return new Promise((resolve) => {
    if (!server.listening) {
      resolve();
      return;
    }
    if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    server.close(() => resolve());
  });
}

async function startMock(handler) {
  const server = http.createServer(handler);
  const address = await listen(server);
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
  };
}

async function startProxy(config = {}, options = {}) {
  const server = createProxyServer({ port: 0, host: '127.0.0.1', ...config }, options);
  const address = await listen(server);
  return {
    server,
    port: address.port,
    url: `http://127.0.0.1:${address.port}`,
    close: () => closeServer(server),
  };
}

function request(url, { method = 'GET', headers = {}, body } = {}) {
  return new Promise((resolve, reject) => {
    const target = new URL(url);
    const req = http.request(
      {
        hostname: target.hostname,
        port: target.port,
        path: `${target.pathname}${target.search}`,
        method,
        headers,
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          const text = Buffer.concat(chunks).toString('utf8');
          resolve({ status: res.statusCode, headers: res.headers, body: text });
        });
      },
    );
    req.on('error', reject);
    if (body !== undefined) req.write(body);
    req.end();
  });
}

function collectBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', (chunk) => chunks.push(chunk));
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

function withTimeout(promise, ms, label) {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`Timed out waiting for ${label}`)), ms);
    promise.then(
      (value) => {
        clearTimeout(timer);
        resolve(value);
      },
      (err) => {
        clearTimeout(timer);
        reject(err);
      },
    );
  });
}

test('config: defaults, env > file > defaults precedence, loopback validation', () => {
  const defaults = normalizeConfig({});
  assert.equal(defaults.port, DEFAULTS.port);
  assert.equal(defaults.host, '127.0.0.1');
  assert.equal(defaults.upstreamBaseUrl, '');
  assert.equal(defaults.upstreamApiKey, '');
  assert.equal(defaults.localToken, '');
  assert.equal(defaults.requestTimeoutMs, DEFAULTS.requestTimeoutMs);
  assert.equal(defaults.upstreamTimeoutMs, DEFAULTS.upstreamTimeoutMs);
  assert.equal(defaults.maxBodyBytes, 64 * 1024 * 1024);

  const merged = mergeConfig({
    fileConfig: {
      port: 9001,
      upstreamBaseUrl: 'https://api.deepseek.com/v1/',
      upstreamApiKey: 'file-key',
      localToken: 'file-token',
      upstreamTimeoutMs: 45000,
    },
    env: {
      LOCAL_API_PORT: '9002',
      UPSTREAM_API_KEY: 'env-key',
      UPSTREAM_BASE_URL: 'https://api.openai.com/v1/',
    },
  });
  assert.equal(merged.port, 9002, 'env overrides file');
  assert.equal(merged.upstreamApiKey, 'env-key', 'env overrides file');
  assert.equal(merged.upstreamBaseUrl, 'https://api.openai.com/v1', 'trailing slash normalized away');
  assert.equal(merged.localToken, 'file-token', 'file value used when env is absent');
  assert.equal(merged.upstreamTimeoutMs, 45000, 'file value used when env is absent');
  assert.equal(merged.requestTimeoutMs, DEFAULTS.requestTimeoutMs, 'default used when unset');

  // Loopback validation
  assert.equal(isLoopbackHost('127.0.0.1'), true);
  assert.equal(isLoopbackHost('127.0.0.42'), true);
  assert.equal(isLoopbackHost('::1'), true);
  assert.equal(isLoopbackHost('localhost'), true);
  assert.equal(isLoopbackHost('0.0.0.0'), false);
  assert.equal(isLoopbackHost('::'), false);
  assert.equal(isLoopbackHost('192.168.1.5'), false);
  assert.equal(isLoopbackHost('api.example.com'), false);
  assert.throws(() => normalizeConfig({ host: '0.0.0.0' }), /non-loopback/);
  assert.throws(() => normalizeConfig({ host: '192.168.1.5' }), /non-loopback/);
  assert.throws(() => normalizeConfig({ host: 'example.com' }), /non-loopback/);
  assert.equal(normalizeConfig({ host: 'localhost' }).host, '127.0.0.1');
  assert.equal(normalizeConfig({ host: '::1' }).host, '::1');

  // Invalid values
  assert.throws(() => normalizeConfig({ port: 'abc' }), /Invalid port/);
  assert.throws(() => normalizeConfig({ port: 70000 }), /Invalid port/);
  assert.throws(() => normalizeConfig({ port: -1 }), /Invalid port/);
  assert.throws(() => normalizeConfig({ upstreamBaseUrl: 'not a url' }), /Invalid upstreamBaseUrl/);
  assert.throws(() => normalizeConfig({ upstreamBaseUrl: 'ftp://example.com' }), /Invalid upstreamBaseUrl/);
  assert.throws(() => normalizeConfig({ requestTimeoutMs: 0 }), /requestTimeoutMs/);
  assert.throws(() => normalizeConfig({ maxBodyBytes: -5 }), /maxBodyBytes/);
});

test('config: file loading, missing file and malformed JSON', () => {
  const missingPath = path.join(os.tmpdir(), `api-proxy-missing-${process.pid}-${Date.now()}.json`);
  assert.deepEqual(readConfigFile(missingPath), {});
  const loadedMissing = loadConfig({ env: {}, configPath: missingPath });
  assert.equal(loadedMissing.port, DEFAULTS.port);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'api-proxy-test-'));
  try {
    const goodPath = path.join(dir, 'config.json');
    fs.writeFileSync(
      goodPath,
      JSON.stringify({ port: 18080, upstreamBaseUrl: 'https://openrouter.ai/api/v1', upstreamApiKey: 'file-key' }),
    );
    const loaded = loadConfig({ env: {}, configPath: goodPath });
    assert.equal(loaded.port, 18080);
    assert.equal(loaded.upstreamBaseUrl, 'https://openrouter.ai/api/v1');
    assert.equal(loaded.upstreamApiKey, 'file-key');

    const loadedWithEnv = loadConfig({ env: { LOCAL_API_PORT: '18081' }, configPath: goodPath });
    assert.equal(loadedWithEnv.port, 18081);
    assert.equal(loadedWithEnv.upstreamApiKey, 'file-key');

    const badPath = path.join(dir, 'bad.json');
    fs.writeFileSync(badPath, '{ not json');
    assert.throws(() => readConfigFile(badPath), /Invalid JSON in config file/);

    const arrayPath = path.join(dir, 'array.json');
    fs.writeFileSync(arrayPath, '[]');
    assert.throws(() => readConfigFile(arrayPath), /must be a JSON object/);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('resolveUpstreamUrl: joins /v1 paths without duplicating /v1', () => {
  // Upstream without /v1
  assert.equal(
    resolveUpstreamUrl('https://api.deepseek.com', '/v1/chat/completions').toString(),
    'https://api.deepseek.com/v1/chat/completions',
  );
  assert.equal(
    resolveUpstreamUrl('https://api.deepseek.com/', '/v1/models').toString(),
    'https://api.deepseek.com/v1/models',
  );
  assert.equal(resolveUpstreamUrl('https://api.deepseek.com', '/v1').toString(), 'https://api.deepseek.com/v1');

  // Upstream already ends in /v1
  assert.equal(
    resolveUpstreamUrl('https://api.openai.com/v1', '/v1/chat/completions').toString(),
    'https://api.openai.com/v1/chat/completions',
  );
  assert.equal(
    resolveUpstreamUrl('https://api.openai.com/v1/', '/v1/models').toString(),
    'https://api.openai.com/v1/models',
  );
  assert.equal(resolveUpstreamUrl('https://api.openai.com/v1', '/v1').toString(), 'https://api.openai.com/v1');

  // Upstream with a prefix path ending in /v1 (OpenRouter-style)
  assert.equal(
    resolveUpstreamUrl('https://openrouter.ai/api/v1', '/v1/models?limit=5').toString(),
    'https://openrouter.ai/api/v1/models?limit=5',
  );
  assert.equal(
    resolveUpstreamUrl('https://openrouter.ai/api/v1/', '/v1/chat/completions').toString(),
    'https://openrouter.ai/api/v1/chat/completions',
  );

  // Local upstream without /v1 and with query string
  assert.equal(
    resolveUpstreamUrl('http://127.0.0.1:1234', '/v1/chat/completions?foo=bar').toString(),
    'http://127.0.0.1:1234/v1/chat/completions?foo=bar',
  );

  assert.throws(() => resolveUpstreamUrl('', '/v1/models'), /not configured/);
  assert.throws(() => resolveUpstreamUrl('https://api.example.com', '/chat'), /Not a \/v1 path/);
});

test('proxy binds loopback only and refuses non-loopback configuration', async (t) => {
  assert.throws(() => createProxyServer({ host: '0.0.0.0', port: 0 }), /non-loopback/);
  assert.throws(() => createProxyServer({ host: '10.0.0.1', port: 0 }), /non-loopback/);

  const proxy = await startProxy();
  t.after(() => proxy.close());
  const address = proxy.server.address();
  assert.equal(address.address, '127.0.0.1');
  assert.notEqual(address.port, 0);
});

test('non-streaming chat completion: forwards path, headers, body; injects upstream key; relays status and response', async (t) => {
  const received = [];
  const mock = await startMock(async (req, res) => {
    const raw = await collectBody(req);
    received.push({ method: req.method, url: req.url, headers: req.headers, raw });
    const parsed = JSON.parse(raw);
    res.writeHead(201, {
      'content-type': 'application/json; charset=utf-8',
      'x-upstream-test': 'relayed',
      'set-cookie': 'a=b',
    });
    res.end(JSON.stringify({ id: 'cmpl-1', echoed: parsed, path: req.url }));
  });
  t.after(() => mock.close());

  const upstreamKey = 'sk-upstream-secret-value';
  const proxy = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: upstreamKey });
  t.after(() => proxy.close());

  const payload = {
    model: 'deepseek-chat',
    stream: false,
    messages: [
      { role: 'system', content: 'You are a helpful assistant.' },
      {
        role: 'user',
        content: [
          { type: 'text', text: 'What is in this image?' },
          { type: 'image_url', image_url: { url: 'data:image/png;base64,iVBORw0KGgo=' } },
        ],
      },
    ],
    tools: [
      {
        type: 'function',
        function: { name: 'get_weather', description: 'Get weather', parameters: { type: 'object', properties: {} } },
      },
    ],
    tool_choice: 'auto',
  };

  const result = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json',
      authorization: 'Bearer client-should-be-replaced',
      'x-custom-header': 'kept',
    },
    body: JSON.stringify(payload),
  });

  assert.equal(result.status, 201);
  assert.match(result.headers['content-type'], /application\/json/);
  assert.equal(result.headers['x-upstream-test'], 'relayed');

  assert.equal(received.length, 1);
  const hit = received[0];
  assert.equal(hit.method, 'POST');
  assert.equal(hit.url, '/v1/chat/completions', 'upstream without /v1 gets /v1 prefix');
  assert.equal(hit.headers.authorization, `Bearer ${upstreamKey}`, 'upstream key injected');
  assert.match(hit.headers['content-type'], /application\/json/);
  assert.equal(hit.headers.accept, 'application/json');
  assert.equal(hit.headers['x-custom-header'], 'kept');
  assert.equal(hit.headers.host, new URL(mock.url).host, 'host header matches upstream');
  assert.deepEqual(JSON.parse(hit.raw), payload, 'arbitrary JSON body (images, tools) forwarded unchanged');

  const responseBody = JSON.parse(result.body);
  assert.deepEqual(responseBody.echoed, payload);
  assert.equal(responseBody.path, '/v1/chat/completions');
});

test('upstream base URL ending in /v1 is not duplicated; GET /v1/models and query strings are forwarded', async (t) => {
  const received = [];
  const mock = await startMock(async (req, res) => {
    const raw = await collectBody(req);
    received.push({ method: req.method, url: req.url, raw });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ object: 'list', data: [{ id: 'model-a' }, { id: 'model-b' }] }));
  });
  t.after(() => mock.close());

  const proxy = await startProxy({ upstreamBaseUrl: `${mock.url}/v1/`, upstreamApiKey: 'sk-v1' });
  t.after(() => proxy.close());

  const models = await request(`${proxy.url}/v1/models?limit=10`, {
    method: 'GET',
    headers: { authorization: 'Bearer client' },
  });
  assert.equal(models.status, 200);
  assert.deepEqual(JSON.parse(models.body).data, [{ id: 'model-a' }, { id: 'model-b' }]);
  assert.equal(received[0].method, 'GET');
  assert.equal(received[0].url, '/v1/models?limit=10');

  const chat = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-a', messages: [{ role: 'user', content: 'hi' }] }),
  });
  assert.equal(chat.status, 200);
  assert.equal(received[1].url, '/v1/chat/completions', 'base /v1 plus /v1/chat/completions has a single /v1');

  // Arbitrary /v1/* endpoints (e.g. embeddings) are forwarded too
  await request(`${proxy.url}/v1/embeddings`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'model-a', input: 'hello' }),
  });
  assert.equal(received[2].url, '/v1/embeddings');
});

test('client Authorization is passed through when no upstream API key is configured', async (t) => {
  let seenAuth = null;
  const mock = await startMock(async (req, res) => {
    await collectBody(req);
    seenAuth = req.headers.authorization ?? null;
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true, auth: seenAuth }));
  });
  t.after(() => mock.close());

  const proxy = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: '' });
  t.after(() => proxy.close());

  const result = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer local-passthrough-token' },
    body: JSON.stringify({ model: 'x', messages: [] }),
  });
  assert.equal(result.status, 200);
  assert.equal(seenAuth, 'Bearer local-passthrough-token');
  assert.equal(JSON.parse(result.body).auth, 'Bearer local-passthrough-token');
});

test('streaming SSE: chunks are relayed immediately, not buffered until upstream finishes', async (t) => {
  const events = [
    'data: {"id":"1","choices":[{"delta":{"role":"assistant","content":"Hello"}}]}\n\n',
    'data: {"id":"1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"name":"get_weather","arguments":"{\\"city\\":"}}]}}]}\n\n',
    'data: {"id":"1","choices":[{"delta":{"tool_calls":[{"index":0,"function":{"arguments":"\\"Beijing\\"}"}}]}}]}\n\n',
    'data: [DONE]\n\n',
  ];
  let upstreamFinishedAt = 0;
  const mock = await startMock((req, res) => {
    req.resume();
    res.writeHead(200, {
      'content-type': 'text/event-stream; charset=utf-8',
      'cache-control': 'no-cache',
    });
    res.write(events[0]);
    let i = 1;
    const timer = setInterval(() => {
      if (i < events.length) {
        res.write(events[i]);
        i += 1;
      } else {
        clearInterval(timer);
        upstreamFinishedAt = Date.now();
        res.end();
      }
    }, 80);
    res.on('close', () => clearInterval(timer));
  });
  t.after(() => mock.close());

  const proxy = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: 'sk-stream' });
  t.after(() => proxy.close());

  const result = await new Promise((resolve, reject) => {
    const chunks = [];
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: proxy.port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { 'content-type': 'application/json', accept: 'text/event-stream' },
      },
      (res) => {
        res.setEncoding('utf8');
        res.on('data', (chunk) => {
          chunks.push({ at: Date.now(), text: chunk });
        });
        res.on('end', () => {
          resolve({ status: res.statusCode, headers: res.headers, chunks });
        });
      },
    );
    req.on('error', reject);
    req.end(
      JSON.stringify({
        model: 'deepseek-chat',
        stream: true,
        stream_options: { include_usage: true },
        messages: [{ role: 'user', content: 'hi' }],
        tools: [{ type: 'function', function: { name: 'get_weather', parameters: { type: 'object' } } }],
      }),
    );
  });

  assert.equal(result.status, 200);
  assert.match(result.headers['content-type'], /text\/event-stream/);
  assert.ok(result.chunks.length >= 2, `expected multiple relayed chunks, got ${result.chunks.length}`);
  assert.ok(result.chunks[0].at < upstreamFinishedAt, 'first chunk arrived before upstream finished');

  const fullText = result.chunks.map((c) => c.text).join('');
  assert.equal(fullText, events.join(''));
  assert.equal((fullText.match(/^data: /gm) || []).length, 4);
  assert.ok(fullText.includes('tool_calls'));
  assert.ok(fullText.endsWith('data: [DONE]\n\n'));
});

test('client disconnect aborts the upstream request', async (t) => {
  let resolveAbort;
  const abortSeen = new Promise((resolve) => {
    resolveAbort = resolve;
  });
  const mock = await startMock((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'text/event-stream; charset=utf-8' });
    res.write('data: first\n\n');
    res.on('close', () => {
      if (!res.writableEnded) resolveAbort(true);
    });
  });
  t.after(() => mock.close());

  const proxy = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: 'sk-abort' });
  t.after(() => proxy.close());

  await new Promise((resolve, reject) => {
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: proxy.port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { 'content-type': 'application/json' },
      },
      (res) => {
        res.once('data', () => {
          res.destroy();
          req.destroy();
          resolve();
        });
      },
    );
    req.on('error', () => {});
    req.end(JSON.stringify({ model: 'x', stream: true, messages: [] }));
    setTimeout(() => reject(new Error('never received first SSE chunk')), 2000).unref();
  });

  const aborted = await withTimeout(abortSeen, 2000, 'upstream abort');
  assert.equal(aborted, true, 'mock upstream saw its response closed before ending');

  // Proxy remains healthy after the aborted request.
  const health = await request(`${proxy.url}/health`);
  assert.equal(health.status, 200);
  assert.equal(JSON.parse(health.body).ok, true);
});

test('/health reports status without leaking keys; unknown paths return 404', async (t) => {
  const mock = await startMock((req, res) => {
    req.resume();
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  t.after(() => mock.close());

  const secret = 'sk-super-secret-health-check';
  const configured = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: secret });
  t.after(() => configured.close());

  const health1 = await request(`${configured.url}/health`);
  assert.equal(health1.status, 200);
  assert.match(health1.headers['content-type'], /application\/json/);
  assert.deepEqual(JSON.parse(health1.body), { ok: true, upstreamConfigured: true });
  assert.ok(!health1.body.includes(secret), 'health response must not contain the upstream key');

  const unconfigured = await startProxy({ upstreamBaseUrl: mock.url, upstreamApiKey: '' });
  t.after(() => unconfigured.close());
  const health2 = await request(`${unconfigured.url}/health`);
  assert.deepEqual(JSON.parse(health2.body), { ok: true, upstreamConfigured: false });

  const none = await startProxy({ upstreamBaseUrl: '', upstreamApiKey: '' });
  t.after(() => none.close());
  const health3 = await request(`${none.url}/health`);
  assert.deepEqual(JSON.parse(health3.body), { ok: true, upstreamConfigured: false });

  const root = await request(`${configured.url}/`);
  assert.equal(root.status, 404);
  assert.equal(JSON.parse(root.body).error.type, 'invalid_request_error');
  assert.ok(JSON.parse(root.body).error.message);

  const v2 = await request(`${configured.url}/v2/models`);
  assert.equal(v2.status, 404);
  assert.equal(JSON.parse(v2.body).error.type, 'invalid_request_error');

  // No upstream configured: /v1 returns an OpenAI-style error
  const noUpstream = await request(`${none.url}/v1/models`);
  assert.equal(noUpstream.status, 503);
  assert.equal(JSON.parse(noUpstream.body).error.type, 'configuration_error');
});

test('error handling: oversized body, invalid JSON, request timeout, upstream timeout, unreachable upstream', async (t) => {
  let mockHits = 0;
  const mock = await startMock(async (req, res) => {
    mockHits += 1;
    const raw = await collectBody(req);
    if (req.url === '/v1/slow') {
      const timer = setTimeout(() => {
        if (!res.writableEnded && !res.destroyed) {
          res.writeHead(200, { 'content-type': 'application/json' });
          res.end('{}');
        }
      }, 600);
      timer.unref();
      return;
    }
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ receivedBytes: Buffer.byteLength(raw) }));
  });
  t.after(() => mock.close());

  const proxy = await startProxy({
    upstreamBaseUrl: mock.url,
    upstreamApiKey: 'sk-errors',
    maxBodyBytes: 1024,
    requestTimeoutMs: 200,
    upstreamTimeoutMs: 150,
  });
  t.after(() => proxy.close());

  // 1) Body over the configured limit, declared via Content-Length
  const big = JSON.stringify({ model: 'x', messages: [{ role: 'user', content: 'a'.repeat(4096) }] });
  const tooLarge = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'content-length': String(Buffer.byteLength(big)) },
    body: big,
  });
  assert.equal(tooLarge.status, 413);
  const tooLargeJson = JSON.parse(tooLarge.body);
  assert.equal(tooLargeJson.error.type, 'invalid_request_error');
  assert.match(tooLargeJson.error.message, /maximum size/);
  assert.equal(mockHits, 0, 'oversized request never reaches upstream');

  // 2) Body over the limit without Content-Length (chunked)
  const tooLargeChunked = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: big,
  });
  assert.equal(tooLargeChunked.status, 413);
  assert.equal(JSON.parse(tooLargeChunked.body).error.type, 'invalid_request_error');
  assert.equal(mockHits, 0);

  // 3) Malformed JSON
  const badJson = await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{"model": "x", "messages": [',
  });
  assert.equal(badJson.status, 400);
  const badJsonBody = JSON.parse(badJson.body);
  assert.equal(badJsonBody.error.type, 'invalid_request_error');
  assert.match(badJsonBody.error.message, /not valid JSON/);
  assert.equal(mockHits, 0, 'invalid JSON never reaches upstream');

  // 4) Non-JSON body is forwarded without JSON validation
  await request(`${proxy.url}/v1/audio/transcriptions`, {
    method: 'POST',
    headers: { 'content-type': 'application/octet-stream' },
    body: 'not json at all',
  });
  assert.equal(mockHits, 1);

  // 5) Request body times out while client keeps the stream open
  const timedOutRequest = await new Promise((resolve, reject) => {
    let done = false;
    const req = http.request(
      {
        hostname: '127.0.0.1',
        port: proxy.port,
        path: '/v1/chat/completions',
        method: 'POST',
        headers: { 'content-type': 'application/json', 'content-length': '50' },
      },
      (res) => {
        const chunks = [];
        res.on('data', (chunk) => chunks.push(chunk));
        res.on('end', () => {
          done = true;
          resolve({ status: res.statusCode, body: Buffer.concat(chunks).toString('utf8') });
        });
      },
    );
    req.on('error', (err) => {
      if (!done) reject(err);
    });
    req.write('{"partial":');
  });
  assert.equal(timedOutRequest.status, 408);
  assert.equal(JSON.parse(timedOutRequest.body).error.type, 'timeout_error');

  // 6) Upstream timeout -> 504
  const upstreamTimeout = await request(`${proxy.url}/v1/slow`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'x', messages: [] }),
  });
  assert.equal(upstreamTimeout.status, 504);
  assert.equal(JSON.parse(upstreamTimeout.body).error.type, 'upstream_timeout');

  // 7) Unreachable upstream -> 502
  const dead = await startMock((req, res) => res.end());
  const deadUrl = dead.url;
  await dead.close();
  const unreachableProxy = await startProxy({ upstreamBaseUrl: deadUrl, upstreamApiKey: 'sk-dead' });
  t.after(() => unreachableProxy.close());
  const unreachable = await request(`${unreachableProxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ model: 'x', messages: [] }),
  });
  assert.equal(unreachable.status, 502);
  assert.equal(JSON.parse(unreachable.body).error.type, 'upstream_error');
});

test('localToken: when set, /v1 requires Authorization: Bearer <localToken>; health stays open', async (t) => {
  const seenAuth = [];
  const mock = await startMock(async (req, res) => {
    await collectBody(req);
    seenAuth.push(req.headers.authorization ?? null);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ ok: true }));
  });
  t.after(() => mock.close());

  const localToken = 'local-only-token-123';
  const proxy = await startProxy({
    upstreamBaseUrl: mock.url,
    upstreamApiKey: 'sk-upstream-real',
    localToken,
  });
  t.after(() => proxy.close());

  const noToken = await request(`${proxy.url}/v1/models`);
  assert.equal(noToken.status, 401);
  assert.equal(JSON.parse(noToken.body).error.type, 'authentication_error');

  const wrongToken = await request(`${proxy.url}/v1/models`, {
    headers: { authorization: 'Bearer wrong-token' },
  });
  assert.equal(wrongToken.status, 401);

  const notBearer = await request(`${proxy.url}/v1/models`, {
    headers: { authorization: localToken },
  });
  assert.equal(notBearer.status, 401);

  const goodToken = await request(`${proxy.url}/v1/models`, {
    headers: { authorization: `Bearer ${localToken}` },
  });
  assert.equal(goodToken.status, 200);
  assert.equal(seenAuth.length, 1);
  assert.equal(seenAuth[0], 'Bearer sk-upstream-real', 'upstream receives the real upstream key, not localToken');

  const health = await request(`${proxy.url}/health`);
  assert.equal(health.status, 200);
  assert.deepEqual(JSON.parse(health.body), { ok: true, upstreamConfigured: true });
});

test('request log: one line per request with model, stream, status and duration; never keys or content', async (t) => {
  const mock = await startMock(async (req, res) => {
    await collectBody(req);
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end(JSON.stringify({ choices: [{ message: { content: 'secret-reply-text' } }] }));
  });
  t.after(() => mock.close());
  const lines = [];
  const proxy = await startProxy(
    { upstreamBaseUrl: mock.url, upstreamApiKey: 'sk-upstream-secret-value', upstreamModel: 'upstream-model' },
    { log: (line) => lines.push(line) },
  );
  t.after(() => proxy.close());

  await request(`${proxy.url}/health`);
  await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: 'Bearer client-token-value' },
    body: JSON.stringify({ model: 'local-model', stream: false, messages: [{ role: 'user', content: 'secret-user-text' }] }),
  });
  await request(`${proxy.url}/v1/chat/completions`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: '{not json',
  });
  await new Promise((resolve) => setImmediate(resolve));

  assert.equal(lines.length, 2, '/health is not logged; each /v1 request logs once');
  assert.match(lines[0], /POST \/v1\/chat\/completions -> 127\.0\.0\.1:\d+ model=upstream-model stream=false status=200 \d+ms ok/);
  assert.match(lines[1], /POST \/v1\/chat\/completions status=400 \d+ms ok/);
  for (const line of lines) {
    for (const secret of ['sk-upstream-secret-value', 'client-token-value', 'secret-user-text', 'secret-reply-text']) {
      assert.ok(!line.includes(secret), `log line must not contain ${secret}`);
    }
  }
});

test('upstreamWebSearch: declares deepseek_web_search once, drops web_search_options, adds the system hint; off by default', async (t) => {
  const received = [];
  const mock = await startMock(async (req, res) => {
    received.push({ url: req.url, body: JSON.parse(await collectBody(req)) });
    res.writeHead(200, { 'content-type': 'application/json' });
    res.end('{}');
  });
  t.after(() => mock.close());
  const lines = [];
  const on = await startProxy({ upstreamBaseUrl: mock.url, upstreamWebSearch: true }, { log: (line) => lines.push(line) });
  t.after(() => on.close());
  const off = await startProxy({ upstreamBaseUrl: mock.url });
  t.after(() => off.close());
  const functionTool = { type: 'function', function: { name: 'say', parameters: { type: 'object', properties: {} } } };
  const post = (proxy, body, route = '/v1/chat/completions') => request(`${proxy.url}${route}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

  await post(on, { model: 'm', tools: [functionTool], web_search_options: {}, messages: [{ role: 'system', content: 'Be brief.' }, { role: 'user', content: 'weather?' }] });
  await post(on, { model: 'm', tools: [{ type: 'deepseek_web_search' }], messages: [{ role: 'user', content: 'hi' }] });
  await post(on, { model: 'm', input: 'hi' }, '/v1/responses');
  await post(off, { model: 'm', tools: [functionTool], messages: [{ role: 'user', content: 'hi' }] });
  await new Promise((resolve) => setImmediate(resolve));

  const [mixed, alreadyDeclared, otherRoute, disabled] = received.map((hit) => hit.body);
  assert.deepEqual(mixed.tools, [functionTool, { type: 'deepseek_web_search' }]);
  assert.equal('web_search_options' in mixed, false);
  assert.equal(mixed.messages.length, 2);
  assert.equal(mixed.messages[0].content, `Be brief.\n\n${webSearchHint()}`);
  assert.deepEqual(alreadyDeclared.tools, [{ type: 'deepseek_web_search' }], 'declared only once');
  assert.deepEqual(alreadyDeclared.messages[0], { role: 'system', content: webSearchHint() }, 'system message added when missing');
  assert.deepEqual(otherRoute, { model: 'm', input: 'hi' }, 'only chat completions is changed');
  assert.deepEqual(disabled.tools, [functionTool], 'off by default');
  assert.match(lines[0], /websearch=on/);
});

test('upstreamWebSearch config: env and file values parse as booleans; invalid values throw', () => {
  assert.equal(mergeConfig({ env: { UPSTREAM_WEB_SEARCH: 'true' } }).upstreamWebSearch, true);
  assert.equal(mergeConfig({ fileConfig: { upstreamWebSearch: true }, env: { UPSTREAM_WEB_SEARCH: '0' } }).upstreamWebSearch, false);
  assert.equal(mergeConfig({}).upstreamWebSearch, DEFAULTS.upstreamWebSearch);
  assert.throws(() => normalizeConfig({ upstreamWebSearch: 'yes' }), /upstreamWebSearch/);
});

test('fillMissingReasoning: placeholder only for tool-calling assistant messages without reasoning, only with thinking on', () => {
  const call = [{ id: 'c1', type: 'function', function: { name: 'say', arguments: '{}' } }];
  const body = {
    reasoning_effort: 'low',
    messages: [
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '', tool_calls: call },
      { role: 'tool', tool_call_id: 'c1', content: 'ok' },
      { role: 'assistant', content: '', tool_calls: call, reasoning_content: 'kept' },
      { role: 'assistant', content: 'plain text' },
    ],
  };
  assert.equal(fillMissingReasoning(body), 1);
  assert.equal(body.messages[1].reasoning_content, PLACEHOLDER_REASONING);
  assert.equal(body.messages[3].reasoning_content, 'kept');
  assert.equal('reasoning_content' in body.messages[4], false);
  const off = { reasoning_effort: 'none', messages: [{ role: 'assistant', tool_calls: call }] };
  assert.equal(fillMissingReasoning(off), 0);
  assert.equal('reasoning_content' in off.messages[0], false);
});
