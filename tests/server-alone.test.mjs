// Someone alone in a room: the time counted is up to the page being closed, not
// up to the room closing after the grace time, and a reload is not leaving.
// node tests/server-alone.test.mjs
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
import WS from 'ws';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-alone-'));
const PORT = 3997;
// The room waits 6 s for a closed page to come back (10 minutes on the real site).
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: String(PORT), STATS_FILE: path.join(dir, 'stats.json'), STATS_SAVE_MS: '500', STATS_KEY: 'testkey', GRACE_ALONE_MS: '6000' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const say = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
const UA = { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' } };
function client(q) {
  const ws = new WS(`ws://localhost:${PORT}/?${new URLSearchParams(q)}`, UA);
  return new Promise((r) => ws.on('open', () => r(ws)));
}
await sleep(1200);

// A: alone 2 s with a seat (so the room waits for the page to come back), then gone for good.
// Counted to the page closing: under 5 s. Counted to the room closing it would be 8 s.
const seatA = 'a'.repeat(32);
const A = await client({ p: '1'.repeat(32), k: seatA });
await sleep(2000); A.close();
// B: alone 1 s, reload (back within the grace time), 2 more seconds, then gone.
// One visit of about 3 s, not two, and not timed to the room closing.
const seatB = 'b'.repeat(32);
const B1 = await client({ p: '2'.repeat(32), k: seatB });
await sleep(1000); B1.close(); await sleep(500);
const B2 = await client({ p: '2'.repeat(32), k: seatB });
await sleep(1500); B2.send(JSON.stringify({ type: 'touched' })); await sleep(500); B2.close();
await sleep(8000); // both rooms close (6 s grace) and the stats are saved

const json = await (await fetch(`http://localhost:${PORT}/stats?key=testkey&format=json`, UA)).json();
const pl = Object.values(json.days).at(-1).play || {};
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
say('closed for good after 2 s alone: counted under 5 s, not to the room closing', pl.alone_leftUntouched?.['<5 s'] === 1 && sum(pl.alone_leftUntouched) === 1, JSON.stringify(pl.alone_leftUntouched));
say('a reload is one visit; a key pressed after it still counts', pl.alone_left?.['<5 s'] === 1 && sum(pl.alone_left) === 1, JSON.stringify(pl.alone_left));
srv.kill();
const errs = log.split('\n').filter((l) => / ERR |uncaught|stats: /i.test(l));
say('no server errors', errs.length === 0, errs[0] || '');
await sleep(300);
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
