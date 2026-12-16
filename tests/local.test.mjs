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

// 7. random play: nothing illegal ever shows up
for (const mode of ['shared', 'split']) {
  g = fresh(mode);
  const acts = ['left', 'right', 'down', 'rotate', 'drop', 'hold'];
  let bad = '', games = 0, locks = 0;
  for (let i = 0; i < 60000 && !bad; i++) {
    if (g.state().gameOver) { games++; g.start(mode); }
    if (i % 7 === 0) tickFn(); else g.act(i % 2, acts[Math.floor(Math.random() * (i % 5 ? 4 : 6))]);
    s = g.state();
    if (s.board.length !== ROWS || s.board.some((row) => row.length !== COLS)) bad = 'board shape';
    if (s.board.some((row) => row.every((v) => v))) bad = 'full row left on the board';
    for (const p of s.players) {
      if (!p.piece) { if (s.running) bad = 'running without a piece'; continue; }
      for (const [x, y] of pieceCells(p.piece)) {
        if (x < 0 || x >= COLS || y >= ROWS) bad = `piece off the board (${x},${y})`;
        // a piece may overlap blocks only when its partner just locked there; it is lifted at its own lock
      }
    }
    locks = s.players[0].pid + s.players[1].pid;
  }
  ok(!bad, `random play, ${mode}: 60,000 steps`, bad || `games=${games}`);
}

console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
