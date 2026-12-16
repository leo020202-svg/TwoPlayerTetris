// Bot soak test: many pairs of bots play every mode at once on a local copy of
// the server, with random reconnects and mode switches, while a monitor checks
// every game state and the server log for anything that breaks.
//
//   node tests/soak.mjs [rooms=12] [seconds=180]
//
// Each room gets a different simulated ping (0 to ~800 ms round trip, with
// jitter, some rooms with one fast and one slow player).
//
// Bots in the browser-owned modes (shared, split, garbage, architect) follow the
// same rules as public/client.js, including predicting their own piece, so the
// monitor can catch the page and the server disagreeing about where a piece is.

import { spawn } from 'child_process';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { fileURLToPath } from 'url';
import WS from 'ws';
import { COLS, ROWS, pieceCells, collides } from '../public/shared.js';

const ROOMS = Number(process.argv[2]) || 12;
const SECONDS = Number(process.argv[3]) || 180;
const PORT = 3996;
const repo = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const MODES = ['shared', 'split', 'garbage', 'relay', 'duo', 'architect'];
const CLIENT_AUTH = new Set(['shared', 'split', 'garbage', 'architect']);
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const rnd = (n) => Math.floor(Math.random() * n);
const hex = () => Array.from({ length: 32 }, () => '0123456789abcdef'[rnd(16)]).join('');

// ---- what the monitor found ---------------------------------------------------
const problems = {};   // kind -> { count, samples: [] }
const counts = { states: 0, moves: 0, locks: 0, rounds: 0, gameOvers: 0, reconnects: 0, lostSeats: 0, modeSwitches: 0, syncChecks: 0 };
const perMode = {};
const checksByPing = {};
const driftByPing = {};
const locksByPing = {};
function problem(kind, detail) {
  const p = (problems[kind] ??= { count: 0, samples: [] });
  p.count++;
  if (p.samples.length < 4) p.samples.push(detail);
}

// ---- server -------------------------------------------------------------------
const statsFile = path.join(os.tmpdir(), `tpt-soak-${Date.now()}.json`);
const srv = spawn(process.execPath, ['server.js'], {
  cwd: repo,
  env: { ...process.env, PORT: String(PORT), STATS_FILE: statsFile, GRACE_PAIRED_MS: '2500', GRACE_ALONE_MS: '4000' },
  stdio: ['ignore', 'pipe', 'pipe'],
});
let serverLog = '';
let serverExited = null;
srv.stdout.on('data', (d) => { serverLog += d; });
srv.stderr.on('data', (d) => { serverLog += d; });
srv.on('exit', (code) => { serverExited = code; });
await sleep(1200);

// ---- piece rules, as in client.js ---------------------------------------------
const halfOf = (slot) => (slot === 0 ? [0, 4] : [5, COLS - 1]);
function blocked(st, slot, piece) {
  if (st.mode !== 'split') return collides(st.board, piece);
  const [lo, hi] = halfOf(slot);
  const cells = pieceCells(piece);
  let outside = 0;
  for (const [x, y] of cells) {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && st.board[y][x]) return true;
    if (x < lo || x > hi) outside++;
  }
  return outside * 2 > cells.length;
}
const moved = (st, slot, p, dx, dy) => { const n = { ...p, x: p.x + dx, y: p.y + dy }; return blocked(st, slot, n) ? null : n; };
function rotated(st, slot, p) {
  const n = { ...p, rot: (p.rot + 1) % 4 };
  for (const kx of [0, -1, 1, -2, 2]) { const t = { ...n, x: n.x + kx }; if (!blocked(st, slot, t)) return t; }
  return null;
}
function landed(st, slot, p) { for (;;) { const n = moved(st, slot, p, 0, 1); if (!n) return p; p = n; } }
const overlaps = (board, p) => pieceCells(p).some(([x, y]) => y >= 0 && y < ROWS && x >= 0 && x < COLS && board[y][x]);

// ---- state checks (every state message a bot receives) --------------------------
function checkState(bot, st) {
  counts.states++;
  const where = `${st.mode} room=${st.code}`;
  if (!Array.isArray(st.board) || st.board.length !== ROWS || st.board.some((r) => r.length !== COLS)) return problem('board has the wrong size', where);
  if (st.board.some((r) => r.some((v) => ![0, 8, 100, 101].includes(v)))) problem('board holds an unknown value', where);
  if (st.mode !== 'architect' && st.board.some((r) => r.every((v) => v))) problem('a full row was left on the board', where);
  if (st.mode !== 'architect' && st.level !== 1 + Math.floor(st.lines / 10)) problem('level does not match lines', `${where} level=${st.level} lines=${st.lines}`);
  if (st.mode === 'architect' && st.gameOver) problem('architect ended in game over', where);
  if (st.paused && !st.players.some((p) => p.away)) problem('paused with nobody away', where);
  if (st.running && !st.paused && st.players.some((p) => p.away)) problem('running while a player is away', where);
  if (st.running && st.players.length < 2) problem('running with one player', where);
  if (st.running && st.gameOver) problem('running and game over at once', where);
  for (const p of st.players) {
    if (!p.piece) continue;
    if (!(p.piece.rot >= 0 && p.piece.rot <= 3)) { problem('piece has a bad rotation', where); continue; }
    if (st.running && st.mode === 'relay' && p.slot !== st.activeSlot) problem('relay: waiting player has a piece', where);
    if (st.running && st.mode === 'duo' && p.slot !== 0) problem('duo: player 2 has its own piece', where);
    if (st.running && pieceCells(p.piece).some(([x, y]) => x < 0 || x >= COLS || y >= ROWS)) problem('piece outside the board', `${where} ${JSON.stringify(p.piece)}`);
    else if (st.running && overlaps(st.board, p.piece)) problem('piece inside locked blocks', `${where} ${JSON.stringify(p.piece)}`);
  }
  // Only while one round runs without a break (a restart or a rejoin starts from 0).
  if (!st.running || st.playerCount < 2) bot.lastScore = null;
  else {
    if (bot.lastScore != null && bot.lastRoundKey === roundKey(st) && st.score < bot.lastScore) problem('score went down mid-round', `${where} ${bot.lastScore} -> ${st.score}`);
    bot.lastScore = st.score; bot.lastRoundKey = roundKey(st);
  }
}
const roundKey = (st) => `${st.code}|${st.mode}`;

// ---- a bot --------------------------------------------------------------------
class Bot {
  constructor(name) {
    this.name = name; this.seat = hex(); this.ws = null; this.st = null; this.id = null; this.slot = -1; this.code = null;
    this.pred = null; this.pid = null; this.seq = 0; this.lastSent = 0; this.pendingDrop = false; this.dropTimer = null;
    this.partner = null; this.closedOnPurpose = false; this.lastGravity = 0; this.lastProgress = Date.now(); this.progressPid = null;
    this.stop = false; this.wasGameOver = false; this.host = false; this.everWelcomed = false;
  }
  // One-way delay with jitter; messages still arrive in the order they were sent.
  delayed(queueKey, fn) {
    const lat = this.lat || 0;
    if (!lat) return fn();
    const at = Math.max(this[queueKey] || 0, Date.now() + lat + rnd(Math.max(1, Math.round(lat * 0.4))));
    this[queueKey] = at;
    setTimeout(fn, at - Date.now());
  }
  raw(ws, text) { this.delayed('outAt', () => { if (ws.readyState === 1) ws.send(text); }); }
  connect() {
    const ws = new WS(`ws://localhost:${PORT}/?k=${this.seat}`, { headers: { 'User-Agent': 'Mozilla/5.0 soak-bot' } });
    this.ws = ws;
    ws.on('message', (d) => { const m = JSON.parse(d); this.delayed('inAt', () => { if (this.ws === ws) this.onMessage(m); }); });
    ws.on('close', (code) => {
      if (this.ws !== ws || this.stop) return;
      if (!this.closedOnPurpose) problem('server closed a connection by itself', `${this.name} code=${code}`);
    });
    ws.on('error', () => {});
  }
  send(obj) {
    if (this.ws?.readyState !== 1) return;
    if (['left', 'right', 'down', 'rotate', 'drop', 'hold'].includes(obj.type)) {
      obj.seq = ++this.seq; this.lastSent = this.seq; counts.moves++;
      if (CLIENT_AUTH.has(this.st?.mode) && this.pid != null) obj.pid = this.pid;
    }
    this.raw(this.ws, JSON.stringify(obj));
  }
  onMessage(msg) {
    if (msg.type === 'welcome') {
      if (this.everWelcomed && this.closedOnPurpose) { counts.reconnects++; if (!msg.resumed) counts.lostSeats++; }
      if (this.expectResume && !msg.resumed) problem('quick reconnect did not get the seat back', this.name);
      if (this.expectResume && msg.resumed && msg.code !== this.code) problem('reconnect landed in another room', this.name);
      this.expectResume = false; this.closedOnPurpose = false; this.everWelcomed = true;
      this.id = msg.id; this.slot = msg.slot; this.code = msg.code;
      this.pred = null; this.pid = null; this.seq = 0; this.lastSent = 0; this.pendingDrop = false;
      this.lastScore = null; this.bumpSeq = 0;
      // Lost the old room (was away too long): find the partner again.
      if (!msg.resumed) setTimeout(() => this.rejoin(), 300 + rnd(300));
      return;
    }
    if (msg.type !== 'state') return;
    const st = msg; this.st = st;
    checkState(this, st);
    const me = st.players.find((p) => p.id === this.id);
    if (!me) return problem('state without myself in it', `${this.name} ${st.mode}`);
    this.slot = me.slot;
    if (st.gameOver && !this.wasGameOver) { counts.gameOvers++; setTimeout(() => this.send({ type: 'restart' }), 1300 + rnd(800)); }
    this.wasGameOver = st.gameOver;
    const pidSum = st.players.reduce((n, p) => n + p.pid, 0);
    if (pidSum !== this.progressPid || !st.running || st.paused) { this.progressPid = pidSum; this.lastProgress = Date.now(); }
    if (!CLIENT_AUTH.has(st.mode)) { this.pred = null; return; }

    // --- same as reconcileMyPiece + resolveLocalOverlapIfNeeded in client.js ---
    if (!me.piece) { this.pred = null; this.pendingDrop = false; return; }
    if (!this.pred || me.pid !== this.pid || st.paused) {
      if (this.pid != null && me.pid !== this.pid) { counts.locks++; locksByPing[`ping ~${this.lat * 2} ms`] = (locksByPing[`ping ~${this.lat * 2} ms`] || 0) + 1; perMode[st.mode] = (perMode[st.mode] || 0) + 1; }
      this.pred = { ...me.piece }; this.pid = me.pid; this.pendingDrop = false; clearTimeout(this.dropTimer);
      return;
    }
    let bumped = 0;
    while (overlaps(st.board, this.pred)) {
      this.pred = { ...this.pred, y: this.pred.y - 1 }; bumped++;
      if (pieceCells(this.pred).every(([, y]) => y < 0)) { this.send({ type: 'gameOver' }); this.pred = null; return; }
      if (bumped > ROWS) break;
    }
    if (bumped) { this.raw(this.ws, JSON.stringify({ type: 'piece', piece: { ...this.pred }, pid: this.pid })); this.bumpSeq = this.seq; return; }
    // The server has handled everything this bot sent: both sides must agree.
    if (st.running && !st.paused && !this.pendingDrop && (me.lastSeq || 0) === this.lastSent && this.lastSent > (this.bumpSeq || 0)) {
      counts.syncChecks++;
      const ping = `ping ~${this.lat * 2} ms`;
      checksByPing[ping] = (checksByPing[ping] || 0) + 1;
      const s = me.piece, p = this.pred;
      if (s.x !== p.x || s.y !== p.y || s.rot !== p.rot || s.type !== p.type) {
        driftByPing[ping] = (driftByPing[ping] || 0) + 1;
        problem(`page and server disagree on the piece (${st.mode})`, `${ping}: page ${JSON.stringify(p)} server ${JSON.stringify(s)}`);
        this.pred = { ...s }; // carry on in step so each drift is counted once
      }
    }
  }
  rejoin() {
    const other = this.partner;
    if (!other?.code || other.code === this.code || this.stop) return;
    if (this.st && this.st.playerCount === 2) return;
    this.send({ type: 'join', code: other.code });
  }
  // One input, chosen at random, the way client.js would handle the key.
  act() {
    const st = this.st;
    if (!st?.running || st.paused || this.ws?.readyState !== 1) return;
    const pick = rnd(100);
    const action = pick < 28 ? 'left' : pick < 56 ? 'right' : pick < 72 ? 'rotate' : pick < 84 ? 'down' : pick < 96 ? 'drop' : 'hold';
    if (st.mode === 'duo') {
      const allowed = this.slot === 0 ? ['left', 'right', 'down', 'drop'] : ['rotate', 'hold', 'down'];
      if (allowed.includes(action)) this.send({ type: action });
      return;
    }
    if (st.mode === 'relay') { if (st.activeSlot === this.slot) this.send({ type: action }); return; }
    if (!this.pred || this.pendingDrop) return;
    let next = null;
    if (action === 'left') next = moved(st, this.slot, this.pred, -1, 0);
    else if (action === 'right') next = moved(st, this.slot, this.pred, 1, 0);
    else if (action === 'down') next = moved(st, this.slot, this.pred, 0, 1);
    else if (action === 'rotate') next = rotated(st, this.slot, this.pred);
    else if (action === 'drop') { next = landed(st, this.slot, this.pred); this.startDrop(); }
    else if (action === 'hold') { this.send({ type: 'hold' }); return; }
    if (!next) return;
    this.pred = next;
    this.send({ type: action });
  }
  startDrop() { this.pendingDrop = true; clearTimeout(this.dropTimer); this.dropTimer = setTimeout(() => { this.pendingDrop = false; }, 1500); }
  gravity() {
    const st = this.st;
    if (!st?.running || st.paused || !CLIENT_AUTH.has(st.mode) || !this.pred || this.pendingDrop) return;
    if (Date.now() - this.lastGravity < (st.tickMs || 650)) return;
    this.lastGravity = Date.now();
    const next = moved(st, this.slot, this.pred, 0, 1);
    if (next) { this.pred = next; this.send({ type: 'down' }); }
    else { this.startDrop(); this.send({ type: 'drop' }); }
  }
  async dropConnection() {
    if (this.ws?.readyState !== 1 || this.closedOnPurpose) return;
    const long = rnd(100) < 15; // sometimes stay away longer than the server waits
    this.closedOnPurpose = true; this.expectResume = !long;
    this.ws.close();
    await sleep(long ? 5000 : 150 + rnd(1200));
    if (!this.stop) this.connect();
  }
}

// ---- run ------------------------------------------------------------------------
const bots = [];
for (let i = 0; i < ROOMS; i++) {
  const a = new Bot(`r${i}a`), b = new Bot(`r${i}b`);
  a.partner = b; b.partner = a; a.host = true; a.startMode = i % MODES.length;
  // one-way delays in ms: same ping for both, or one fast and one slow player
  const profile = [[0, 0], [15, 15], [40, 40], [75, 75], [150, 150], [250, 250], [400, 400], [15, 250], [40, 400]][i % 9];
  a.lat = profile[0]; b.lat = profile[1];
  bots.push(a, b);
}
for (const b of bots) b.connect();
await sleep(800);
for (const b of bots) if (!b.host) b.send({ type: 'join', code: b.partner.code });
await sleep(500);
bots.filter((b) => b.host).forEach((b) => { b.modeIdx = b.startMode; b.send({ type: 'setMode', mode: MODES[b.modeIdx] }); });

const started = Date.now();
const loop = setInterval(() => { for (const b of bots) { b.gravity(); if (rnd(100) < 45) b.act(); } }, 40);
const chaos = setInterval(() => {
  const b = bots[rnd(bots.length)];
  const what = rnd(100);
  if (what < 55) b.dropConnection();
  else if (what < 90) { const h = b.host ? b : b.partner; h.modeIdx = (h.modeIdx + 1) % MODES.length; counts.modeSwitches++; h.send({ type: 'setMode', mode: MODES[h.modeIdx] }); }
  else b.rejoin();
}, Math.max(250, Math.round(9000 / ROOMS)));
const watchdog = setInterval(() => {
  for (const b of bots) {
    const st = b.st;
    // A pair that got split by a long absence finds each other again.
    if (st && st.playerCount < 2 && b.ws?.readyState === 1 && !b.partner.closedOnPurpose) b.rejoin();
    if (st?.running && !st.paused && b.ws?.readyState === 1 && Date.now() - b.lastProgress > 12_000) {
      problem('game stuck: no new piece for 12 s', `${b.name} ${st.mode} room=${st.code} active=${st.activeSlot}`);
      b.lastProgress = Date.now();
    }
  }
}, 2000);

while (Date.now() - started < SECONDS * 1000 && serverExited === null) await sleep(500);
clearInterval(loop); clearInterval(chaos); clearInterval(watchdog);

// everyone leaves: every room must close once the waiting time is over
for (const b of bots) { b.stop = true; try { b.ws.close(); } catch {} }
await sleep(6000);
const roomLines = serverLog.split('\n').filter((l) => /total rooms=/.test(l));
const roomsLeft = Number((roomLines.at(-1) || '').match(/total rooms=(\d+)/)?.[1] ?? -1);
if (roomsLeft !== 0) problem('rooms left open after everyone had gone', `total rooms=${roomsLeft}`);
if (serverExited !== null) problem('server process stopped', `exit code ${serverExited}`);
const errLines = serverLog.split('\n').filter((l) => / ERR |uncaughtException|unhandledRejection|TypeError|RangeError/.test(l));
if (errLines.length) problem('errors in the server log', errLines[0].slice(0, 300));
for (const l of errLines.slice(1, 4)) problems['errors in the server log'].samples.push(l.slice(0, 300));
if (errLines.length) problems['errors in the server log'].count = errLines.length;
srv.kill();
try { fs.unlinkSync(statsFile); } catch {}

counts.rounds = serverLog.split('\n').filter((l) => /game started/.test(l)).length;
const byPing = Object.fromEntries(Object.keys(checksByPing).sort((x, y) => parseInt(x.slice(6)) - parseInt(y.slice(6)))
  .map((k) => [k, { piecesPlaced: locksByPing[k] || 0, checks: checksByPing[k], disagreements: driftByPing[k] || 0 }]));
console.log(JSON.stringify({ rooms: ROOMS, seconds: SECONDS, counts, byPing, locksPerMode: perMode, serverLogLines: serverLog.split('\n').length, problems }, null, 2));
process.exit(0);
