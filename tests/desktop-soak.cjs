const assert = require('node:assert/strict');
const { spawn, execFileSync } = require('node:child_process');
const { mkdtempSync, readFileSync, realpathSync, rmSync } = require('node:fs');
const { createServer } = require('node:net');
const { once } = require('node:events');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { setTimeout: sleep } = require('node:timers/promises');

async function main() {
  const seconds = Number(process.argv[3] || 3600);
  assert.equal(process.platform, 'darwin');
  assert.ok(process.argv[2] && Number.isSafeInteger(seconds) && seconds >= 10, 'node tests/desktop-soak.cjs executable [seconds]');
  const executable = realpathSync(resolve(process.argv[2]));
  const listener = createServer().listen(0, '127.0.0.1');
  await once(listener, 'listening');
  const address = `127.0.0.1:${listener.address().port}`;
  await new Promise(resolve => listener.close(resolve));
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'locknote-soak-')));
  const started = Date.now();
  const child = spawn(executable, ['-data', root, '-addr', address, '-safe-plugins'], {
    stdio:'ignore', env:{...process.env, HOME:root, LOCKNOTE_MCP_HOME:root}
  });
  let exited = false;
  const stopped = new Promise(resolve => {
    child.once('error', () => { exited = true; resolve(); });
    child.once('exit', () => { exited = true; resolve(); });
  });
  const terminate = () => { if (!exited) child.kill('SIGTERM'); };
  process.once('SIGINT', terminate);
  process.once('SIGTERM', terminate);
  async function api(path, body) {
    assert.ok(!exited, 'desktop exited');
    const response = await fetch(`http://${address}/api/${path}`, {
      signal:AbortSignal.timeout(5000), redirect:'error', method:body ? 'POST' : 'GET',
      headers:{'Content-Type':'application/json'}, body:body && JSON.stringify(body)
    });
    assert.ok(response.ok, `HTTP ${response.status}`);
    return response.json();
  }
  try {
    for (;;) {
      assert.ok(!exited && Date.now() - started < 45000, 'desktop did not reach frontend.first.interactive');
      let trace = '';
      try { trace = readFileSync(join(root, 'startup.log'), 'utf8'); } catch (error) { if (error.code !== 'ENOENT') throw error; }
      if (trace.includes('frontend.first.interactive')) break;
      await sleep(200);
    }
    const interactiveMs = Date.now() - started;
    const until = Date.now() + seconds * 1000;
    const samples = [];
    while (Date.now() < until) {
      assert.equal(realpathSync((await api('system')).dbPath), join(root, 'locknote.db'));
      const title = `soak-${samples.length}`;
      const created = await api('notes', {title, content:'synthetic only', tags:['soak']});
      const page = await api(`notes?q=${title}&limit=10`);
      assert.ok(page.notes.some(note => note.id === created.id && note.tags.includes('soak')));
      const rssKiB = Number(execFileSync('ps', ['-o','rss=','-p',String(child.pid)], {encoding:'utf8'}).trim());
      assert.ok(rssKiB > 0);
      samples.push(rssKiB);
      await sleep(Math.min(5000, Math.max(0, until - Date.now())));
    }
    assert.ok(!exited);
    terminate();
    await Promise.race([stopped, sleep(5000, null, {ref:false})]);
    assert.ok(exited, 'desktop did not stop');
    execFileSync(executable, ['check-db','-data',root], {stdio:'ignore', timeout:60000});
    console.log(JSON.stringify({interactiveMs, seconds, samples:samples.length, firstKiB:samples[0], lastKiB:samples.at(-1), peakKiB:Math.max(...samples)}));
  } finally {
    terminate();
    if (!exited) await Promise.race([stopped, sleep(5000, null, {ref:false})]);
    if (exited) rmSync(root, {recursive:true, force:true});
    else console.error('Desktop still running; temporary data retained:', root);
  }
}

main().catch(error => { console.error(error.message); process.exitCode = 1; });
