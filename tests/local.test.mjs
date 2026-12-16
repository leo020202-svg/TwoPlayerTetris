// Rules check for the local co-op engine: node tests/local.test.mjs
import { createLocalGame } from '../public/local.js';
import { COLS, ROWS, pieceCells, hardDropPos } from '../public/shared.js';

let fails = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
let tickFn = null;
const timers = { setInterval: (fn) => { tickFn = fn; return 1; }, clearInterval: () => {} };
const fresh = (mode) => { const g = createLocalGame({ timers }); g.start(mode); return g; };

// 1. start
let g = fresh('shared');
let s = g.state();
ok(s.running && !s.gameOver && s.players.every((p) => p.piece && p.pid === 1 && p.next.length === 3), 'start: both players get a piece and 3 next');
ok(s.players[0].piece.x === 2 && s.players[1].piece.x === 5, 'start: pieces spawn apart (columns 2 and 5)');

// 2. line clears, scoring and levels: 10 single lines in a row
g = fresh('shared');
let good = true;
for (let i = 0; i < 10; i++) {
  s = g.state();
  const landed = hardDropPos(s.board, s.players[0].piece);
  const bottom = Math.max(...pieceCells(landed).map(([, y]) => y));
  const holes = new Set(pieceCells(landed).filter(([, y]) => y === bottom).map(([x]) => x));
  for (let x = 0; x < COLS; x++) if (!holes.has(x)) s.board[bottom][x] = 1;
  const before = g.state().score, lvl = g.state().level;
  g.act(0, 'drop');
  s = g.state();
  if (s.lines !== i + 1 || s.score !== before + 100 * lvl) good = false;
  for (let r = 0; r < ROWS; r++) for (let x = 0; x < COLS; x++) s.board[r][x] = 0; // clean for the next one
}
ok(good && g.state().lines === 10, '10 single lines: 100 x level each', `score=${g.state().score}`);
ok(g.state().level === 2 && g.state().tickMs === 600, 'level 2 after 10 lines, falling speeds up');

// 3. hold once per piece
g = fresh('shared');
const t0 = g.state().players[0].piece.type;
ok(g.act(0, 'hold') && g.state().players[0].hold === t0, 'hold stores the piece');
ok(!g.act(0, 'hold'), 'second hold on the same piece is refused');
g.act(0, 'drop');
ok(g.act(0, 'hold'), 'hold works again after a lock');

// 4. top-out
g = fresh('shared');
s = g.state();
for (let r = 2; r < ROWS; r++) for (let x = 0; x < COLS - 1; x++) s.board[r][x] = 1;
g.act(0, 'drop');
g.act(0, 'drop');
ok(g.state().gameOver && !g.state().running, 'full board ends the game');
ok(!g.act(1, 'left'), 'no moves after game over');
g.start();
ok(g.state().running && g.state().score === 0 && g.state().board.every((row) => row.every((v) => !v)), 'restart gives a clean board');

// 5. split: each player stays in their half
g = fresh('split');
for (let i = 0; i < 12; i++) { g.act(0, 'right'); g.act(1, 'left'); }
const inHalf = (slot) => { const cells = pieceCells(g.state().players[slot].piece); const mine = cells.filter(([x]) => (slot === 0 ? x <= 4 : x >= 5)).length; return mine * 2 >= cells.length; };
ok(inHalf(0) && inHalf(1), 'split: pieces stay mostly in their own half');

// 6. gravity
g = fresh('shared');
const y0 = g.state().players[0].piece.y;
tickFn();
ok(g.state().players[0].piece.y === y0 + 1 && g.state().players[1].piece.y === y0 + 1, 'gravity moves both pieces down');
for (let i = 0; i < 30; i++) tickFn();
ok(g.state().players[0].pid > 1 && g.state().players[1].pid > 1, 'pieces lock at the bottom and new ones come');

// 7. pause
g = fresh('shared');
g.pause();
ok(!g.act(0, 'left') && !g.act(1, 'drop'), 'paused: keys do nothing');
g.resume();
ok(g.act(0, 'left') || g.act(0, 'right'), 'resumed: keys work again');

// 8. Relay: one piece, turns alternate
g = fresh('relay');
s = g.state();
ok(s.activeSlot === 0 && s.players[0].piece && !s.players[1].piece && s.players[0].piece.x === 3, 'relay: player 1 starts, one piece in the middle');
ok(!g.act(1, 'left') && !g.act(1, 'drop'), "relay: the waiting player's keys do nothing");
g.act(0, 'drop');
s = g.state();
ok(s.activeSlot === 1 && s.players[1].piece && !s.players[0].piece, 'relay: after a drop the turn passes');
ok(g.act(1, 'left') && !g.act(0, 'left'), 'relay: now only player 2 can move');

// 9. Duo: one shared piece, split controls
g = fresh('duo');
s = g.state();
ok(s.players[0].piece && !s.players[1].piece, 'duo: one shared piece');
ok(!g.act(1, 'left') && !g.act(1, 'right') && !g.act(1, 'drop'), 'duo: player 2 cannot move or drop');
ok(!g.act(0, 'rotate') && !g.act(0, 'hold'), 'duo: player 1 cannot rotate or hold');
const dx0 = g.state().players[0].piece.x;
ok(g.act(0, 'left') && g.state().players[0].piece.x === dx0 - 1, 'duo: player 1 moves the piece');
const dType = g.state().players[0].piece.type;
ok(g.act(1, 'hold') && g.state().players[0].hold === dType, 'duo: player 2 holds it');
const dRot = g.state().players[0].piece.rot;
ok(g.act(1, 'rotate') && g.state().players[0].piece.rot !== dRot, 'duo: player 2 rotates it');
const dPid = g.state().players[0].pid;
g.act(0, 'drop');
ok(g.state().players[0].pid === dPid + 1 && g.state().board.flat().filter((v) => v === 100).length === 4, 'duo: player 1 drops it, a new piece comes');

// 10. Garbage: a row with one gap rises every 10 s; a full top ends the game
let clock = 1_000_000;
g = createLocalGame({ timers, now: () => clock }); g.start('garbage');
ok(g.state().nextGarbageAt === clock + 10000, 'garbage: first row is due in 10 s');
clock += 9000; tickFn();
ok(g.state().board[ROWS - 1].every((v) => !v), 'garbage: nothing rises early');
clock += 1001; tickFn();
s = g.state();
ok(s.board[ROWS - 1].filter((v) => v === 8).length === COLS - 1 && s.board[ROWS - 1].filter((v) => !v).length === 1 && s.nextGarbageAt === clock + 10000, 'garbage: a row with one gap rose');
g.pause(); clock += 60000; g.resume();
ok(g.state().nextGarbageAt === clock + 10000, 'garbage: time spent paused does not count');
s.board[0][4] = 1; clock += 10001; tickFn();
ok(g.state().gameOver, 'garbage: blocks pushed off the top end the game');

// 11. Architect: fill the shape, no line clears, no game over
g = fresh('architect');
s = g.state();
ok(s.silhouette.length > 0 && s.architectLevel === 1 && s.silhouetteProgress.filled === 0, 'architect: starts with a shape to fill');
for (let x = 0; x < COLS; x++) s.board[ROWS - 1][x] = 1;
g.act(0, 'drop');
ok(g.state().lines === 0 && g.state().board[ROWS - 1].every((v) => v), 'architect: a full row is not cleared');
s = g.state();
for (const [x, y] of s.silhouette) s.board[y][x] = 1;
g.act(1, 'drop');
s = g.state();
ok(s.architectLevel === 2 && s.score === 500 && s.board.flat().every((v) => !v) && s.architectWinAt > 0, 'architect: shape filled -> bonus, next level, clean board');
const shape = new Set(s.silhouette.map(([x, y]) => `${x},${y}`)); // leave the shape itself unfilled, or the level would be won
for (let r = 2; r < ROWS; r++) for (let x = 0; x < COLS - 1; x++) if (!shape.has(`${x},${r}`)) s.board[r][x] = 1;
g.act(0, 'drop'); g.act(0, 'drop'); g.act(1, 'drop'); g.act(1, 'drop');
s = g.state();
ok(!s.gameOver && s.running && s.architectResetAt > 0 && s.architectLevel === 2, 'architect: a full board is wiped, same level, no game over');

// 12. random play in every mode: nothing illegal ever shows up
for (const mode of ['shared', 'split', 'garbage', 'relay', 'duo', 'architect']) {
  clock = 5_000_000;
  g = createLocalGame({ timers, now: () => clock }); g.start(mode);
  const acts = ['left', 'right', 'down', 'rotate', 'drop', 'hold'];
  let bad = '', games = 0;
  for (let i = 0; i < 60000 && !bad; i++) {
    clock += 37;
    if (g.state().gameOver) { games++; g.start(mode); }
    if (i % 7 === 0) tickFn(); else g.act(Math.random() < 0.5 ? 0 : 1, acts[Math.floor(Math.random() * (i % 5 ? 4 : 6))]);
    s = g.state();
    if (s.board.length !== ROWS || s.board.some((row) => row.length !== COLS)) bad = 'board shape';
    if (mode !== 'architect' && s.board.some((row) => row.every((v) => v))) bad = 'full row left on the board';
    const falling = s.players.filter((p) => p.piece).length;
    if (s.running && falling !== (mode === 'relay' || mode === 'duo' ? 1 : 2)) bad = `${falling} falling pieces while running`;
    if (mode === 'duo' && s.players[1].piece) bad = 'duo: player 2 has a piece';
    if (mode === 'relay' && s.running && !s.players[s.activeSlot].piece) bad = 'relay: the active player has no piece';
    for (const p of s.players) for (const [x, y] of (p.piece ? pieceCells(p.piece) : [])) if (x < 0 || x >= COLS || y >= ROWS) bad = `piece off the board (${x},${y})`;
  }
  ok(!bad, `random play, ${mode}: 60,000 steps`, bad || `games=${games}${mode === 'architect' ? `, reached level ${g.state().architectLevel}` : ''}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
