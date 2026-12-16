// Local co-op in a real browser: real key presses for both players, measured on
// the screen. node tests/local-browser.mjs
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket as WS } from 'ws';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const PORT = 3989, CDP = 9360;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-local-'));
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: String(PORT), STATS_FILE: path.join(tmp, 'stats.json'), STATS_KEY: 'localtest' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = ''; srv.stdout.on('data', (d) => { serverLog += d; }); srv.stderr.on('data', (d) => { serverLog += d; });
await sleep(1200);

const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-accelerated-2d-canvas', '--window-size=1100,950', 'about:blank'], { stdio: 'ignore' });
let wsUrl = null;
for (let i = 0; i < 60 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).webSocketDebuggerUrl; } catch {} }
const sock = new WS(wsUrl, { perMessageDeflate: false });
await new Promise((r) => sock.on('open', r));
let nextId = 1; const waiting = new Map(); const pageErrors = [];
sock.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (w) (m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)); return; }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  if (m.method === 'Page.javascriptDialogOpening') call('Page.handleJavaScriptDialog', { accept: true }, sid).catch(() => {});
});
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); sock.send(JSON.stringify({ id, method, params, sessionId })); });
const { targetInfos } = await call('Target.getTargets');
const { sessionId: sid } = await call('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page').targetId, flatten: true });
for (const d of ['Page', 'Runtime']) await call(`${d}.enable`, {}, sid);
await call('Emulation.setFocusEmulationEnabled', { enabled: true }, sid);
await call('Emulation.setDeviceMetricsOverride', { width: 1100, height: 950, deviceScaleFactor: 1, mobile: false }, sid);
await call('Page.navigate', { url: `http://localhost:${PORT}/` }, sid);
await sleep(1500);
const front = setInterval(() => call('Page.bringToFront', {}, sid).catch(() => {}), 800);
const ev = async (expression) => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; };
const VK = { KeyA: 65, KeyD: 68, KeyS: 83, KeyW: 87, Space: 32, KeyC: 67, KeyR: 82, Enter: 13, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, ShiftRight: 16, ShiftLeft: 16 };
const KEYNAME = { KeyA: 'a', KeyD: 'd', KeyS: 's', KeyW: 'w', Space: ' ', KeyC: 'c', KeyR: 'r', ShiftRight: 'Shift', ShiftLeft: 'Shift' };
const key = async (code, type) => call('Input.dispatchKeyEvent', { type, code, key: KEYNAME[code] || code, windowsVirtualKeyCode: VK[code], nativeVirtualKeyCode: VK[code] }, sid);
const tap = async (code, ms = 40) => { await key(code, 'rawKeyDown'); await sleep(ms); await key(code, 'keyUp'); };

// In the page: the falling pieces are the cells with a white outline; player 1's
// are blue-ish, player 2's red-ish. Locked cells have a dark outline.
await ev(`(() => {
  const c = document.getElementById('board'), g = c.getContext('2d');
  window.__look = () => {
    const d = g.getImageData(0, 0, 300, 600).data, out = { p: [[], []], locked: 0 };
    const px = (x, y) => { const i = (y * 300 + x) * 4; return [d[i], d[i + 1], d[i + 2]]; };
    for (let r = 0; r < 20; r++) for (let x = 0; x < 10; x++) {
      const [er, eg, eb] = px(x * 30 + 15, r * 30 + 1), [fr, fg, fb] = px(x * 30 + 15, r * 30 + 15); // top edge, clear of Split's divider line
      const filled = fr + fg + fb > 200;
      if (er > 235 && eg > 235 && eb > 235) out.p[fr > fb ? 1 : 0].push([x, r]);
      else if (filled) out.locked++;
    }
    return out;
  };
  // time from a real key press to the next frame where that player's piece has moved sideways
  window.__probe = (slot) => new Promise((resolve) => {
    const x0 = Math.min(...window.__look().p[slot].map((a) => a[0]));
    let t0 = 0;
    addEventListener('keydown', () => { t0 = performance.now(); }, { once: true, capture: true });
    const end = performance.now() + 600;
    const tick = () => {
      const cells = window.__look().p[slot];
      if (t0 && cells.length && Math.min(...cells.map((a) => a[0])) !== x0) return resolve(Math.round(performance.now() - t0));
      if (performance.now() > end) return resolve(null);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
})()`);
const look = () => ev('window.__look()');
const minX = (cells) => Math.min(...cells.map((a) => a[0]));
const text = (id) => ev(`document.getElementById('${id}').textContent`);
const isLocal = () => ev(`document.body.classList.contains('local-mode')`);
const click = (id) => ev(`document.getElementById('${id}').click()`);

// ---- start local co-op ----
await ev(`document.getElementById('localBtn').click()`);
await sleep(300);
let v = await look();
// (a long piece for player 1 reaches under player 2's at the start, hiding one cell: 3 is fine)
ok(v.p[0].length >= 3 && v.p[1].length === 4, 'SAME KEYBOARD: both players have a falling piece on screen', JSON.stringify(v.p.map((p) => p.length)));
ok(/Two players on this keyboard/.test(await text('statusLine')), 'status line explains the keys');
ok(await ev(`!document.getElementById('controlsLocal').hidden`), 'controls panel shows both key sets');

// ---- each key set moves only its own player, and fast ----
const lat = [[], []]; let crossed = 0, missed = 0;
for (let i = 0, done = 0; i < 80 && done < 24; i++) {
  const slot = done % 2;
  const before = await look();
  if (before.p[0].length !== 4 || before.p[1].length !== 4) { await tap('ArrowRight'); await tap('KeyA'); await sleep(80); continue; } // the two pieces overlap in mid-air (allowed): pull them apart
  const x = minX(before.p[slot]);
  const dir = x <= 1 ? 1 : x >= 6 ? -1 : (done % 4 < 2 ? -1 : 1);
  const code = slot === 0 ? (dir < 0 ? 'KeyA' : 'KeyD') : (dir < 0 ? 'ArrowLeft' : 'ArrowRight');
  const otherX = minX(before.p[1 - slot]);
  const probe = ev(`window.__probe(${slot})`);
  await sleep(30);
  await tap(code);
  const ms = await probe;
  const after = await look();
  if (ms == null) missed++; else lat[slot].push(ms);
  done++;
  if (after.p[1 - slot].length === 4 && before.p[1 - slot].length === 4 && minX(after.p[1 - slot]) !== otherX) crossed++;
  await sleep(60);
}
const med = (a) => a.slice().sort((x, y) => x - y)[Math.floor(a.length / 2)];
ok(lat[0].length >= 9 && lat[1].length >= 9, 'both key sets move their own piece', `P1 ${lat[0].length}/12, P2 ${lat[1].length}/12, no move seen ${missed}`);
ok(crossed === 0, "a player's keys never move the other player's piece", `crossed=${crossed}`);
ok(med(lat[0]) < 60 && med(lat[1]) < 60, 'key press to screen', `P1 median ${med(lat[0])} ms (worst ${Math.max(...lat[0])}), P2 median ${med(lat[1])} ms (worst ${Math.max(...lat[1])})`);

// ---- Space and Enter are game keys even when a button has keyboard focus ----
// (typed with their characters, the way a real keyboard sends them)
const typed = async (code, text) => { await call('Input.dispatchKeyEvent', { type: 'keyDown', code, key: text === ' ' ? ' ' : 'Enter', text, unmodifiedText: text, windowsVirtualKeyCode: VK[code], nativeVirtualKeyCode: VK[code] }, sid); await sleep(40); await key(code, 'keyUp'); };
const codeBefore = await text('roomCode');
await ev(`document.getElementById('onlineBtn').focus()`);
const f0 = (await look()).locked;
await typed('Space', ' '); await sleep(150); await typed('Enter', String.fromCharCode(13)); await sleep(250);
const f1 = (await look()).locked;
ok((await text('roomCode')) === codeBefore && (await isLocal()) && f1 - f0 === 8, 'with BACK TO ONLINE focused, Space and Enter still drop pieces and do not press it', `locked cells ${f0} -> ${f1}`);
await ev(`document.activeElement.blur()`);

// ---- hard drops lock 4 cells each; rotate and hold work ----
let b0 = (await look()).locked;
await tap('Space'); await sleep(120);
let b1 = (await look()).locked;
ok(b1 - b0 === 4, 'player 1 Space: piece lands and locks', `locked cells ${b0} -> ${b1}`);
await tap('Enter'); await sleep(120);
let b2 = (await look()).locked;
ok(b2 - b1 === 4, 'player 2 Enter: piece lands and locks', `locked cells ${b1} -> ${b2}`);
await tap('KeyC'); await sleep(120);
ok(await ev(`(() => { const d = document.getElementById('p1Hold').getContext('2d').getImageData(0, 0, 112, 80).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 250) n++; return n > 200; })()`), 'player 1 C: hold box shows a piece');
await tap('ShiftRight'); await sleep(120);
ok(await ev(`(() => { const d = document.getElementById('p2Hold').getContext('2d').getImageData(0, 0, 112, 80).data; let n = 0; for (let i = 0; i < d.length; i += 4) if (d[i] + d[i + 1] + d[i + 2] > 250) n++; return n > 200; })()`), 'player 2 right Shift: hold box shows a piece');

// ---- gravity ----
const g0 = await look(); await sleep(1500); const g1 = await look();
const topY = (v) => Math.min(...[...v.p[0], ...v.p[1]].map((a) => a[1]));
ok(g1.locked > g0.locked || topY(g1) > topY(g0), 'pieces fall on their own', `top row ${topY(g0)} -> ${topY(g1)}, locked ${g0.locked} -> ${g1.locked}`);

// ---- game over, restart guard, restart ----
for (let i = 0; i < 40 && !/Game over/.test(await text('statusLine')); i++) { await tap('Space', 20); await tap('Enter', 20); await sleep(30); }
ok(/Game over/.test(await text('statusLine')), 'stacking to the top ends the game');
await tap('Enter'); await sleep(200);
ok(/Game over/.test(await text('statusLine')), "Enter right after game over doesn't restart (it is also player 2's drop key)");
await sleep(1300); await tap('KeyR'); await sleep(300);
v = await look();
ok(!/Game over/.test(await text('statusLine')) && v.locked === 0 && v.p[0].length + v.p[1].length >= 4, 'R restarts with a clean board', `${await text('statusLine')} locked=${v.locked} pieces=${v.p.map((x) => x.length)}`);

// ---- Split: each stays in their half; other modes are refused ----
await ev(`document.getElementById('modeSplit').click()`); await sleep(300);
// (pieces may overlap in mid-air near the middle, so check one player at a time with the other moved away)
// (one cell can be hidden where the two pieces overlap in mid-air, so 3 visible cells is enough to judge)
const inHalf = (cells, slot) => cells.length >= 3 && cells.filter(([x]) => (slot === 0 ? x <= 4 : x >= 5)).length >= 2 && cells.every(([x]) => (slot === 0 ? x <= 6 : x >= 3));
for (let i = 0; i < 8; i++) await tap('ArrowRight', 20);
for (let i = 0; i < 12; i++) await tap('KeyD', 20);
await sleep(100);
const s1 = await look();
for (let i = 0; i < 12; i++) await tap('KeyA', 20);
for (let i = 0; i < 12; i++) await tap('ArrowLeft', 20);
await sleep(100);
const s2 = await look();
ok(inHalf(s1.p[0], 0) && inHalf(s2.p[1], 1), 'Split field: each player is stopped at the middle', `P1 pushed right: columns ${s1.p[0].map((a) => a[0])}; P2 pushed left: columns ${s2.p[1].map((a) => a[0])}`);
ok(/P1: LEFT HALF/.test(await text('modeBanner')), 'Split banner names both halves');

// ---- the other four modes work on one keyboard too ----
const one = (v) => [...v.p[0], ...v.p[1]];
await click('modeDuo'); await sleep(400);
v = await look();
ok(one(v).length === 4 && /P1: MOVE/.test(await text('modeBanner')), 'Duo: one shared piece, banner says who does what', await text('modeBanner'));
let dx = minX(one(v));
await tap('ArrowLeft'); await tap('ArrowRight'); await sleep(80);
ok(minX(one(await look())) === dx, "Duo: player 2's arrow keys do not move the piece");
await tap('KeyA'); await sleep(80);
ok(minX(one(await look())) === dx - 1, "Duo: player 1's A moves it");
const shapeOf = (v) => { const c = one(v); const mx = minX(c), my = Math.min(...c.map((a) => a[1])); return JSON.stringify(c.map(([x, y]) => [x - mx, y - my]).sort()); };
let turned = false;
for (let i = 0; i < 4 && !turned; i++) { const before = shapeOf(await look()); await tap('ArrowUp'); await sleep(80); turned = shapeOf(await look()) !== before; if (!turned) { await tap('Space'); await sleep(150); } } // an O piece looks the same turned: drop it and try the next
ok(turned, "Duo: player 2's Up rotates it");
const dl0 = (await look()).locked; await tap('Enter'); await sleep(120); const dl1 = (await look()).locked; await tap('Space'); await sleep(150); const dl2 = (await look()).locked;
ok(dl1 === dl0 && dl2 === dl0 + 4, 'Duo: only player 1 can hard-drop', `Enter ${dl0}->${dl1}, Space ${dl1}->${dl2}`);
ok(await ev(`!document.getElementById('controlsLocalDuo').hidden && document.getElementById('controlsLocalAll').hidden`), 'Duo: the controls panel shows the split keys');

await click('modeRelay'); await sleep(400);
v = await look();
ok(one(v).length === 4 && /PLAYER 1'S TURN/.test(await text('modeBanner')), 'Relay: one piece, player 1 starts', await text('modeBanner'));
dx = minX(one(v));
await tap('ArrowLeft'); await sleep(80);
ok(minX(one(await look())) === dx, "Relay: the waiting player's keys do nothing");
await tap('KeyD'); await sleep(80);
ok(minX(one(await look())) === dx + 1, 'Relay: the player whose turn it is moves the piece');
await tap('Space'); await sleep(200);
v = await look();
ok(/PLAYER 2'S TURN/.test(await text('modeBanner')) && v.p[1].length === 4 && v.p[0].length === 0, "Relay: after the drop it is player 2's turn, with a piece in their colour", await text('modeBanner'));
dx = minX(one(v));
await tap('KeyA'); await sleep(80); const stay = minX(one(await look()));
await tap('ArrowLeft'); await sleep(80);
ok(stay === dx && minX(one(await look())) === dx - 1, 'Relay: now only the arrow keys work');

await click('modeGarbage'); await sleep(400);
v = await look();
ok(v.p[0].length >= 3 && v.p[1].length === 4 && /NEXT GARBAGE IN \d+s/.test(await text('modeBanner')), 'Garbage Survival: both pieces and the countdown', await text('modeBanner'));

await click('modeArchitect'); await sleep(400);
v = await look();
ok(v.p[0].length >= 3 && v.p[1].length === 4 && /LEVEL 1/.test(await text('modeBanner')), 'Architect: both pieces and the first shape', await text('modeBanner'));
await click('modeSplit'); await sleep(400);

// ---- the game waits while the tab is hidden ----
const h0 = await look();
await ev(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => true }); document.dispatchEvent(new Event('visibilitychange')); })()`);
await sleep(1600);
const h1 = await look();
await ev(`(() => { Object.defineProperty(document, 'hidden', { configurable: true, get: () => false }); document.dispatchEvent(new Event('visibilitychange')); })()`);
await sleep(1600);
const h2 = await look();
const rowsOf = (v) => JSON.stringify([...v.p[0], ...v.p[1]].map((c) => c[1]).sort());
ok(rowsOf(h0) === rowsOf(h1) && (rowsOf(h2) !== rowsOf(h1) || h2.locked !== h1.locked), 'a hidden tab pauses the local game; it carries on when the tab is back');

// ---- back to online ----
await ev(`document.getElementById('onlineBtn').focus(); document.getElementById('onlineBtn').click()`); await sleep(400);
await typed('Enter', String.fromCharCode(13)); await sleep(300);
ok(!(await isLocal()), 'Enter after BACK TO ONLINE does not jump back into local co-op');
ok(/Share code/.test(await text('statusLine')) && !(await isLocal()), 'BACK TO ONLINE returns to the waiting room', await text('statusLine'));
v = await look();
ok(v.p[0].length + v.p[1].length === 0, 'no local pieces left on the board');
await tap('ArrowLeft'); await tap('Space'); await sleep(200);
ok(pageErrors.length === 0, 'no page errors', pageErrors.slice(0, 2).join(' | '));

// ---- a friend joins the online room while a local game is running ----
await ev(`document.getElementById('localBtn').click()`); await sleep(300);
const code = await text('roomCode');
const friend = new WS(`ws://localhost:${PORT}/`);
let friendState = null;
friend.on('message', (d) => { const m = JSON.parse(d); if (m.type === 'state') friendState = m; });
await new Promise((r) => friend.on('open', r));
friend.send(JSON.stringify({ type: 'join', code }));
await sleep(800);
ok(!(await isLocal()) && /Playing/.test(await text('statusLine')), 'friend joins by code during a local game: the page switches to the online game', await text('statusLine'));
ok(/friend joined/i.test(await text('roomMsg')), 'and says why', await text('roomMsg'));
const x0 = friendState?.players[0]?.piece?.x;
await tap('ArrowLeft'); await sleep(250);
ok(friendState?.running && friendState.players[0].piece.x === x0 - 1, 'arrow keys now move the online piece, and the server gets the move', `x ${x0} -> ${friendState?.players[0]?.piece?.x}`);

// ---- SAME KEYBOARD pressed while a friend is in the room ----
await ev(`document.getElementById('localBtn').click()`); // the confirm box is accepted automatically
await sleep(2500);
ok((await isLocal()) && /Two players on this keyboard/.test(await text('statusLine')), 'leaving an online game for the keyboard: stays in local co-op', await text('statusLine'));
ok(friendState && friendState.playerCount === 1 && !friendState.running, 'the friend is left in a waiting room, not with a frozen partner', `players=${friendState?.playerCount} running=${friendState?.running}`);
v = await look();
ok(v.p[0].length + v.p[1].length >= 4, 'local pieces are on screen again');

// ---- share picture after a local game over ----
for (let i = 0; i < 40 && !/Game over/.test(await text('statusLine')); i++) { await tap('Space', 20); await tap('Enter', 20); await sleep(30); }
const card = await ev(`new Promise((resolve) => {
  const orig = HTMLCanvasElement.prototype.toBlob;
  HTMLCanvasElement.prototype.toBlob = function (cb, t) { if (this.width === 1080 || this.width === 1200) resolve(this.toDataURL('image/png')); return orig.call(this, cb, t); };
  HTMLAnchorElement.prototype.click = function () {};
  navigator.share = undefined; navigator.canShare = undefined;
  const b = document.getElementById('shareResult'); b.hidden = false; b.click();
  setTimeout(() => resolve(''), 2000);
})`);
ok(card.length > 20000, 'SHARE RESULT makes a picture after a local game', `${Math.round(card.length / 1024)} KB`);
if (process.env.SHOT && card) fs.writeFileSync(process.env.SHOT.replace('.png', '-card.png'), Buffer.from(card.split(',')[1], 'base64'));
friend.close();
await click('onlineBtn'); await sleep(300);

// ---- stats ----
await sleep(300);
const day = Object.values((await (await fetch(`http://127.0.0.1:${PORT}/stats?key=localtest&format=json`)).json()).days).at(-1);
ok(day.modes?.localshared?.rounds >= 2 && day.modes?.localshared?.finished >= 1 && ['localsplit', 'localduo', 'localrelay', 'localgarbage', 'localarchitect'].every((m) => day.modes?.[m]?.rounds >= 1) && day.rounds === 1, 'stats count local rounds under their own names (the one online round is the friend joining)', JSON.stringify(day.modes));
const errLines = serverLog.split(String.fromCharCode(10)).filter((l) => / ERR |uncaughtException|TypeError|RangeError/.test(l));
ok(errLines.length === 0, 'no server errors', errLines[0] || '');

clearInterval(front);
try { await call('Browser.close'); } catch {}
await sleep(300); try { proc.kill(); } catch {} srv.kill();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
