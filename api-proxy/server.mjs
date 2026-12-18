#!/usr/bin/env node
/**
 * Local OpenAI-compatible reverse proxy for Coopanion.
 *
 * Listens on loopback only and forwards /v1/* to a remote (or local) upstream
 * AI service. Uses only Node.js built-ins (Node 22+). No third-party deps.
 *
 * Precedence of configuration: environment variables > config.json > defaults.
 */

import http from 'node:http';
import https from 'node:https';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { timingSafeEqual } from 'node:crypto';

const __dirname = path.dirname(fileURLToPath(import.meta.url));

export const DEFAULT_CONFIG_PATH = path.join(__dirname, 'config.json');

export const DEFAULTS = Object.freeze({
  port: 8787,
  host: '127.0.0.1',
  upstreamBaseUrl: '',
  upstreamApiKey: '',
  upstreamModel: '',
  upstreamWebSearch: false,
  localToken: '',
  requestTimeoutMs: 30000,
  upstreamTimeoutMs: 120000,
  maxBodyBytes: 64 * 1024 * 1024,
});

/** RFC 7230 hop-by-hop headers that must not be forwarded in either direction. */
const HOP_BY_HOP_HEADERS = new Set([
  'connection',
  'keep-alive',
  'proxy-authenticate',
  'proxy-authorization',
  'proxy-connection',
  'te',
  'trailer',
  'transfer-encoding',
  'upgrade',
]);

function isPresent(value) {
  return value !== undefined && value !== null && String(value).trim() !== '';
}

function firstPresent(...values) {
  for (const value of values) {
    if (isPresent(value)) return value;
  }
  return undefined;
}

function valueOrDefault(value, fallback) {
  return value === undefined || value === null ? fallback : value;
}

function stringOrDefault(value, fallback) {
  return String(valueOrDefault(value, fallback));
}

function parseBoolean(value, name) {
  if (typeof value === 'boolean') return value;
  const text = String(value).trim().toLowerCase();
  if (text === 'true' || text === '1') return true;
  if (text === 'false' || text === '0' || text === '') return false;
  throw new Error(`Invalid ${name}: expected true or false, got ${JSON.stringify(value)}`);
}

function parsePositiveInt(value, name) {
  const num = Number(value);
  if (!Number.isInteger(num) || num <= 0) {
    throw new Error(`Invalid ${name}: expected a positive integer, got ${JSON.stringify(value)}`);
  }
  return num;
}

/**
 * True for host strings that only ever bind to the local loopback interface.
 * Accepts 127.0.0.0/8, ::1 and the literal 'localhost'.
 */
export function isLoopbackHost(host) {
  if (typeof host !== 'string') return false;
  const normalized = host.trim().toLowerCase().replace(/^\[|\]$/g, '');
  if (!normalized) return false;
  if (normalized === 'localhost' || normalized === '::1') return true;
  const ipv4 = /^127(?:\.(\d{1,3})){3}$/.exec(normalized);
  if (!ipv4) return false;
  const parts = normalized.split('.').map((part) => Number(part));
  return parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255);
}

/**
 * Normalize and validate a raw configuration object. Throws on invalid values.
 */
export function normalizeConfig(raw = {}) {
  if (raw === null || typeof raw !== 'object' || Array.isArray(raw)) {
    throw new Error('Invalid configuration: expected a plain object');
  }

  const hostInput = stringOrDefault(raw.host, DEFAULTS.host).trim();
  if (!isLoopbackHost(hostInput)) {
    throw new Error(
      `Refusing to bind non-loopback host ${JSON.stringify(hostInput)}: only 127.0.0.1, other 127.0.0.0/8 addresses, ::1 or localhost are allowed`,
    );
  }
  const host = hostInput.toLowerCase() === 'localhost' ? '127.0.0.1' : hostInput.toLowerCase();

  const rawPort = valueOrDefault(raw.port, DEFAULTS.port);
  const port = typeof rawPort === 'number' ? rawPort : Number(rawPort);
  if (String(rawPort).trim() === '' || !Number.isInteger(port) || port < 0 || port > 65535) {
    throw new Error(`Invalid port: expected an integer in 0..65535, got ${JSON.stringify(raw.port)}`);
  }

  let upstreamBaseUrl = stringOrDefault(raw.upstreamBaseUrl, DEFAULTS.upstreamBaseUrl).trim();
  if (upstreamBaseUrl) {
    let parsed;
    try {
      parsed = new URL(upstreamBaseUrl);
    } catch {
      throw new Error(`Invalid upstreamBaseUrl: ${JSON.stringify(upstreamBaseUrl)} is not a valid URL`);
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
      throw new Error(`Invalid upstreamBaseUrl: only http: and https: are supported, got ${parsed.protocol}`);
    }
    if (parsed.username || parsed.password) {
      throw new Error('Invalid upstreamBaseUrl: credentials in the URL are not allowed; use upstreamApiKey');
    }
    const basePath = parsed.pathname.replace(/\/+$/, '');
    upstreamBaseUrl = `${parsed.origin}${basePath}`;
  }

  return {
    port,
    host,
    upstreamBaseUrl,
    upstreamApiKey: stringOrDefault(raw.upstreamApiKey, DEFAULTS.upstreamApiKey).trim(),
    upstreamModel: stringOrDefault(raw.upstreamModel, DEFAULTS.upstreamModel).trim(),
    upstreamWebSearch: parseBoolean(valueOrDefault(raw.upstreamWebSearch, DEFAULTS.upstreamWebSearch), 'upstreamWebSearch'),
    localToken: stringOrDefault(raw.localToken, DEFAULTS.localToken).trim(),
    requestTimeoutMs: parsePositiveInt(valueOrDefault(raw.requestTimeoutMs, DEFAULTS.requestTimeoutMs), 'requestTimeoutMs'),
    upstreamTimeoutMs: parsePositiveInt(valueOrDefault(raw.upstreamTimeoutMs, DEFAULTS.upstreamTimeoutMs), 'upstreamTimeoutMs'),
    maxBodyBytes: parsePositiveInt(valueOrDefault(raw.maxBodyBytes, DEFAULTS.maxBodyBytes), 'maxBodyBytes'),
  };
}

/**
 * Read config.json. Returns {} when the file does not exist; throws on malformed content.
 */
export function readConfigFile(configPath = DEFAULT_CONFIG_PATH) {
  let text;
  try {
    text = fs.readFileSync(configPath, 'utf8');
  } catch (err) {
    if (err && err.code === 'ENOENT') return {};
    throw new Error(`Cannot read config file ${configPath}: ${err && err.message ? err.message : err}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    throw new Error(`Invalid JSON in config file ${configPath}: ${err && err.message ? err.message : err}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error(`Invalid config file ${configPath}: top-level value must be a JSON object`);
  }
  return parsed;
}

/**
 * Merge environment variables over file config over defaults, then normalize.
 */
export function mergeConfig({ fileConfig = {}, env = {} } = {}) {
  return normalizeConfig({
    port: firstPresent(env.LOCAL_API_PORT, fileConfig.port, DEFAULTS.port),
    host: firstPresent(env.LOCAL_API_HOST, fileConfig.host, DEFAULTS.host),
    upstreamBaseUrl: firstPresent(env.UPSTREAM_BASE_URL, fileConfig.upstreamBaseUrl, DEFAULTS.upstreamBaseUrl),
    upstreamApiKey: firstPresent(env.UPSTREAM_API_KEY, fileConfig.upstreamApiKey, DEFAULTS.upstreamApiKey),
    upstreamModel: firstPresent(env.UPSTREAM_MODEL, fileConfig.upstreamModel, DEFAULTS.upstreamModel),
    upstreamWebSearch: firstPresent(env.UPSTREAM_WEB_SEARCH, fileConfig.upstreamWebSearch, DEFAULTS.upstreamWebSearch),
    localToken: firstPresent(env.LOCAL_API_TOKEN, fileConfig.localToken, DEFAULTS.localToken),
    requestTimeoutMs: firstPresent(env.LOCAL_REQUEST_TIMEOUT_MS, fileConfig.requestTimeoutMs, DEFAULTS.requestTimeoutMs),
    upstreamTimeoutMs: firstPresent(env.UPSTREAM_TIMEOUT_MS, fileConfig.upstreamTimeoutMs, DEFAULTS.upstreamTimeoutMs),
    maxBodyBytes: firstPresent(env.MAX_BODY_BYTES, fileConfig.maxBodyBytes, DEFAULTS.maxBodyBytes),
  });
}

export function loadConfig({ env = process.env, configPath = DEFAULT_CONFIG_PATH } = {}) {
  const fileConfig = readConfigFile(configPath);
  return mergeConfig({ fileConfig, env });
}

/**
 * Join an incoming `/v1/...` request path onto the configured upstream base URL.
 * The `/v1` segment is never duplicated: whether the upstream base already ends
 * in `/v1` (e.g. https://api.openai.com/v1) or not (e.g. https://api.deepseek.com),
 * `/v1/chat/completions` resolves to `<upstream>/v1/chat/completions`.
 */
export function resolveUpstreamUrl(upstreamBaseUrl, requestPathWithQuery) {
  if (!upstreamBaseUrl) throw new Error('upstreamBaseUrl is not configured');
  const base = new URL(upstreamBaseUrl);
  const incoming = new URL(requestPathWithQuery, 'http://proxy.invalid');
  const incomingPath = incoming.pathname;
  if (incomingPath !== '/v1' && !incomingPath.startsWith('/v1/')) {
    throw new Error(`Not a /v1 path: ${incomingPath}`);
  }
  const suffix = incomingPath.slice('/v1'.length);
  const basePath = base.pathname.replace(/\/+$/, '');
  const targetPath = /\/v1$/.test(basePath) ? `${basePath}${suffix}` : `${basePath}/v1${suffix}`;
  return new URL(`${targetPath}${incoming.search}`, base.origin);
}

function connectionTokens(connectionHeader) {
  const tokens = new Set();
  if (typeof connectionHeader !== 'string') return tokens;
  for (const token of connectionHeader.split(',')) {
    const name = token.trim().toLowerCase();
    if (name) tokens.add(name);
  }
  return tokens;
}

function filterHeaders(headers, extraSkip = new Set()) {
  const skip = connectionTokens(headers.connection);
  const out = {};
  for (const [name, value] of Object.entries(headers)) {
    if (value === undefined) continue;
    const lower = name.toLowerCase();
    if (HOP_BY_HOP_HEADERS.has(lower) || skip.has(lower) || extraSkip.has(lower)) continue;
    out[lower] = value;
  }
  return out;
}

function buildUpstreamHeaders(reqHeaders, body, method, config) {
  const headers = filterHeaders(reqHeaders, new Set([
    'host',
    'content-length',
    'accept-encoding',
    'authorization',
  ]));
  if (config.upstreamApiKey) {
    headers.authorization = `Bearer ${config.upstreamApiKey}`;
  } else if (reqHeaders.authorization) {
    // No upstream key configured (e.g. local test upstream): pass the client's header through.
    headers.authorization = reqHeaders.authorization;
  }
  const upperMethod = (method || 'GET').toUpperCase();
  if (body.length > 0 || upperMethod === 'POST' || upperMethod === 'PUT' || upperMethod === 'PATCH') {
    headers['content-length'] = String(body.length);
  }
  return headers;
}

function sendJson(res, status, payload, { headOnly = false } = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = Buffer.from(JSON.stringify(payload));
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  });
  res.end(headOnly ? undefined : body);
}

function sendError(res, status, message, type, { headOnly = false, close = false } = {}) {
  if (res.headersSent || res.destroyed) return;
  const body = Buffer.from(JSON.stringify({ error: { message, type } }));
  const headers = {
    'content-type': 'application/json; charset=utf-8',
    'content-length': String(body.length),
    'cache-control': 'no-store',
  };
  if (close) headers.connection = 'close';
  res.writeHead(status, headers);
  res.end(headOnly ? undefined : body);
}

function codedError(message, code) {
  const err = new Error(message);
  err.code = code;
  return err;
}

function isAuthorized(authorizationHeader, expectedToken) {
  if (typeof authorizationHeader !== 'string') return false;
  const match = /^Bearer\s+(.+)$/i.exec(authorizationHeader.trim());
  if (!match) return false;
  const provided = Buffer.from(match[1].trim(), 'utf8');
  const expected = Buffer.from(expectedToken, 'utf8');
  if (provided.length !== expected.length) return false;
  return timingSafeEqual(provided, expected);
}

/**
 * Read the full request body with a size cap and a timeout.
 * Rejects with err.code in: BODY_TOO_LARGE, REQUEST_TIMEOUT, CLIENT_ABORTED.
 */
function readRequestBody(req, { maxBytes, timeoutMs }) {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers['content-length']);
    if (Number.isFinite(declared) && declared > maxBytes) {
      reject(codedError(`Request body exceeds the maximum size of ${maxBytes} bytes`, 'BODY_TOO_LARGE'));
      return;
    }

    const chunks = [];
    let total = 0;
    let settled = false;
    let timer = null;

    const cleanup = () => {
      if (timer) clearTimeout(timer);
      req.off('data', onData);
      req.off('end', onEnd);
      req.off('aborted', onAborted);
      req.off('error', onError);
    };
    const fail = (err) => {
      if (settled) return;
      settled = true;
      cleanup();
      reject(err);
    };

    const onData = (chunk) => {
      total += chunk.length;
      if (total > maxBytes) {
        fail(codedError(`Request body exceeds the maximum size of ${maxBytes} bytes`, 'BODY_TOO_LARGE'));
        return;
      }
      chunks.push(chunk);
    };
    const onEnd = () => {
      if (settled) return;
      settled = true;
      cleanup();
      resolve(Buffer.concat(chunks, total));
    };
    const onAborted = () => fail(codedError('Client aborted the request', 'CLIENT_ABORTED'));
    const onError = () => fail(codedError('Failed to read request body', 'CLIENT_ABORTED'));

    timer = setTimeout(() => {
      fail(codedError(`Timed out reading request body after ${timeoutMs}ms`, 'REQUEST_TIMEOUT'));
    }, timeoutMs);

    req.on('data', onData);
    req.on('end', onEnd);
    req.on('aborted', onAborted);
    req.on('error', onError);
  });
}

export const WEB_SEARCH_TOOL_TYPE = 'deepseek_web_search';

/** System hint added when web search is on; the model otherwise rarely searches while it also has function tools. */
export function webSearchHint(now = new Date()) {
  return `You can search the web (${WEB_SEARCH_TOOL_TYPE}). For weather, news, prices or anything else that changes over time, search before answering. Today is ${now.toLocaleDateString('sv-SE')}.`;
}

/**
 * Turn on DeepSeek's server-side web search for one chat completions body (mutates `body`):
 * declares the tool once, drops `web_search_options` (rejected alongside it) and appends the hint
 * to the leading system message, or adds one.
 */
export function addWebSearch(body, now = new Date()) {
  const tools = Array.isArray(body.tools) ? body.tools : [];
  if (!tools.some((tool) => tool && tool.type === WEB_SEARCH_TOOL_TYPE)) tools.push({ type: WEB_SEARCH_TOOL_TYPE });
  body.tools = tools;
  delete body.web_search_options;
  const hint = webSearchHint(now);
  const messages = Array.isArray(body.messages) ? body.messages : [];
  const first = messages[0];
  if (first && first.role === 'system' && typeof first.content === 'string') {
    first.content = `${first.content}\n\n${hint}`;
  } else if (first && first.role === 'system' && Array.isArray(first.content)) {
    first.content.push({ type: 'text', text: hint });
  } else {
    messages.unshift({ role: 'system', content: hint });
  }
  body.messages = messages;
  return body;
}

/** Coopanion's placeholder reasoning (`SYNTHETIC_REASONING_TEXT` in Cortico). */
export const PLACEHOLDER_REASONING = '-';

/**
 * DeepSeek in thinking mode rejects history whose tool-calling assistant messages carry no
 * `reasoning_content`. Coopanion fills a placeholder only for an endpoint it recognizes as DeepSeek by
 * base URL, which this proxy hides, so the proxy fills it instead (mutates `body`; returns the count).
 */
export function fillMissingReasoning(body) {
  if (!Array.isArray(body.messages) || body.reasoning_effort === undefined || body.reasoning_effort === 'none') return 0;
  let filled = 0;
  for (const message of body.messages) {
    if (message && message.role === 'assistant' && Array.isArray(message.tool_calls) && message.tool_calls.length > 0 && !message.reasoning_content) {
      message.reasoning_content = PLACEHOLDER_REASONING;
      filled += 1;
    }
  }
  return filled;
}

function isDeepSeekUpstream(upstreamBaseUrl) {
  try {
    return new URL(upstreamBaseUrl).hostname === 'api.deepseek.com';
  } catch {
    return false;
  }
}

/**
 * One line per finished request: time, method, path, upstream host, model, stream flag, status,
 * duration and outcome. Never includes headers, keys or request/response bodies.
 */
export function formatRequestLog(entry) {
  const parts = [
    `[api-proxy] ${new Date(entry.startedAt).toLocaleString('sv-SE')}`,
    `${entry.method} ${entry.path}`,
  ];
  if (entry.upstreamHost) parts.push(`-> ${entry.upstreamHost}`);
  if (entry.model) parts.push(`model=${entry.model}`);
  if (entry.stream !== undefined) parts.push(`stream=${entry.stream}`);
  if (entry.webSearch) parts.push('websearch=on');
  if (entry.reasoningFilled) parts.push(`reasoning_filled=${entry.reasoningFilled}`);
  parts.push(`status=${entry.status}`, `${entry.durationMs}ms`, entry.outcome);
  if (entry.error) parts.push(`error=${entry.error}`);
  return parts.join(' ');
}

function forwardRequest(config, req, res, incomingUrl, body, logEntry) {
  let target;
  try {
    target = resolveUpstreamUrl(config.upstreamBaseUrl, `${incomingUrl.pathname}${incomingUrl.search}`);
  } catch (err) {
    sendError(res, 500, `Cannot build upstream URL: ${err.message}`, 'configuration_error');
    return;
  }
  logEntry.upstreamHost = target.host;

  const headers = buildUpstreamHeaders(req.headers, body, req.method, config);
  const transport = target.protocol === 'https:' ? https : http;

  let clientGone = false;
  let timedOut = false;
  let upstreamReq = null;
  let upstreamRes = null;

  const abortUpstream = () => {
    if (upstreamReq && !upstreamReq.destroyed) upstreamReq.destroy();
    if (upstreamRes && !upstreamRes.destroyed) upstreamRes.destroy();
  };

  res.on('close', () => {
    if (!res.writableEnded) {
      clientGone = true;
      abortUpstream();
    }
  });
  req.on('aborted', () => {
    clientGone = true;
    abortUpstream();
  });

  upstreamReq = transport.request(target, { method: req.method, headers }, (upRes) => {
    upstreamRes = upRes;
    if (clientGone || res.destroyed) {
      upRes.destroy();
      return;
    }

    const responseHeaders = filterHeaders(upRes.headers);
    try {
      res.writeHead(upRes.statusCode || 502, responseHeaders);
      if (typeof res.flushHeaders === 'function') res.flushHeaders();
    } catch {
      upRes.destroy();
      res.destroy();
      return;
    }
    if (res.socket && typeof res.socket.setNoDelay === 'function') res.socket.setNoDelay(true);

    // Pass each chunk through immediately (SSE, chunked JSON, anything else).
    upRes.on('data', (chunk) => {
      if (clientGone || res.destroyed) return;
      const ok = res.write(chunk);
      if (!ok) {
        upRes.pause();
        res.once('drain', () => {
          if (!clientGone && !upRes.destroyed) upRes.resume();
        });
      }
    });
    upRes.on('end', () => {
      if (!res.writableEnded) res.end();
    });
    upRes.on('aborted', () => {
      if (!res.writableEnded) res.destroy();
    });
    upRes.on('error', () => {
      if (!res.writableEnded) res.destroy();
    });
  });

  upstreamReq.setTimeout(config.upstreamTimeoutMs, () => {
    timedOut = true;
    upstreamReq.destroy(codedError(`Upstream timed out after ${config.upstreamTimeoutMs}ms`, 'UPSTREAM_TIMEOUT'));
  });

  upstreamReq.on('error', (err) => {
    logEntry.error = timedOut ? 'UPSTREAM_TIMEOUT' : (err && err.code) || 'UPSTREAM_ERROR';
    if (clientGone || res.destroyed) return;
    if (res.headersSent) {
      res.destroy();
      return;
    }
    if (timedOut || (err && err.code === 'UPSTREAM_TIMEOUT')) {
      sendError(res, 504, `Upstream request timed out after ${config.upstreamTimeoutMs}ms`, 'upstream_timeout');
      return;
    }
    const code = err && err.code ? ` (${err.code})` : '';
    sendError(res, 502, `Upstream request failed${code}`, 'upstream_error');
  });

  upstreamReq.end(body);
}

async function handleRequest(config, req, res, log) {
  const logEntry = { startedAt: Date.now(), method: (req.method || 'GET').toUpperCase(), path: '' };
  res.once('close', () => {
    if (logEntry.path === '/health') return;
    logEntry.status = res.statusCode;
    logEntry.durationMs = Date.now() - logEntry.startedAt;
    logEntry.outcome = res.writableFinished ? 'ok' : 'aborted';
    log(formatRequestLog(logEntry));
  });

  let incomingUrl;
  try {
    incomingUrl = new URL(req.url || '/', 'http://proxy.invalid');
  } catch {
    sendError(res, 400, 'Invalid request URL', 'invalid_request_error');
    return;
  }

  const pathname = incomingUrl.pathname;
  const method = (req.method || 'GET').toUpperCase();
  logEntry.path = pathname;

  if (pathname === '/health') {
    if (method !== 'GET' && method !== 'HEAD') {
      sendError(res, 405, 'Method not allowed on /health', 'invalid_request_error', { headOnly: method === 'HEAD' });
      return;
    }
    sendJson(
      res,
      200,
      { ok: true, upstreamConfigured: Boolean(config.upstreamBaseUrl && config.upstreamApiKey) },
      { headOnly: method === 'HEAD' },
    );
    return;
  }

  if (pathname !== '/v1' && !pathname.startsWith('/v1/')) {
    sendError(res, 404, `Not found: ${pathname}`, 'invalid_request_error', { headOnly: method === 'HEAD' });
    return;
  }

  if (config.localToken && !isAuthorized(req.headers.authorization, config.localToken)) {
    sendError(res, 401, 'Invalid or missing local API token', 'authentication_error');
    return;
  }

  if (!config.upstreamBaseUrl) {
    sendError(
      res,
      503,
      'Upstream is not configured: set upstreamBaseUrl in api-proxy/config.json or UPSTREAM_BASE_URL in the environment',
      'configuration_error',
    );
    return;
  }

  let body;
  try {
    body = await readRequestBody(req, {
      maxBytes: config.maxBodyBytes,
      timeoutMs: config.requestTimeoutMs,
    });
  } catch (err) {
    const code = err && err.code;
    if (code === 'CLIENT_ABORTED') return;
    if (code === 'BODY_TOO_LARGE') {
      res.once('finish', () => req.destroy());
      sendError(res, 413, err.message, 'invalid_request_error', { close: true });
      return;
    }
    if (code === 'REQUEST_TIMEOUT') {
      res.once('finish', () => req.destroy());
      sendError(res, 408, err.message, 'timeout_error', { close: true });
      return;
    }
    sendError(res, 500, 'Failed to read request body', 'server_error');
    return;
  }

  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  const expectsJson = contentType.includes('application/json') || pathname === '/v1/chat/completions';
  let outgoingBody = body;
  if (expectsJson && body.length > 0) {
    try {
      const parsed = JSON.parse(body.toString('utf8').replace(/^\uFEFF/, ''));
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        if (typeof parsed.model === 'string') logEntry.model = parsed.model;
        if (method === 'POST') logEntry.stream = parsed.stream === true;
      }
      const isObject = method === 'POST' && parsed && typeof parsed === 'object' && !Array.isArray(parsed);
      let changed = false;
      if (config.upstreamModel && isObject) {
        parsed.model = config.upstreamModel;
        logEntry.model = config.upstreamModel;
        changed = true;
      }
      if (config.upstreamWebSearch && isObject && pathname === '/v1/chat/completions') {
        addWebSearch(parsed);
        logEntry.webSearch = true;
        changed = true;
      }
      if (isObject && pathname === '/v1/chat/completions' && isDeepSeekUpstream(config.upstreamBaseUrl)) {
        const filled = fillMissingReasoning(parsed);
        if (filled > 0) {
          logEntry.reasoningFilled = filled;
          changed = true;
        }
      }
      if (changed) outgoingBody = Buffer.from(JSON.stringify(parsed));
    } catch {
      sendError(res, 400, 'Request body is not valid JSON', 'invalid_request_error');
      return;
    }
  }

  forwardRequest(config, req, res, incomingUrl, outgoingBody, logEntry);
}

/**
 * Create (but do not start) the proxy HTTP server.
 * `rawConfig` is normalized and validated; non-loopback hosts throw.
 * `log` receives one formatted line per finished request (see formatRequestLog); default: no logging.
 */
export function createProxyServer(rawConfig = {}, { log = () => {} } = {}) {
  const config = normalizeConfig(rawConfig);
  const server = http.createServer((req, res) => {
    handleRequest(config, req, res, log).catch(() => {
      if (!res.headersSent) {
        sendError(res, 500, 'Internal proxy error', 'server_error');
      } else if (!res.writableEnded) {
        res.destroy();
      }
    });
  });
  // Request body timeouts are managed per-request by readRequestBody; allow long-lived SSE responses.
  server.requestTimeout = 0;
  server.timeout = 0;
  return server;
}

function formatHostForUrl(host) {
  return host.includes(':') ? `[${host}]` : host;
}

async function main() {
  let config;
  try {
    config = loadConfig();
  } catch (err) {
    console.error(`[api-proxy] Configuration error: ${err.message}`);
    process.exit(1);
  }

  const server = createProxyServer(config, { log: (line) => console.log(line) });
  server.on('error', (err) => {
    const code = err && err.code ? ` (${err.code})` : '';
    console.error(`[api-proxy] Server error${code}: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });

  await new Promise((resolve) => server.listen(config.port, config.host, resolve));
  const address = server.address();
  const port = typeof address === 'object' && address ? address.port : config.port;
  const upstreamConfigured = Boolean(config.upstreamBaseUrl && config.upstreamApiKey);
  console.log(
    `[api-proxy] listening on http://${formatHostForUrl(config.host)}:${port} (upstream configured: ${upstreamConfigured ? 'yes' : 'no'}, web search: ${config.upstreamWebSearch ? 'on' : 'off'})`,
  );

  let closing = false;
  const shutdown = (signal) => {
    if (closing) return;
    closing = true;
    console.log(`[api-proxy] received ${signal}, shutting down`);
    const force = setTimeout(() => {
      if (typeof server.closeAllConnections === 'function') server.closeAllConnections();
    }, 3000);
    force.unref();
    server.close(() => {
      clearTimeout(force);
      process.exit(0);
    });
    if (typeof server.closeIdleConnections === 'function') server.closeIdleConnections();
  };
  process.on('SIGINT', () => shutdown('SIGINT'));
  process.on('SIGTERM', () => shutdown('SIGTERM'));
}

const executedDirectly = Boolean(process.argv[1]) && pathToFileURL(path.resolve(process.argv[1])).href === import.meta.url;
if (executedDirectly) {
  main().catch((err) => {
    console.error(`[api-proxy] Fatal error: ${err && err.message ? err.message : err}`);
    process.exit(1);
  });
}
