const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { ensureGeometry } = require('../src/lib/geometry');

test('existing geometry pack checks for missing Cobblestone but skips installed and unsupported maps', async t => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'geometry-'));
  t.after(() => fs.rmSync(dir, { recursive: true }));
  fs.writeFileSync(path.join(dir, 'manifest.json'), '{}');
  fs.writeFileSync(path.join(dir, 'de_nuke.mesh'), 'installed');
  const calls = [];
  const fetch = async url => {
    calls.push(url);
    if (url === 'geometry.zip') return { ok: false, status: 503 };
    return { json: async () => url === 'manifest.json' ? { maps: ['de_cbble'] } :
      { assets: ['geometry.zip', 'manifest.json'].map(name => ({ name, browser_download_url: name })) } };
  };
  const ensure = map => ensureGeometry(dir, fetch, undefined, map);
  await ensure('de_nuke');
  assert.equal(calls.length, 0);
  await ensure('unknown');
  assert.equal(calls.length, 2);
  await assert.rejects(ensure('de_cbble'), /503/);
  assert.equal(calls.at(-1), 'geometry.zip');
  assert.equal(fs.readFileSync(path.join(dir, 'de_nuke.mesh'), 'utf8'), 'installed');
});
