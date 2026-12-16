// Real-browser play test. Opens the real game page in a real (headless) browser,
// presses real keys, and reads the piece off the drawn board, at different pings.
//
//   node tests/real.mjs [secondsPerMode=25]
//
// What is measured, all from what a player would see:
//   - key -> screen: ms from a Left/Right key press until the piece is drawn in
//     its new column
//   - landing: the columns the piece was drawn in when Space was pressed, against
//     the columns the server then locked it in
//   - reconnect: seconds from a cut connection until the game runs again
//   - anything that breaks: page errors, a game that stops moving, a lost room
//
// Lag is added by a small proxy between the browser and a local copy of the
// server, so the page itself is untouched. Nothing here talks to the live site.

import { spawn } from 'child_process';
import fs from 'fs';
import http from 'http';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WS, { WebSocketServer } from 'ws';

const SECONDS_PER_MODE = Number(process.argv[2]) || 25;
const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const SERVER_PORT = 3990, CDP_PORT = 9333;
const MODES = process.env.MODES ? process.env.MODES.split(',') : ['shared', 'split', 'garbage', 'architect', 'relay', 'duo'];
const MODE_BTN = { shared: 'modeShared', split: 'modeSplit', garbage: 'modeGarbage', architect: 'modeArchitect', relay: 'modeRelay', duo: 'modeDuo' };
// [host ping, guest ping] in ms, round trip
const ROOMS = (process.env.ROOMS ? JSON.parse(process.env.ROOMS) : [[0, 0], [60, 60], [150, 150], [300, 300], [600, 600], [30, 300]]);
const BATCH = 1; // one room (2 pages) at a time: a third and fourth window stop being drawn at full speed
// LIVE=https://twoplayertetris.com plays on the real site (no lag proxy, no cut connection: use MODES without shared).
const LIVE = process.env.LIVE || '';
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);

const problems = {};
function problem(kind, detail) {
  const p = (problems[kind] ??= { count: 0, samples: [] });
  p.count++;
  if (p.samples.length < 4) p.samples.push(detail);
}

// ---- local server -----------------------------------------------------------------
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-real-'));
const srv = spawn(process.execPath, ['server.js'], {
  cwd: repo, env: { ...process.env, PORT: String(SERVER_PORT), STATS_FILE: path.join(tmp, 'stats.json'), STATS_KEY: 'realtest' }, stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
srv.stdout.on('data', (d) => { serverLog += d; });
srv.stderr.on('data', (d) => { serverLog += d; });

// ---- lag proxy: one port per ping ---------------------------------------------------
const proxies = new Map(); // ping -> { port, conns: Map<seat, clientSocket> }
const rate = { up: 0, down: 0, types: {} };
if (process.env.DEBUG_RATE) setInterval(() => { console.error(`5s: page->server ${rate.up}, server->page ${rate.down}`, JSON.stringify(rate.types)); rate.up = 0; rate.down = 0; rate.types = {}; }, 5000);
function startProxy(ping, port) {
  const oneWay = ping / 2;
  const conns = new Map();
  const server = http.createServer((req, res) => {
    const up = http.request({ host: '127.0.0.1', port: SERVER_PORT, path: req.url, method: req.method, headers: req.headers }, (r) => {
      res.writeHead(r.statusCode, r.headers); r.pipe(res);
    });
    up.on('error', () => { res.statusCode = 502; res.end(); });
    req.pipe(up);
  });
  const wss = new WebSocketServer({ noServer: true });
  server.on('upgrade', (req, socket, head) => {
    wss.handleUpgrade(req, socket, head, (client) => {
      const seat = new URL(req.url, 'http://x').searchParams.get('k') || `anon${Math.random()}`;
      conns.set(seat, client);
      const upstream = new WS(`ws://127.0.0.1:${SERVER_PORT}${req.url}`, { headers: { 'User-Agent': req.headers['user-agent'] || 'Mozilla/5.0' } });
      // ordered delay in each direction, with up to 20% jitter
      const lane = () => { let at = 0; return (fn) => { if (!oneWay) return fn(); at = Math.max(at, Date.now() + oneWay + rnd(Math.max(1, oneWay * 0.2))); setTimeout(fn, at - Date.now()); }; };
      const toServer = lane(), toClient = lane();
      const early = [];
      client.on('message', (d) => { rate.up++; try { const t = JSON.parse(d).type; rate.types[t] = (rate.types[t] || 0) + 1; } catch {} });
      upstream.on('message', () => { rate.down++; });
      client.on('message', (d, bin) => { const send = () => { if (upstream.readyState === 1) upstream.send(d, { binary: bin }); }; if (upstream.readyState === 0) early.push(send); else toServer(send); });
      upstream.on('open', () => { for (const s of early) toServer(s); });
      upstream.on('message', (d, bin) => toClient(() => { if (client.readyState === 1) client.send(d, { binary: bin }); }));
      upstream.on('close', (code) => toClient(() => { try { client.close(code >= 4000 ? code : 1000); } catch {} }));
      upstream.on('error', () => {});
      client.on('close', () => { if (conns.get(seat) === client) conns.delete(seat); try { upstream.close(); } catch {} });
      client.on('error', () => {});
    });
  });
  server.listen(port);
  proxies.set(ping, { port, conns, server });
}
[...new Set(ROOMS.flat())].forEach((ping, i) => startProxy(ping, 3100 + i));
await sleep(1200);

// ---- browser, driven over the DevTools protocol ------------------------------------
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
if (!edge) { console.log('No Edge or Chrome found'); process.exit(1); }
// One browser per player, like two separate devices. (Two windows of one
// headless browser don't both get drawn at full speed.)
let nextPort = CDP_PORT;
const browsers = [];
async function launchBrowser() {
  const port = nextPort++;
  const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${path.join(tmp, `profile${port}`)}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions', '--disable-component-extensions-with-background-pages',
    '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-features=CalculateNativeWinOcclusion', '--window-size=520,900',
    // The meter reads the board's pixels every frame; with the canvas kept on the CPU that read is cheap.
    ...(process.env.GPU_CANVAS ? [] : ['--disable-accelerated-2d-canvas']),
    ...(process.env.EDGE_FLAGS ? process.env.EDGE_FLAGS.split(' ') : []), 'about:blank'], { stdio: 'ignore' });
  let wsUrl = null;
  for (let i = 0; i < 60 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await fetch(`http://127.0.0.1:${port}/json/version`)).json()).webSocketDebuggerUrl; } catch {} }
  if (!wsUrl) throw new Error('browser did not start');
  const sock = new WS(wsUrl, { perMessageDeflate: false });
  await new Promise((r) => sock.on('open', r));
  let nextId = 1; const waiting = new Map(); const b = { proc, sock, listener: null };
  sock.on('message', (d) => {
    const m = JSON.parse(d);
    if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (w) (m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)); return; }
    b.listener?.(m.method, m.params);
  });
  b.call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); sock.send(JSON.stringify({ id, method, params, sessionId })); });
  b.close = async () => { try { await b.call('Browser.close'); } catch {} await sleep(300); try { proc.kill(); } catch {} };
  browsers.push(b);
  return b;
}

// Runs in the page, only to measure: reads the board canvas each frame. The
// player's own piece is the only thing drawn with a white outline.
const METER = `(() => {
  const c = document.getElementById('board'), g = c.getContext('2d');
  const M = window.__m = { frames: 0, armed: 0, lat: [], miss: 0, last: null, jumps: 0, start: performance.now() };
  M.mine = () => {
    const d = g.getImageData(0, 0, 300, 600).data, cells = [];
    for (let r = 0; r < 20; r++) for (let x = 0; x < 10; x++) { const i = ((r * 30 + 1) * 300 + x * 30 + 1) * 4; if (d[i] > 235 && d[i + 1] > 235 && d[i + 2] > 235) cells.push([x, r]); }
    return cells;
  };
  addEventListener('keydown', (e) => { if (e.isTrusted && M.armed === 1 && (e.key === 'ArrowLeft' || e.key === 'ArrowRight')) { M.armed = 2; M.keyAt = performance.now(); } }, true);
  const tick = () => {
    M.frames++;
    const cells = window.__noRead ? [] : M.mine();
    if (cells.length) {
      const x = Math.min(...cells.map((a) => a[0])), y = Math.min(...cells.map((a) => a[1]));
      if (M.last && x !== M.last.x) {
        if (M.armed === 2) { M.lat.push(Math.round(performance.now() - M.keyAt)); M.armed = 0; }
        if (Math.abs(x - M.last.x) >= 3 && y - M.last.y < 3 && y - M.last.y > -3) M.jumps++;
      }
      M.last = { x, y };
    }
    if (M.armed === 2 && performance.now() - M.keyAt > (M.maxWait || 150)) { M.armed = 0; M.miss++; }
    requestAnimationFrame(tick);
  };
  requestAnimationFrame(tick);
})()`;

const KEYS = { ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, ' ': 32, c: 67, r: 82 };
const CODES = { ' ': 'Space', c: 'KeyC', r: 'KeyR' };

class Page {
  constructor(name, ping, room) { this.trace = []; this.traces = []; this.name = name; this.ping = ping; this.room = room; this.state = null; this.myId = null; this.slot = -1; this.pending = null; this.lastMove = Date.now(); this.pidSum = null; this.cut = false; this.stats = {}; }
  stat(mode) { return (this.stats[mode] ??= { dropsOk: 0, dropsWrong: 0, dropsSkipped: 0, dropsUnconfirmed: 0 }); }
  async open(url) {
    this.b = await launchBrowser();
    const call = this.b.call;
    const { targetInfos } = await call('Target.getTargets');
    const targetId = targetInfos.find((t) => t.type === 'page').targetId;
    const { sessionId } = await call('Target.attachToTarget', { targetId, flatten: true });
    this.s = sessionId; this.b.listener = (method, params) => this.onEvent(method, params);
    for (const d of ['Page', 'Runtime', 'Network', 'Log']) await call(`${d}.enable`, {}, sessionId);
    await call('Emulation.setFocusEmulationEnabled', { enabled: true }, sessionId);
    await call('Emulation.setDeviceMetricsOverride', { width: 520, height: 900, deviceScaleFactor: 1, mobile: false }, sessionId);
    // On the live site, mark the browser as internal so the visit is not counted in the stats.
    if (LIVE) await call('Network.setCookie', { name: 'tpt_internal', value: '1', domain: new URL(LIVE).hostname, path: '/', secure: true }, sessionId);
    await call('Page.navigate', { url }, sessionId);
    for (let i = 0; i < 50 && !this.myId; i++) await sleep(100);
    // Without this the headless browser slowly puts the page to sleep (timers and drawing drop to 1-2 a second).
    this.front = setInterval(() => { call('Page.bringToFront', {}, sessionId).catch(() => {}); }, 800);
    if (process.env.NO_READ) await this.eval('window.__noRead = true');
    await this.eval(METER);
  }
  async eval(expression) { const r = await this.b.call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, this.s); if (r.exceptionDetails) throw new Error(r.exceptionDetails.text); return r.result.value; }
  onEvent(method, p) {
    if (method === 'Network.webSocketFrameReceived') {
      let m; try { m = JSON.parse(p.response.payloadData); } catch { return; }
      // TRACE=1: keep a short history of what this page sent and what came back about its own piece.
      if (process.env.TRACE && m.type === 'state' && this.slot >= 0) {
        const own = m.players[m.mode === 'duo' ? 0 : this.slot];
        this.trace.push([Date.now(), 'in ', `pid ${own?.pid} seq ${own?.lastSeq} piece ${own?.piece ? `${own.piece.type} r${own.piece.rot} x${own.piece.x} y${own.piece.y}` : '-'}`]);
        if (this.trace.length > 120) this.trace.shift();
      }
      this.onServer(m);
    }
    else if (method === 'Network.webSocketFrameSent') {
      let m; try { m = JSON.parse(p.response.payloadData); } catch { return; }
      // Which piece the page actually dropped: if a new piece arrived between the test reading the
      // screen and the key reaching the page, the drop hit that new piece, not the one the test saw.
      if (m.type === 'drop' && this.pending && this.pending.droppedPid == null) this.pending.droppedPid = m.pid;
      if (!process.env.TRACE) return;
      if (m.type === 'rtt' || m.type === 'health') return;
      this.trace.push([Date.now(), 'out', m.type === 'piece' ? `piece ${m.piece.type} r${m.piece.rot} x${m.piece.x} y${m.piece.y} pid ${m.pid} seq ${m.seq}` : `${m.type} pid ${m.pid} seq ${m.seq}`]);
      if (this.trace.length > 120) this.trace.shift();
    }
    else if (method === 'Network.webSocketClosed') { if (!this.cut && !this.closing) problem('connection closed on its own', this.name); }
    else if (method === 'Runtime.exceptionThrown') problem('error in the page', `${this.name}: ${p.exceptionDetails?.exception?.description?.slice(0, 200) || p.exceptionDetails?.text}`);
    else if (method === 'Log.entryAdded' && p.entry.level === 'error' && !/WebSocket connection/.test(p.entry.text)) problem('error in the page console', `${this.name}: ${p.entry.text.slice(0, 200)}`);
    else if (method === 'Page.javascriptDialogOpening') this.b.call('Page.handleJavaScriptDialog', { accept: true }, this.s).catch(() => {});
  }
  // The frames the page itself received (after the lag): its view of the game.
  onServer(m) {
    if (m.type === 'welcome') { this.myId = m.id; this.slot = m.slot; if (this.cut) { this.cut = false; if (!m.resumed) problem('reconnect did not get the room back', this.name); } this.pending = null; return; }
    if (m.type !== 'state') return;
    const prev = this.state; this.state = m;
    { const own = m.players?.[m.mode === 'duo' ? 0 : this.slot]; if (own && own.pid !== this.ownPid) { this.ownPid = own.pid; this.ownPidAt = Date.now(); } }
    const sum = m.players.reduce((n, p) => n + p.pid, 0);
    if (sum !== this.pidSum || !m.running || m.paused) { this.pidSum = sum; this.lastMove = Date.now(); }
    const pd = this.pending;
    if (!pd) return;
    // A drop pressed just as the game paused is ignored by the server on purpose: not a landing to compare.
    if (m.paused) { this.stat(pd.mode).dropsSkipped++; this.pending = null; return; }
    // The mode changed before the drop could be compared (in Duo only slot 0 ever gets a new piece number).
    if (m.mode !== pd.mode) { this.stat(pd.mode).dropsSkipped++; this.pending = null; return; }
    const owner = m.players[pd.ownerSlot];
    if (!owner || owner.pid === pd.pid) return;
    this.pending = null;
    const st = this.stat(pd.mode);
    const comparable = m.mode === pd.mode && m.lines === pd.lines && m.nextGarbageAt === pd.garbageAt && m.architectLevel === pd.archLevel && m.architectResetAt === pd.resetAt && prev && !prev.paused;
    if (!comparable) { st.dropsSkipped++; return; }
    // A new piece that arrived while the test was reading the screen and pressing the key: the screen
    // still showed the previous one, and the key rightly dropped the new one. Not comparable.
    if (pd.mode !== 'duo' && pd.mode !== 'relay' && (pd.droppedPid != null && pd.droppedPid !== pd.pid || Math.abs((pd.pidAt || 0) - pd.at) < 200)) { st.dropsSkipped++; return; }
    const cols = new Set();
    let n = 0;
    for (let r = 0; r < 20; r++) for (let x = 0; x < 10; x++) if (m.board[r][x] === 100 + pd.ownerSlot && pd.board[r][x] !== 100 + pd.ownerSlot) { cols.add(x); n++; }
    if (n !== 4) { st.dropsSkipped++; return; }
    const landed = [...cols].sort((a, b) => a - b).join(',');
    if (landed === pd.cols) st.dropsOk++;
    else { st.dropsWrong++; if (process.env.TRACE) this.traces.push({ drawn: pd.cols, landed, keysAt: pd.at, keys: this.keyLog.filter((k) => k[0] > pd.at - 4000).map(([t, k]) => `${t - pd.at} ${k}`), log: this.trace.filter((x) => x[0] > pd.at - 4000).map(([t, d, x]) => `${t - pd.at} ${d} ${x}`) }); problem(`piece landed in other columns than drawn (${pd.mode})`, `${this.name} ping ${this.ping} ms: drawn in columns ${pd.cols}, landed in ${landed}`); }
  }
  async key(k, type) { await this.b.call('Input.dispatchKeyEvent', { type, key: k, code: CODES[k] || k, windowsVirtualKeyCode: KEYS[k], nativeVirtualKeyCode: KEYS[k] }, this.s); }
  async tap(k, ms = 35 + rnd(40)) { (this.keyLog ??= []).push([Date.now(), k]); if (this.keyLog.length > 80) this.keyLog.shift(); await this.key(k, 'rawKeyDown'); await sleep(ms); await this.key(k, 'keyUp'); }
  // A lone Left/Right tap with nothing else going on, timed in the page.
  async probe() {
    const st = this.state;
    if (st.mode === 'duo' && this.slot !== 0) return;          // only player 1 moves sideways in Duo
    if (st.mode === 'relay' && st.activeSlot !== this.slot) return;
    await sleep(120);
    // The page answers its own keys at once in every mode, so a piece that has not moved within
    // 150 ms was not moved by this key (it was against a wall, or the page was waiting for the
    // next piece). Those taps are counted as "no response", not timed against some later move.
    await this.eval(`__m.maxWait = 150; __m.armed = 1`);
    // Tap towards the side with more room, so a wall (or the Split divider) doesn't swallow the key.
    const cells = await this.eval('__m.mine()');
    const [lo, hi] = st.mode === 'split' ? (this.slot === 0 ? [0, 4] : [5, 9]) : [0, 9];
    const xs = cells.map((a) => a[0]);
    const roomLeft = xs.length ? Math.min(...xs) - lo : 1, roomRight = xs.length ? hi - Math.max(...xs) : 1;
    await this.tap(roomLeft > roomRight ? 'ArrowLeft' : roomRight > roomLeft ? 'ArrowRight' : (rnd(2) ? 'ArrowLeft' : 'ArrowRight'));
    await sleep(350 + this.ping);
    if (process.env.DEBUG_PROBE) console.error(this.name, await this.eval('JSON.stringify([__m.armed, __m.lat, __m.last, __m.mine().length])'), this.state?.mode, this.state?.running);
  }
  // Press Space and remember where the piece was drawn at that moment.
  async dropCheck() {
    const st = this.state;
    const mode = st.mode;
    const ownerSlot = mode === 'duo' ? 0 : this.slot;
    if (mode === 'duo' && this.slot !== 0) return;
    if (mode === 'relay' && st.activeSlot !== this.slot) return;
    await sleep(140); // let any earlier key finish
    const cells = await this.eval('__m.mine()');
    const now = this.state;
    if (cells.length !== 4 || !now?.running || now.paused || now.mode !== mode || this.pending) { await this.tap(' '); return; }
    this.pending = { mode, ownerSlot, pid: now.players[ownerSlot].pid, board: now.board, lines: now.lines, garbageAt: now.nextGarbageAt, archLevel: now.architectLevel, resetAt: now.architectResetAt,
      cols: [...new Set(cells.map((a) => a[0]))].sort((a, b) => a - b).join(','), at: Date.now(), pidAt: this.ownPidAt };
    await this.tap(' ');
  }
  async play(until) {
    while (Date.now() < until) {
      const st = this.state;
      if (!st) { await sleep(200); continue; }
      // Relay: my drop is confirmed for the test when my NEXT piece arrives, which only happens after the
      // partner has placed theirs. If the turn has passed to them, my drop did land: keep waiting (up to 30 s).
      const relayWaiting = this.pending && this.pending.mode === 'relay' && st.mode === 'relay' && st.activeSlot !== this.slot && Date.now() - this.pending.at < 30000;
      if (this.pending && !relayWaiting && Date.now() - this.pending.at > 6000 + this.ping * 3) { if (st.running && !st.paused) { this.stat(this.pending.mode).dropsUnconfirmed++; problem('drop never confirmed', `${this.name} ${this.pending.mode} ping ${this.ping}: my slot ${this.slot}, turn of slot ${st.activeSlot}, piece number then ${this.pending.pid} now ${st.players[this.pending.ownerSlot]?.pid}, mode now ${st.mode}, my piece ${JSON.stringify(st.players[this.pending.ownerSlot]?.piece)}, other piece ${JSON.stringify(st.players[1 - this.pending.ownerSlot]?.piece)}`); } this.pending = null; }
      if (st.gameOver) { await sleep(1700); await this.tap('r'); await sleep(400 + this.ping); continue; }
      if (!st.running || st.paused || this.cut) { await sleep(200); continue; }
      const r = rnd(100);
      const side = rnd(2) ? 'ArrowLeft' : 'ArrowRight';
      try {
        if (r < 14) await this.probe();
        else if (r < 36) await this.dropCheck();
        else if (r < 58) await this.tap(side);
        else if (r < 72) await this.tap(side, 220 + rnd(280));       // held: auto-repeat
        else if (r < 86) await this.tap('ArrowUp');
        else if (r < 95) await this.tap('ArrowDown', 150 + rnd(250)); // soft drop
        else await this.tap('c');
      } catch (err) { problem('could not drive the page', `${this.name}: ${err.message}`); await sleep(500); }
      await sleep(70 + rnd(150));
    }
  }
}

// ---- one room: two pages, all modes, one cut connection ----------------------------
const results = [];
const pages = [];
async function runRoom([hostPing, guestPing], idx) {
  const label = hostPing === guestPing ? `${hostPing} ms` : `${hostPing} / ${guestPing} ms`;
  const host = new Page(`room${idx}-host`, hostPing), guest = new Page(`room${idx}-guest`, guestPing);
  pages.push(host, guest);
  await host.open(LIVE ? `${LIVE}/` : `http://localhost:${proxies.get(hostPing).port}/`);
  const code = await host.eval(`document.getElementById('roomCode').textContent`);
  await guest.open(LIVE ? `${LIVE}/?room=${code}` : `http://localhost:${proxies.get(guestPing).port}/?room=${code}`);
  await sleep(1200 + hostPing + guestPing);
  const joinMsg = await guest.eval(`document.getElementById('roomMsg').textContent`);
  if (joinMsg) problem('message shown after joining by link', `${label}: "${joinMsg}"`);
  if (!host.state?.running) problem('game did not start after joining by link', label);
  const out = { ping: label, modes: {} };
  for (const mode of MODES) {
    await host.eval(`document.getElementById('${MODE_BTN[mode]}').click()`);
    await sleep(600 + hostPing + guestPing);
    if (host.state?.mode !== mode) problem('mode did not switch', `${label} ${mode}`);
    await host.eval('__m.lat.length = 0; __m.miss = 0; __m.jumps = 0; __m.frames = 0; __m.start = performance.now()');
    await guest.eval('__m.lat.length = 0; __m.miss = 0; __m.jumps = 0; __m.frames = 0; __m.start = performance.now()');
    const until = Date.now() + SECONDS_PER_MODE * 1000;
    const watch = setInterval(() => {
      for (const p of [host, guest]) if (p.state?.running && !p.state.paused && !p.cut && Date.now() - p.lastMove > 15000) { problem('game stopped moving for 15 s', `${p.name} ${mode} ping ${p.ping}`); p.lastMove = Date.now(); }
    }, 2000);
    let reconnect = null;
    const cutter = mode === 'shared' ? (async () => {
      await sleep(SECONDS_PER_MODE * 400);
      const seat = await host.eval(`sessionStorage.getItem('tptSeat')`);
      const sock = proxies.get(hostPing).conns.get(seat);
      if (!sock) return problem('could not find the connection to cut', label);
      host.cut = true; const t0 = Date.now();
      sock.terminate();
      for (let i = 0; i < 150 && (host.cut || !host.state?.running || host.state.paused); i++) await sleep(100);
      reconnect = host.cut ? null : (Date.now() - t0) / 1000;
      if (reconnect != null) { await sleep(300); const rm = await host.eval(`document.getElementById('roomMsg').textContent`); if (!/^Reconnected$/.test(rm)) problem('wrong message after reconnect', `${label}: "${rm}"`); }
      if (reconnect == null) problem('did not reconnect within 15 s', label);
    })() : null;
    await Promise.all([host.play(until), guest.play(until), cutter]);
    clearInterval(watch);
    const read = async (p) => p.eval(`({ lat: __m.lat, miss: __m.miss, jumps: __m.jumps, fps: Math.round(__m.frames / ((performance.now() - __m.start) / 1000)), status: document.getElementById('statusLine').textContent, vis: document.visibilityState + '/' + document.hasFocus() })`);
    const [h, g] = [await read(host), await read(guest)];
    const lat = [...h.lat, ...g.lat].sort((a, b) => a - b);
    const hs = host.stat(mode), gs = guest.stat(mode);
    out.modes[mode] = {
      keyToScreenMs: lat.length ? { samples: lat.length, median: lat[Math.floor(lat.length / 2)], worst: lat.at(-1) } : null,
      keyNoResponse: h.miss + g.miss,
      drops: { landedAsDrawn: hs.dropsOk + gs.dropsOk, landedElsewhere: hs.dropsWrong + gs.dropsWrong, notComparable: hs.dropsSkipped + gs.dropsSkipped, neverConfirmed: hs.dropsUnconfirmed + gs.dropsUnconfirmed },
      sidewaysJumps: h.jumps + g.jumps, fps: Math.min(h.fps, g.fps), fpsEach: [h.fps, g.fps], vis: [h.vis, g.vis], latEach: [h.lat, g.lat],
      ...(reconnect != null ? { reconnectSeconds: reconnect } : {}),
    };
    if (/Disconnected|opened in another tab/.test(h.status + g.status)) problem('page ended up disconnected', `${label} ${mode}: ${h.status} | ${g.status}`);
  }
  for (const p of [host, guest]) { p.closing = true; clearInterval(p.front); await p.b.close(); }
  results.push(out);
  if (process.env.PROGRESS) fs.appendFileSync(process.env.PROGRESS, JSON.stringify(out) + String.fromCharCode(10));
}

for (let i = 0; i < ROOMS.length; i += BATCH) {
  await Promise.all(ROOMS.slice(i, i + BATCH).map((r, j) => Promise.race([runRoom(r, i + j), sleep((SECONDS_PER_MODE * 6 + 120) * 1000).then(() => { throw new Error('room timed out'); })]).catch((err) => problem('test run failed', `${r}: ${err.message}`))));
}

let health = null;
if (!LIVE) { try { const day = Object.values((await (await fetch(`http://127.0.0.1:${SERVER_PORT}/stats?key=realtest&format=json`)).json()).days).at(-1); health = day.health; } catch (err) { problem('could not read the stats report', err.message); } }
const errLines = serverLog.split('\n').filter((l) => / ERR |uncaughtException|unhandledRejection|TypeError|RangeError/.test(l));
if (errLines.length) problem('errors in the server log', errLines[0].slice(0, 300));
for (const b of browsers) { try { b.proc.kill(); } catch {} }
srv.kill();
for (const p of proxies.values()) p.server.close();
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(JSON.stringify({ secondsPerMode: SECONDS_PER_MODE, results, problems, health, traces: process.env.TRACE ? pages.flatMap((p) => p.traces.map((t) => ({ page: p.name, ...t }))) : undefined }, null, 1));
process.exit(0);
