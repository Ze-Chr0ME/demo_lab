const { test } = require('node:test');
const assert = require('node:assert/strict');
const { EventEmitter } = require('node:events');
const fs = require('node:fs/promises');
const os = require('node:os');
const path = require('node:path');
const {
  SITES, captureSite, matchesHost, allowedPopupHost, isAuthPath, keepResponse,
  redact, redactUrl, sanitizeText, stamp, captureFilename,
} = require('../src/lib/siteCapture');

const jwt = 'eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxMiJ9.mock-signature';
const opaque = 'ABC0123456789xyz_ABC0123456789xyz';
const letterOnly = 'aBcDeFgHiJkLmNoPqRsT'.repeat(2);
const privateKeys = [
  'Authorization', 'sessionId', 'tokenValue', 'x-api-key', 'refresh_token',
  'user_session_id', 'user_access_token_value', 'x-api-key-value', 'xApiKeyValue',
  'account.access.key.value', 'user XSRF header', 'xAPIKeyValue',
];

test('matches a marketplace host and its subdomains', () => {
  const { hosts } = SITES.csfloat;
  assert.equal(matchesHost('csfloat.com', hosts), true);
  assert.equal(matchesHost('api.v2.csfloat.com', hosts), true);
  assert.equal(matchesHost('evilcsfloat.com', hosts), false);
  assert.equal(matchesHost('csfloat.com.example.org', hosts), false);
});

test('allows popup navigation only to the selected marketplace and Steam domains', () => {
  const allowed = host => allowedPopupHost(host, SITES.csfloat);
  for (const host of ['csfloat.com', 'API.CSFLOAT.COM', 'steamcommunity.com', 'store.steampowered.com']) {
    assert.equal(allowed(host), true, host);
  }
  for (const host of ['skinport.com', 'evilsteamcommunity.com', 'csfloat.com.example.org', 'example.org', '']) {
    assert.equal(allowed(host), false, host);
  }
});

test('identifies sign-in, session and challenge paths', () => {
  const paths = ['login', 'logout', 'auth', 'OAuth', 'openid', 'token', 'session', 'captcha', 'recaptcha', 'challenge', 'cdn-cgi'];
  for (const endpoint of paths) assert.equal(isAuthPath(`/api/${endpoint}/status`), true, endpoint);
  assert.equal(isAuthPath('/api/%6cogin'), true);
  assert.equal(isAuthPath('/api/trade-history'), false);
});

test('keeps JSON responses from eligible marketplace paths', () => {
  const keep = (url, mimeType) => keepResponse({ url, mimeType }, SITES.csfloat);
  assert.equal(keep('https://api.csfloat.com/trades', 'application/graphql-response+json'), true);
  assert.equal(keep('https://csfloat.com/history.json?page=2', 'text/plain'), true);
  assert.equal(keep('https://csfloat.com/history.png', 'image/png'), false);
  assert.equal(keep('https://example.net/trades', 'application/json'), false);
  assert.equal(keep('https://csfloat.com/auth/login.json', 'application/json'), false);
  assert.equal(keep('invalid', 'application/json'), false);
});

test('redacts private keys recursively and preserves trading data', () => {
  const trading = {
    description: 'Case', tip: 5, shipping: 0, steamid: '76561198000000000',
    price: 10, item: 'Case', tradeup: true, signed: true, ipo: false,
  };
  const input = {
    accessToken: 'secret', client_ip: '192.0.2.1', serverIP: '192.0.2.2', ipAddress: '192.0.2.3',
    trades: [{ ...trading, email: 'user@example.net', details: { password: 'secret', shippingAddress: 'private' } }],
  };
  const result = redact(input);
  assert.deepEqual(result, {
    accessToken: '[redacted]', client_ip: '[redacted]', serverIP: '[redacted]', ipAddress: '[redacted]',
    trades: [{ ...trading, email: '[redacted]', details: { password: '[redacted]', shippingAddress: '[redacted]' } }],
  });
  assert.notStrictEqual(result.trades, input.trades);
  assert.equal(input.trades[0].details.password, 'secret');
});

test('redacts sensitive key components in objects, query parameters, and fragment parameters', () => {
  const fields = Object.fromEntries(privateKeys.map(key => [key, 'short-value']));
  const expected = Object.fromEntries(privateKeys.map(key => [key, '[redacted]']));
  assert.deepEqual(redact(fields), expected);
  const params = new URLSearchParams(fields);
  const url = new URL(redactUrl(`https://csfloat.com/history?${params}#${params}`));
  assert.deepEqual(Object.fromEntries(url.searchParams), expected);
  assert.deepEqual(Object.fromEntries(new URLSearchParams(url.hash.slice(1))), expected);
});

test('redacts credential-shaped values and preserves ordinary trade values and image URLs', () => {
  const image = `https://cdn.example.net/${opaque}.png?size=large`;
  const trading = {
    tradeId: '4c71bea2-0dcd-4bb0-9db0-5efcbc655416',
    itemId: '7c4a8d09ca3762af61e59520943dc264',
    listingId: '507f1f77bcf86cd799439011',
    offerId: '7c4a8d09ca3762af61e59520943dc26432d0d537',
    steamid: '76561198000000000', t: '2026-01-02T03:04:05.678Z',
    assetId: '45873210987', price: 42, float: 0.1523, item: 'AK-47 | Redline (Field-Tested)', image,
  };
  assert.deepEqual(redact({ data: [{ value: jwt }, 'Bearer short-credential', opaque, letterOnly, 'abcd'.repeat(16), trading] }), {
    data: [{ value: '[redacted]' }, '[redacted]', '[redacted]', '[redacted]', '[redacted]', trading],
  });
  const url = new URL(redact({ image: `${image}&value=${jwt}&secret=short` }).image);
  assert.equal(url.pathname, `/${opaque}.png`);
  assert.deepEqual(Object.fromEntries(url.searchParams), { size: 'large', value: '[redacted]', secret: '[redacted]' });
});

test('redacts credentials embedded in text and URL parameter values', () => {
  const link = 'https://x.com/a?access_token=s#id_token=t';
  const safeLink = 'https://x.com/a?access_token=%5Bredacted%5D#id_token=%5Bredacted%5D';
  const text = `note: Bearer abc.def, jwt=${jwt}, opaque ${letterOnly}, see ${link}`;
  const safeText = `note: [redacted], jwt=[redacted], opaque [redacted], see ${safeLink}`;
  assert.equal(redact({ note: text }).note, safeText);
  const params = new URLSearchParams({ note: text });
  const url = new URL(redactUrl(`https://cs.money/history?${params}#${params}`));
  assert.equal(url.searchParams.get('note'), safeText);
  assert.equal(new URLSearchParams(url.hash.slice(1)).get('note'), safeText);
  assert.equal(redactUrl('https://x.com/a#access_token=short-secret'),
    'https://x.com/a#access_token=%5Bredacted%5D');
});

test('redacts private URL parameters while preserving repeated keys and trade filters', () => {
  const url = new URL(redactUrl('https://cs.money/history?token=a&tip=1&token=b&client_ip=192.0.2.1&page=2'));
  assert.equal(url.pathname, '/history');
  assert.deepEqual(url.searchParams.getAll('token'), ['[redacted]', '[redacted]']);
  assert.equal(url.searchParams.get('client_ip'), '[redacted]');
  assert.equal(url.searchParams.get('tip'), '1');
  assert.equal(url.searchParams.get('page'), '2');
});

test('formats capture filenames with a UTC timestamp', () => {
  const now = new Date('2026-01-02T03:04:05.678Z');
  assert.equal(stamp(now), '20260102-030405');
  const file = captureFilename('csfloat', now);
  assert.match(file, /^csfloat-20260102-030405-[\da-f-]+\.json$/);
  assert.notEqual(captureFilename('csfloat', now), file);
});

test('sanitizes malformed JSON and other text before keeping at most 200 KB', () => {
  const input = String.raw`{"Authorization" : "short \"secret\"", "sess\u0069onId": "private", "data": "${jwt}", "item": "Red Case",}`;
  assert.equal(sanitizeText(input),
    String.raw`{"Authorization": "[redacted]", "sess\u0069onId": "[redacted]", "data": "[redacted]", "item": "Red Case",}`);
  assert.equal(sanitizeText(`invalid: Bearer abc; ${opaque}`), 'invalid: [redacted]; [redacted]');
  assert.equal(sanitizeText(`note: Bearer abc.def==, ${letterOnly}==`), 'note: [redacted], [redacted]');
  assert.equal(sanitizeText('x-api-key-value=s&user.session.id=t&item=Case'),
    'x-api-key-value=[redacted]&user.session.id=[redacted]&item=Case');
  const ids = 'tradeId=4c71bea2-0dcd-4bb0-9db0-5efcbc655416&itemId=7c4a8d09ca3762af61e59520943dc264';
  assert.equal(sanitizeText(ids), ids);
  assert.equal(sanitizeText('note: Bearer abc.def, see https://x.com/a?access_token=s#id_token=t'),
    'note: [redacted], see https://x.com/a?access_token=%5Bredacted%5D#id_token=%5Bredacted%5D');
  assert.equal(sanitizeText('{"password": "incomplete'), '[omitted]');
  assert.equal(sanitizeText("{'refresh_token': 'short'}"), '[omitted]');
  assert.equal(sanitizeText(`{"${opaque}Token": ["short"]`), '[omitted]');
  const image = `https://cdn.example.net/${opaque}.png?sessionId=short`;
  assert.equal(sanitizeText(`image: ${image}`), `image: ${redactUrl(image)}`);
  const prefix = 'trade: ';
  const clipped = sanitizeText(prefix + '🪙'.repeat(60 * 1024));
  assert.ok(Buffer.byteLength(clipped) <= 200 * 1024);
  assert.match(clipped, /^trade: (?:🪙)+$/u);
});

test('deduplicates captures, guards window navigation, and saves sanitized network data', async t => {
  const windows = [];
  function makeContents() {
    return Object.assign(new EventEmitter(), {
      setWindowOpenHandler(handler) { this.open = handler; },
    });
  }
  class BrowserWindow extends EventEmitter {
    constructor() {
      super();
      this.webContents = makeContents();
      this.webContents.debugger = Object.assign(new EventEmitter(), {
        attach() {},
        isAttached: () => false,
        async sendCommand(command) {
          if (command === 'Network.getResponseBody') return { body: `{"data":"${jwt}",}` };
        },
      });
      this.focus = t.mock.fn();
      windows.push(this);
    }

    isDestroyed() { return this.destroyed === true; }
    async loadURL() {}
    close() {
      this.emit('close');
      this.destroyed = true;
      this.emit('closed');
    }
  }

  const electronPath = require.resolve('electron');
  const original = require.cache[electronPath];
  require.cache[electronPath] = { exports: { BrowserWindow } };
  t.after(() => {
    if (original) require.cache[electronPath] = original;
    else delete require.cache[electronPath];
  });

  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'site-capture-test-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const log = t.mock.fn();
  const capture = captureSite('csfloat', { dir, log });
  assert.strictEqual(captureSite('csfloat'), capture);
  const [main] = windows;
  assert.equal(windows.length, 1);
  assert.equal(main.focus.mock.callCount(), 1);

  const other = captureSite('skinport', { dir });
  assert.notStrictEqual(other, capture);
  windows[1].close();
  await other;

  const mainContents = main.webContents;
  assert.equal(mainContents.open({ url: 'https://steamcommunity.com/openid/login' }).action, 'allow');
  const popup = makeContents();
  mainContents.emit('did-create-window', { webContents: popup });
  assert.equal(popup.open({ url: 'https://steamcommunity.com.example.org' }).action, 'deny');
  for (const contents of [mainContents, popup]) {
    for (const event of ['will-navigate', 'will-redirect']) {
      const navigate = url => {
        const preventDefault = t.mock.fn();
        contents.emit(event, { url, isMainFrame: true, preventDefault });
        return preventDefault.mock.callCount();
      };
      assert.equal(navigate('https://store.steampowered.com/'), 0);
      assert.equal(navigate('https://example.org/'), 1);
    }
  }
  assert.ok(log.mock.calls.some(call => call.arguments[0].includes('blocked navigation to example.org')));

  const url = `https://csfloat.com/trades?value=${jwt}`;
  const send = (method, params) => mainContents.debugger.emit('message', {}, method, { requestId: '1', ...params });
  send('Network.requestWillBeSent', { request: { url, method: 'POST', postData: JSON.stringify({ tokenValue: 'short', data: jwt }) } });
  send('Network.responseReceived', { response: { url, status: 200, mimeType: 'application/json' } });
  send('Network.loadingFinished', {});
  main.close();
  const { file, count } = await capture;
  assert.equal(count, 1);
  const { entries: [entry] } = JSON.parse(await fs.readFile(file, 'utf8'));
  assert.equal(new URL(entry.url).searchParams.get('value'), '[redacted]');
  assert.deepEqual(entry.request, { tokenValue: '[redacted]', data: '[redacted]' });
  assert.equal(entry.body, '{"data":"[redacted]",}');

  const next = captureSite('csfloat', { dir });
  assert.notStrictEqual(next, capture);
  assert.equal(windows.length, 3);
  windows[2].close();
  await next;
});
