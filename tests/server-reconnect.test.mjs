import { spawn } from 'child_process';
import fs from 'fs';
import path from 'path';
import os from 'os';
import { fileURLToPath } from 'url';
import WS from 'ws';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-srvtest-'));
const file = path.join(dir, 'stats-reconnect.json');
try { fs.unlinkSync(file); } catch {}
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: '3998', STATS_FILE: file, GRACE_PAIRED_MS: '1500', GRACE_ALONE_MS: '1500' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', d => log += d); srv.stderr.on('data', d => log += d);
const sleep = ms => new Promise(r => setTimeout(r, ms));
await sleep(1200);
const tok = c => c.repeat(32);
function client(k) {
  const ws = new WS(`ws://localhost:3998/?${new URLSearchParams(k ? { k } : {})}`, { headers: { 'User-Agent': 'Mozilla/5.0 test' } });
  ws.msgs = []; ws.closeCode = null;
  ws.on('message', m => ws.msgs.push(JSON.parse(m))); ws.on('close', c => ws.closeCode = c);
  ws.last = t => [...ws.msgs].reverse().find(m => m.type === t);
  return new Promise(r => ws.on('open', () => r(ws)));
}
const say = (name, ok, extra = '') => console.log(ok ? 'PASS' : 'FAIL', name, extra);

// 1. Host alone drops (sending the invite), friend joins, host comes back
let A = await client(tok('a')); await sleep(200);
const w1 = A.last('welcome'); const code = w1.code;
A.close(); await sleep(300);
let B = await client(tok('b')); await sleep(100);
B.send(JSON.stringify({ type: 'join', code })); await sleep(300);
say('friend can join while host is away', B.last('welcome').code === code && !B.last('error'));
say('game waits for the host', B.last('state').running === false && B.last('state').players[0].away === true);
A = await client(tok('a')); await sleep(300);
const w2 = A.last('welcome');
say('host gets the same room and seat back', w2.resumed && w2.code === code && w2.id === w1.id && w2.slot === 0);
say('game starts when host is back', A.last('state').running === true && B.last('state').running === true);

// 2. Drop in the middle of a game: pause, moves ignored, then resume with the same board
A.send(JSON.stringify({ type: 'drop', seq: 1, pid: A.last('state').players[0].pid })); await sleep(200);
const blocks = st => st.board.flat().filter(v => v).length;
const before = blocks(B.last('state'));
A.close(); await sleep(300);
say('partner sees the game paused', B.last('state').paused === true && B.last('state').running === true);
const bx = B.last('state').players[1].piece.x;
B.send(JSON.stringify({ type: 'left', seq: 1, pid: B.last('state').players[1].pid })); await sleep(200);
say('moves are ignored while paused', B.last('state').players[1].piece.x === bx);
A = await client(tok('a')); await sleep(300);
say('game resumes with the same board', A.last('welcome').resumed && A.last('state').paused === false && A.last('state').running && blocks(A.last('state')) === before && before === 4, `blocks=${before}`);
B.send(JSON.stringify({ type: 'left', seq: 2, pid: B.last('state').players[1].pid })); await sleep(200);
say('moves work again after resume', B.last('state').players[1].piece.x === bx - 1);

// 3. Same tab connects again while the old connection still looks open (dead phone socket)
const A2 = await client(tok('a')); await sleep(300);
say('new connection takes the seat, old one is closed as replaced', A2.last('welcome').resumed && A.closeCode === 4001 && B.last('state').paused === false && B.last('state').running);
A = A2;

// 4. Player never comes back: after the wait, the partner is released like before
A.close(); await sleep(2200);
say('after the wait the game ends for the partner', B.last('state').playerCount === 1 && B.last('state').running === false && B.last('state').paused === false);

// 5. Lone host never comes back: the room closes
B.close(); await sleep(2200);
const C = await client(tok('c')); await sleep(100);
C.send(JSON.stringify({ type: 'join', code })); await sleep(300);
say('abandoned room is closed', C.last('error')?.message === 'Room not found');

// 6. A page without a token behaves as before (room gone at once)
const D = await client(); await sleep(200); const dcode = D.last('welcome').code; D.close(); await sleep(300);
C.send(JSON.stringify({ type: 'join', code: dcode })); await sleep(300);
say('no-token connection leaves at once', [...C.msgs].filter(m => m.type === 'error').length === 2);
C.close(); srv.kill();
const errs = log.split('\n').filter(l => /ERR|uncaught/i.test(l)); console.log('server errors:', errs.length ? errs.join('\n') : 'none');
