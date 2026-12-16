import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import WS from 'ws';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-srvtest-'));
const file = path.join(dir, 'stats-rest.json'); try { fs.unlinkSync(file); } catch {}
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: '3997', STATS_FILE: file }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(1200);
function client() {
  const ws = new WS('ws://localhost:3997/', { headers: { 'User-Agent': 'Mozilla/5.0 test' } });
  ws.msgs = []; ws.on('message', m => ws.msgs.push(JSON.parse(m)));
  ws.last = t => [...ws.msgs].reverse().find(m => m.type === t);
  return new Promise(r => ws.on('open', () => r(ws)));
}
const say = (name, ok, extra = '') => console.log(ok ? 'PASS' : 'FAIL', name, extra);
const A = await client(); await sleep(200); const B = await client(); await sleep(100);
B.send(JSON.stringify({ type: 'join', code: A.last('welcome').code })); await sleep(300);
const st = () => A.last('state');
const place = async (ws, slot, x, y, rot = 0) => { const p = st().players[slot]; ws.send(JSON.stringify({ type: 'piece', pid: p.pid, piece: { type: p.piece.type, rot, x, y } })); ws.send(JSON.stringify({ type: 'drop', pid: p.pid })); await sleep(60); };
const blocks = () => st().board.flat().filter(v => v).length;

// spawn spots
for (const mode of ['garbage', 'architect']) {
  A.send(JSON.stringify({ type: 'setMode', mode })); await sleep(200);
  say(`${mode}: the two pieces start on different spots`, st().players[0].piece.x === 2 && st().players[1].piece.x === 5);
}
// Architect (now active): a full row does not clear
// fill row 19 completely with I pieces lying flat (4+4) and an O (2 wide, also fills row 18 a bit)
const waitType = async (slot, types) => { for (let i = 0; i < 40 && !types.includes(st().players[slot].piece.type); i++) await place(A, 0, 0, 0).catch(() => {}), await sleep(10); };
// simpler: just stack everything in columns until rows are full; then check that lines stays 0 and blocks never drop
let maxBlocks = 0, dropped = false, resets = 0, lastReset = 0, over = false;
for (let i = 0; i < 120; i++) {
  await place(i % 2 ? B : A, i % 2, (i * 3) % 8, 0);
  const s = st(); over = over || s.gameOver;
  if (s.architectResetAt && s.architectResetAt !== lastReset) { lastReset = s.architectResetAt; resets++; maxBlocks = 0; }
  const b = blocks(); if (b < maxBlocks && !(s.architectWinAt)) dropped = true; maxBlocks = Math.max(maxBlocks, b);
}
say('architect: never game over, however full the board gets', !over && st().running, `wipes=${resets}`);
say('architect: a full board is wiped and play goes on', resets >= 1);
say('architect: no line clears counted', st().lines === 0);
// Architect level 1 can still be completed: tiny block at cols 4-5, rows 17-18
A.send(JSON.stringify({ type: 'setMode', mode: 'shared' })); await sleep(150); A.send(JSON.stringify({ type: 'setMode', mode: 'architect' })); await sleep(200);
const lvl0 = st().architectLevel;
for (let i = 0; i < 30 && st().architectLevel === lvl0; i++) { const t = st().players[0].piece.type; await place(A, 0, t === 'O' ? 4 : (i % 2 ? 0 : 7), 0, 0); }
say('architect: finishing the shape still moves to the next level', st().architectLevel === lvl0 + 1, `level ${st().architectLevel}`);
// bad hand-made piece message can't break the room
A.send(JSON.stringify({ type: 'setMode', mode: 'shared' })); await sleep(200);
const p0 = st().players[0];
A.send(JSON.stringify({ type: 'piece', pid: p0.pid, piece: { type: p0.piece.type, rot: 7, x: 1e9, y: -1e9 } })); await sleep(100);
A.send(JSON.stringify({ type: 'left', pid: p0.pid })); A.send(JSON.stringify({ type: 'drop', pid: p0.pid })); await sleep(200);
say('bad piece message is tamed, game goes on', st().running && st().players[0].pid === p0.pid + 1);
A.close(); B.close(); await sleep(200); srv.kill();
const errs = log.split('\n').filter(l => /ERR|uncaught/i.test(l)); console.log('server errors:', errs.length ? errs.slice(0, 3).join('\n') : 'none');
