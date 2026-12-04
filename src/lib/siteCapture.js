const fs = require('fs/promises');
const path = require('path');
const { randomUUID } = require('crypto');

const SITES = {
  csfloat: { label: 'CSFloat', start: 'https://csfloat.com/', hosts: ['csfloat.com'] },
  skinport: { label: 'Skinport', start: 'https://skinport.com/', hosts: ['skinport.com'] },
  csmoney: { label: 'CS.Money', start: 'https://cs.money/', hosts: ['cs.money'] },
};
const STEAM_HOSTS = ['steamcommunity.com', 'steampowered.com'];
const MAX_BODY = 5 * 1024 * 1024;
const MAX_TOTAL = 40 * 1024 * 1024;
const MAX_TEXT = 200 * 1024;
const PRIVATE_COMPONENTS = new Set([
  'token', 'secret', 'password', 'passwd', 'pwd', 'cookie', 'session', 'sessionid', 'sid',
  'auth', 'authorization', 'bearer', 'jwt', 'csrf', 'xsrf', 'apikey', 'credential', 'credentials',
  'email', 'mail', 'phone', 'iban', 'card', 'cvv', 'address', 'ip', 'otp', 'totp', 'signature',
  'sig', 'private',
]);
const PRIVATE_PAIRS = new Set(['api key', 'access key', 'refresh token']);
const AUTH_PATH = /(login|logout|auth|oauth|openid|token|session|captcha|recaptcha|challenge|cdn-cgi)/i;
const REDACTED = '[redacted]';
const TEXT_URL = /https?:\/\/[^\s"'<>]+/;
const BEARER = /\bBearer[ \t]+[A-Za-z0-9_.~+/=-]+/;
const JWT = /\beyJ[A-Za-z0-9_-]*\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/;
const OPAQUE = /[A-Za-z0-9_+/=-]{32,}/g;
const IDENTIFIER = /^(?:[a-f\d]{8}-(?:[a-f\d]{4}-){3}[a-f\d]{12}|[a-f\d]{24}|[a-f\d]{32}|[a-f\d]{40}|\d+)$/i;
const TEXT_VALUES = new RegExp(`(${TEXT_URL.source})|${BEARER.source}|${JWT.source}`, 'gi');
const JSON_STRING = /"(?:[^"\\\r\n]|\\[^\r\n])*"/;
const TEXT_ASSIGNMENTS = new RegExp(
  `${TEXT_VALUES.source}|(?<![\\w\\\\.-])(?<name>${JSON_STRING.source}|'[^'\\r\\n]*'|[\\w.-]+)\\s*(?<separator>[:=])\\s*`,
  'gi',
);
const TEXT_COLON_VALUE = new RegExp(JSON_STRING.source, 'y');
const TEXT_EQUALS_VALUE = new RegExp(
  `${JSON_STRING.source}|'[^'\\r\\n]*'|${BEARER.source}|[^\\s&;,{}\\[\\]"'<>]+`,
  'iy',
);
const activeCaptures = new Map();

function matchesHost(host, hosts) {
  host = host.toLowerCase();
  return hosts.some(entry => host === entry || host.endsWith('.' + entry));
}

function allowedPopupHost(host, site) {
  return matchesHost(host, site.hosts) || matchesHost(host, STEAM_HOSTS);
}

function isAuthPath(pathname) {
  try { pathname = decodeURIComponent(pathname); } catch {}
  return AUTH_PATH.test(pathname);
}

function webUrl(url) {
  try {
    const parsed = new URL(url);
    if (parsed.protocol === 'https:' || parsed.protocol === 'http:') return parsed;
  } catch {}
  return null;
}

function captureUrl(url, site) {
  const parsed = webUrl(url);
  return parsed && matchesHost(parsed.hostname, site.hosts) && !isAuthPath(parsed.pathname) ? parsed : null;
}

function keepResponse({ url, mimeType }, site) {
  const parsed = captureUrl(url, site);
  return !!parsed && (/json/i.test(mimeType || '') || /\.json$/i.test(parsed.pathname));
}

function privateKey(key) {
  const components = key
    .replace(/([a-z\d])([A-Z])/g, '$1 $2')
    .replace(/([A-Z])([A-Z][a-z])/g, '$1 $2')
    .toLowerCase()
    .split(/[_\-.\s]+/);
  return components.some((component, index) => PRIVATE_COMPONENTS.has(component)
    || PRIVATE_PAIRS.has(`${component} ${components[index + 1]}`));
}

function redactString(value) {
  const redactOpaque = text => text.replace(OPAQUE, run => IDENTIFIER.test(run) ? run : REDACTED);
  const parts = [];
  let end = 0;
  // Match structured values first so the opaque scan cannot split a JWT or an image URL.
  for (const match of value.matchAll(TEXT_VALUES)) {
    const [credential, url] = match;
    parts.push(redactOpaque(value.slice(end, match.index)), url ? redactUrl(url) : REDACTED);
    end = match.index + credential.length;
  }
  parts.push(redactOpaque(value.slice(end)));
  return parts.join('');
}

function redact(value) {
  if (Array.isArray(value)) return value.map(redact);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([key, child]) => [key, privateKey(key) ? REDACTED : redact(child)]));
  }
  return typeof value === 'string' ? redactString(value) : value;
}

function redactParams(params) {
  let changed = false;
  const result = new URLSearchParams();
  for (const [key, value] of params) {
    const safe = privateKey(key) ? REDACTED : redactString(value);
    if (safe !== value) changed = true;
    result.append(key, safe);
  }
  return changed ? result.toString() : null;
}

function redactFragment(fragment) {
  const query = fragment.indexOf('?');
  const assignment = fragment.indexOf('=');
  if (assignment !== -1) {
    // Hash routers can put parameters after a route and a question mark.
    const start = query !== -1 && query < assignment ? query + 1 : 0;
    const params = redactParams(new URLSearchParams(fragment.slice(start)));
    return params === null ? fragment : fragment.slice(0, start) + params;
  }
  let decoded = fragment;
  try { decoded = decodeURIComponent(fragment); } catch {}
  const safe = redactString(decoded);
  return safe === decoded ? fragment : encodeURIComponent(safe);
}

function redactUrl(url) {
  const parsed = webUrl(url);
  if (!parsed) return url;
  const query = redactParams(parsed.searchParams);
  const hash = parsed.hash.slice(1);
  const fragment = redactFragment(hash);
  let changed = query !== null || fragment !== hash;
  if (query !== null) parsed.search = query;
  if (fragment !== hash) parsed.hash = fragment;
  if (parsed.username || parsed.password) {
    parsed.username = '';
    parsed.password = '';
    changed = true;
  }
  return changed ? parsed.href : url;
}

function sanitizeText(text) {
  const assignments = new RegExp(TEXT_ASSIGNMENTS);
  const parts = [];
  let end = 0;
  for (let match; (match = assignments.exec(text));) {
    const { name, separator } = match.groups;
    if (!name) continue; // URLs and credential values are handled by redactString.
    let key = name;
    if (key.startsWith('"')) {
      try { key = JSON.parse(key); } catch { key = key.slice(1, -1); }
    } else if (key.startsWith("'")) {
      key = key.slice(1, -1);
    }
    const sensitive = privateKey(key);
    if (separator === ':') {
      if (!sensitive) continue;
      if (!name.startsWith('"')) return '[omitted]';
    }
    const valuePattern = separator === ':' ? TEXT_COLON_VALUE : TEXT_EQUALS_VALUE;
    valuePattern.lastIndex = assignments.lastIndex;
    const value = valuePattern.exec(text);
    // Keep bare identifiers apart from the assignment prefix, which can extend an opaque run.
    if (!sensitive && (!value || !IDENTIFIER.test(value[0]))) continue;
    if (!value) return '[omitted]';

    parts.push(redactString(text.slice(end, match.index)));
    if (sensitive) {
      const replacement = separator === ':' ? `: "${REDACTED}"` : `=${REDACTED}`;
      parts.push(redactString(name), replacement);
    } else {
      parts.push(redactString(match[0]), value[0]);
    }
    end = assignments.lastIndex = valuePattern.lastIndex;
  }
  parts.push(redactString(text.slice(end)));
  const sanitized = parts.join('');
  return new TextDecoder().decode(Buffer.from(sanitized).subarray(0, MAX_TEXT), { stream: true });
}

function stamp(date) {
  return date.toISOString().slice(0, 19).replace(/[-:]/g, '').replace('T', '-');
}

function captureFilename(key, date) {
  return `${key}-${stamp(date)}-${randomUUID()}.json`;
}

function partition(key) {
  if (typeof key !== 'string' || !Object.hasOwn(SITES, key)) throw new Error('Unknown marketplace.');
  return `persist:site-${key}`;
}

function parseJson(text, onInvalid = () => undefined) {
  let value;
  try { value = JSON.parse(text); } catch { return onInvalid(); }
  return redact(value);
}

function captureSite(key, options) {
  const active = activeCaptures.get(key);
  if (active) {
    if (active.window && !active.window.isDestroyed()) active.window.focus();
    return active.promise;
  }
  const capture = {};
  capture.promise = runCapture(key, options, capture).finally(() => activeCaptures.delete(key));
  activeCaptures.set(key, capture);
  return capture.promise;
}

async function runCapture(key, { dir, log = () => {} } = {}, capture) {
  const webPreferences = { partition: partition(key), sandbox: true, contextIsolation: true, nodeIntegration: false };
  const site = SITES[key];
  const { BrowserWindow } = require('electron');
  const w = new BrowserWindow({
    width: 1280, height: 860, autoHideMenuBar: true,
    title: `${site.label}: sign in, open your trade history and scroll it, then close this window`,
    webPreferences,
  });
  capture.window = w;
  w.on('page-title-updated', event => event.preventDefault());

  function restrictNavigation(contents) {
    function checkNavigation(event) {
      const parsed = webUrl(event.url);
      if (parsed && allowedPopupHost(parsed.hostname, site)) return;
      event.preventDefault();
      log(`site capture (${key}): blocked navigation to ${parsed?.hostname || 'an invalid URL'}`);
    }
    contents.on('will-navigate', checkNavigation);
    contents.on('will-redirect', event => {
      if (event.isMainFrame) checkNavigation(event);
    });
    contents.setWindowOpenHandler(({ url }) => {
      const parsed = webUrl(url);
      if (parsed && allowedPopupHost(parsed.hostname, site)) {
        return { action: 'allow', overrideBrowserWindowOptions: { webPreferences } };
      }
      log(`site capture (${key}): blocked popup from ${parsed?.hostname || 'an invalid URL'}`);
      return { action: 'deny' };
    });
    contents.on('did-create-window', child => restrictNavigation(child.webContents));
  }
  restrictNavigation(w.webContents);

  const devtools = w.webContents.debugger;
  const requests = new Map();
  const responses = new Map();
  const pending = new Set();
  const entries = [];
  let keptBytes = 0;
  let capped = false;

  async function record(requestId, entry, postData) {
    let response;
    // Chromium can evict a response before the debugger reads it.
    try { response = await devtools.sendCommand('Network.getResponseBody', { requestId }); } catch { return; }
    if (capped || Buffer.byteLength(response.body, response.base64Encoded ? 'base64' : 'utf8') > MAX_BODY) return;
    const body = response.base64Encoded ? Buffer.from(response.body, 'base64').toString('utf8') : response.body;
    if (postData !== undefined) entry.request = parseJson(postData);
    entry.body = parseJson(body, () => sanitizeText(body));
    // Count the pretty-printed entry as it will appear in the file.
    const formatted = JSON.stringify(entry, null, 2).replace(/^/gm, '    ');
    const size = Buffer.byteLength(formatted) + 2;
    if (keptBytes + size > MAX_TOTAL) {
      capped = true;
      requests.clear();
      responses.clear();
      log(`site capture (${key}): reached the 40 MB capture limit`);
      return;
    }
    keptBytes += size;
    entries.push(formatted);
  }

  function onMessage(_event, method, params) {
    if (capped) return;
    const { requestId } = params;
    if (method === 'Network.requestWillBeSent') {
      // Redirects reuse request IDs, so discard metadata from the previous hop.
      responses.delete(requestId);
      requests.delete(requestId);
      const { request } = params;
      if (captureUrl(request.url, site)) requests.set(requestId, { method: request.method, postData: request.postData });
    } else if (method === 'Network.responseReceived' && keepResponse(params.response, site)) {
      const { url, status } = params.response;
      responses.set(requestId, { t: new Date().toISOString(), url: redactUrl(url), status });
    } else if (method === 'Network.loadingFinished' || method === 'Network.loadingFailed') {
      const entry = responses.get(requestId);
      const request = requests.get(requestId);
      responses.delete(requestId);
      requests.delete(requestId);
      if (entry && method === 'Network.loadingFinished') {
        entry.method = request?.method ?? null;
        const task = record(requestId, entry, request?.postData);
        pending.add(task);
        task.catch(() => log(`site capture (${key}): skipped a response that could not be processed`))
          .finally(() => pending.delete(task));
      }
    }
  }

  const detach = () => {
    if (devtools.isAttached()) devtools.detach();
  };
  w.webContents.on('will-prevent-unload', event => event.preventDefault());
  w.on('close', detach);
  const closed = new Promise(resolve => w.once('closed', resolve));
  try {
    // Network.enable never resolves on a window that has no page yet, which left the
    // window blank. Load an empty page first so the debugger has a renderer to talk to.
    await w.loadURL('about:blank');
    if (w.isDestroyed()) return { file: null, count: 0, bytes: 0 };
    devtools.attach('1.3');
    devtools.on('message', onMessage);
    await devtools.sendCommand('Network.enable', {
      maxPostDataSize: MAX_BODY, maxResourceBufferSize: MAX_BODY, maxTotalBufferSize: MAX_TOTAL,
    });
    if (!w.isDestroyed()) {
      log(`site capture (${key}): recording started`);
      w.loadURL(site.start).catch(error => {
        if (!w.isDestroyed() && error.code !== 'ERR_ABORTED') log(`site capture (${key}): load failed (${error.code})`);
      });
    }
    await closed;
  } catch (error) {
    if (!w.isDestroyed()) {
      detach();
      w.destroy();
      throw error;
    }
  } finally {
    devtools.removeListener('message', onMessage);
  }

  await Promise.allSettled(pending);
  log(`site capture (${key}): recorded ${entries.length} responses`);
  if (!entries.length) return { file: null, count: 0, bytes: 0 };
  const now = new Date();
  const file = path.join(dir, captureFilename(key, now));
  const header = JSON.stringify({ site: key, label: site.label, capturedAt: now.toISOString(), startUrl: site.start }, null, 2);
  const json = `${header.slice(0, -2)},\n  "entries": [\n${entries.join(',\n')}\n  ]\n}`;
  await fs.mkdir(dir, { recursive: true });
  await fs.writeFile(file, json, { flag: 'wx' });
  return { file, count: entries.length, bytes: Buffer.byteLength(json) };
}

async function signOutSite(key) {
  const name = partition(key);
  const { session } = require('electron');
  await session.fromPartition(name).clearStorageData();
}

module.exports = {
  SITES, captureSite, signOutSite, matchesHost, allowedPopupHost, isAuthPath, keepResponse,
  redact, redactUrl, sanitizeText, stamp, captureFilename,
};
