const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { spawnSync } = require('node:child_process');

test('version synchronization uses src metadata independently of the working directory', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'locknote-source-layout-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, 'scripts'));
  fs.mkdirSync(path.join(root, 'src'));
  fs.copyFileSync(path.join(__dirname, '../scripts/sync-version.cjs'), path.join(root, 'scripts/sync-version.cjs'));
  fs.writeFileSync(path.join(root, 'src/VERSION'), 'v0.1.3\n');
  const config = { name: 'locknote-ai', info: { productName: 'Locknote AI', productVersion: '0.1.0' } };
  fs.writeFileSync(path.join(root, 'src/wails.json'), JSON.stringify(config));
  const result = spawnSync(process.execPath, [path.join(root, 'scripts/sync-version.cjs')], {
    cwd: os.tmpdir(), encoding: 'utf8',
  });
  assert.equal(result.status, 0, result.stderr);
  const updated = JSON.parse(fs.readFileSync(path.join(root, 'src/wails.json'), 'utf8'));
  assert.equal(updated.info.productVersion, '0.1.3');
  assert.equal(updated.info.productName, config.info.productName);
  assert.equal(updated.name, config.name);
  assert.equal(fs.existsSync(path.join(root, 'VERSION')), false);
});
