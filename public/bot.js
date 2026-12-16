// A computer partner for someone who arrives alone. It plays player 2 in the
// local game (public/local.js), pressing the same keys a person would, at a
// person's speed. No DOM in here: it also runs in node for tests.
//
// How it chooses: for every rotation and column it can reach, it imagines the
// piece landed and scores the board (Pierre Dellacherie's features with the
// El-Tetris weights: landing height, cleared cells, row and column transitions,
// holes, wells). It keeps the spot where its partner's piece would land free,
// stays in its own half in Split, and in Architect prefers the target shape.
import { COLS, ROWS, pieceCells, collides } from './shared.js';

const SPLIT_DIVIDER_COL = 5;

function rotateIn(board, piece, half) {
  const next = { ...piece, rot: (piece.rot + 1) % 4 };
  for (const kx of [0, -1, 1, -2, 2]) {
    const t = { ...next, x: next.x + kx };
    if (!blocked(board, t, half)) return t;
  }
  return null;
}
// Split: a piece must stay mostly in its own half, like the game's rule.
function blocked(board, piece, half) {
  if (collides(board, piece)) return true;
  if (!half) return false;
  const cells = pieceCells(piece);
  const outside = cells.filter(([x]) => x < half[0] || x > half[1]).length;
  return outside * 2 > cells.length;
}
function dropIn(board, piece, half) {
  let p = piece;
  while (!blocked(board, { ...p, y: p.y + 1 }, half)) p = { ...p, y: p.y + 1 };
  return p;
}

function evaluate(board, landed, { silhouette, half }) {
  const b = board.map((r) => r.slice());
  const pc = pieceCells(landed);
  for (const [x, y] of pc) { if (y < 0) return -1e9; b[y][x] = 2; }
  if (silhouette) {
    // Architect: fill the shape, keep blocks out of the rest of the board, no holes in the shape.
    const inShape = pc.filter(([x, y]) => silhouette.has(`${x},${y}`)).length;
    const ys = pc.map(([, y]) => y);
    let holesInShape = 0;
    for (const key of silhouette) {
      const [sx, sy] = key.split(',').map(Number);
      if (b[sy][sx]) continue;
      for (let y = sy - 1; y >= 0; y--) if (b[y][sx]) { holesInShape++; break; }
    }
    return 30 * inShape - 12 * (pc.length - inShape) - 25 * holesInShape + 0.5 * Math.max(...ys);
  }
  const ys = pc.map(([, y]) => y);
  const landingHeight = ROWS - (Math.min(...ys) + Math.max(...ys)) / 2;
  let cleared = 0, own = 0;
  for (let r = ROWS - 1; r >= 0; r--) {
    if (b[r].every((v) => v)) { cleared++; own += b[r].filter((v) => v === 2).length; b.splice(r, 1); b.unshift(Array(COLS).fill(0)); r++; }
  }
  const [x0, x1] = half || [0, COLS - 1];
  let rowT = 0, colT = 0, holes = 0, wells = 0;
  for (let y = 0; y < ROWS; y++) {
    let prev = 1;
    for (let x = x0; x <= x1; x++) { const f = b[y][x] ? 1 : 0; if (f !== prev) rowT++; prev = f; }
    if (!prev) rowT++;
  }
  for (let x = x0; x <= x1; x++) {
    let prev = 0, seen = false, depth = 0;
    for (let y = 0; y < ROWS; y++) {
      const f = b[y][x] ? 1 : 0;
      if (f !== prev) colT++;
      prev = f;
      if (f) seen = true; else if (seen) holes++;
      const l = x === x0 || b[y][x - 1], r = x === x1 || b[y][x + 1];
      if (!b[y][x] && l && r) { depth++; wells += depth; } else depth = 0;
    }
    if (!prev) colT++;
  }
  return -4.500158825 * landingHeight + 3.418126810 * cleared * own - 3.217888287 * rowT - 9.348695305 * colT
    - 7.899265427 * holes - 3.385597225 * wells;
}

// The best reachable placement for `piece` (rotations and column), or null.
export function plan(board, piece, { partner = null, silhouette = null, half = null, fixedX = false } = {}) {
  const keepFree = new Set();
  if (partner && !collides(board, partner)) for (const [x, y] of pieceCells(dropIn(board, partner, null))) keepFree.add(`${x},${y}`);
  const shape = silhouette ? new Set(silhouette.map(([x, y]) => `${x},${y}`)) : null;
  let best = null;
  let p = { ...piece };
  for (let r = 0; r < 4; r++) {
    if (r > 0) { p = rotateIn(board, p, half); if (!p) break; }
    for (let x = fixedX ? p.x : -3; x <= (fixedX ? p.x : COLS); x++) {
      const t = { ...p, x };
      if (blocked(board, t, half)) continue;
      const step = x < p.x ? -1 : 1;
      let reachable = true;
      for (let xx = p.x; xx !== x; xx += step) if (blocked(board, { ...p, x: xx + step }, half)) { reachable = false; break; }
      if (!reachable) continue;
      const landed = dropIn(board, t, half);
      const clash = pieceCells(landed).some(([cx, cy]) => keepFree.has(`${cx},${cy}`));
      const score = evaluate(board, landed, { silhouette: shape, half }) - (clash ? 200 : 0);
      if (!best || score > best.score) best = { rot: t.rot, x: t.x, score };
    }
  }
  return best;
}

// Plays player `slot` of a local game. Call stop() when the game ends.
// `timers` and `random` can be swapped out in tests; `speed` scales every pause.
export function createBot(game, { slot = 1, timers = globalThis, random = Math.random, speed = 1 } = {}) {
  let timer = null, stopped = false;
  let pieceKey = null, target = null, readyAt = 0, boardKey = '';
  const wait = (a, b) => (a + random() * (b - a)) * speed;

  function think() {
    timer = null;
    if (stopped) return;
    const s = game.state();
    let next = 120;
    if (s.running && !s.gameOver) next = turn(s);
    timer = timers.setTimeout(think, next);
  }

  // One step of play; returns how long to wait before the next one.
  function turn(s) {
    const duo = s.mode === 'duo';
    if (s.mode === 'relay' && s.activeSlot !== slot) { pieceKey = null; return 150; }
    const owner = duo ? 0 : slot;
    const me = s.players[owner];
    const piece = me?.piece;
    if (!piece) { pieceKey = null; return 120; }

    const key = `${s.mode}|${owner}|${me.pid}`;
    const bKey = s.board.map((r) => r.map((v) => (v ? 1 : 0)).join('')).join('');
    if (key !== pieceKey) {
      // A new piece: look at it for a moment first, like a person does.
      pieceKey = key; target = null; boardKey = '';
      readyAt = Date.now() + wait(350, 700);
    }
    if (Date.now() < readyAt) return Math.max(30, readyAt - Date.now());
    if (!target || bKey !== boardKey) {
      // Work the plan out again whenever the board changed (the partner locked a piece).
      boardKey = bKey;
      const partner = duo ? null : s.players[1 - slot]?.piece || null;
      const half = s.mode === 'split' ? (slot === 0 ? [0, SPLIT_DIVIDER_COL - 1] : [SPLIT_DIVIDER_COL, COLS - 1]) : null;
      // Duo: player 1 (the person) moves the piece; the bot only turns it to suit the column it is in.
      target = plan(s.board, piece, { partner, silhouette: s.mode === 'architect' ? s.silhouette : null, half, fixedX: duo });
      if (!target) { if (!duo) game.act(slot, 'drop'); return wait(300, 500); }
    }
    if (piece.rot !== target.rot) { if (!game.act(slot, 'rotate')) target = null; return wait(140, 230); }
    if (duo) return 150; // nothing else to do: the person moves and drops
    if (piece.x > target.x) { if (!game.act(slot, 'left')) target = null; return wait(90, 170); }
    if (piece.x < target.x) { if (!game.act(slot, 'right')) target = null; return wait(90, 170); }
    game.act(slot, 'drop');
    pieceKey = null;
    return wait(150, 300);
  }

  timer = timers.setTimeout(think, 400 * speed);
  return {
    stop() { stopped = true; if (timer) timers.clearTimeout(timer); timer = null; },
  };
}
