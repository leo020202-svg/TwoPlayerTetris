// A computer partner for someone who arrives alone. It plays player 2 in the
// local game (public/local.js), pressing the same keys a person would, at a
// person's speed. No DOM in here: it also runs in node for tests.
//
// How it chooses: for every rotation and column it can reach, it imagines the
// piece landed and scores the board (Pierre Dellacherie's features with the
// El-Tetris weights: landing height, cleared cells, row and column transitions,
// holes, wells). Once its partner has steered their piece it keeps the spot where
// that piece would land free, it stays in its own half in Split, and in Architect
// it prefers the target shape and leaves the best spot for the partner's piece.
//
// How it behaves as a partner: it is there for the person, not for the score.
// It does not run ahead: once it has placed a couple of pieces more than its
// partner it lines its piece up and lets it fall, and drops it the moment the
// partner lands one ("you place, I place"); with the stack high it stops waiting.
// In Split it keeps its half no fuller than the partner's (plus two pieces). In
// Duo it shows a rotation early, then turns the piece again only once the person
// has parked it in a column where another rotation is clearly better. It swaps
// a piece that fits badly for the held or next one.
import { COLS, ROWS, pieceCells, collides } from './shared.js';

const SPLIT_DIVIDER_COL = 5;

// Everything that can be tuned, in one place (tests and experiments pass `tune`).
const DEFAULTS = {
  pace: true,        // wait for the partner instead of running ahead
  lead: 2,           // Shared / Garbage / Architect: pieces it may be ahead before it waits
  dangerRows: 12,    // Shared / Garbage: stack height from which it stops waiting
  leadCap: 3,        // the lead it remembers at most, so it is back in step after one piece from the partner
  splitCells: 8,     // Split: blocks its half may hold more than the partner's before it waits (8 = two pieces)
  steeredOnly: true, // keep the partner's landing spot free only once they have steered their piece
  watchPartner: true, // look again when the partner steers their piece
  reserveBest: ['architect'], // modes where it also keeps free the best spot on the board for the partner's piece
  duoThink: [150, 300], // Duo: the look at a new piece before turning it
  duoSettle: 450,    // Duo: ms the piece must rest in a column before the bot turns it for that column
  duoMargin: 6,      // Duo: how much better another rotation must be to turn a piece the person has placed
  hold: true,        // swap a piece that fits badly for the held / next one
  holdMargin: 14,    // how much better the other piece must score
  poke: 12,          // Split: cost of each cell that sticks out into the partner's half
  arch: { in: 30, out: 12, buried: 90, hole: 8 },
};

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

function evaluate(board, landed, { silhouette, half, tune }) {
  const b = board.map((r) => r.slice());
  const pc = pieceCells(landed);
  for (const [x, y] of pc) { if (y < 0) return -1e9; b[y][x] = 2; }
  if (silhouette) {
    // Architect: fill the shape, never roof over an empty cell of it, and stack the
    // pieces that do not fit low and tidy, away from the shape.
    const w = tune.arch;
    const inShape = pc.filter(([x, y]) => silhouette.has(`${x},${y}`)).length;
    const ys = pc.map(([, y]) => y);
    let buried = 0;
    for (const key of silhouette) {
      const [sx, sy] = key.split(',').map(Number);
      if (b[sy][sx]) continue;
      for (let y = sy - 1; y >= 0; y--) if (b[y][sx]) { buried++; break; }
    }
    let holes = 0;
    if (w.hole) for (let x = 0; x < COLS; x++) { let seen = false; for (let y = 0; y < ROWS; y++) { if (b[y][x]) seen = true; else if (seen && !silhouette.has(`${x},${y}`)) holes++; } }
    return w.in * inShape - w.out * (pc.length - inShape) - w.buried * buried - w.hole * holes + 0.5 * Math.max(...ys);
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
  const poke = half ? pc.filter(([x]) => x < x0 || x > x1).length : 0;
  return -4.500158825 * landingHeight + 3.418126810 * cleared * own - 3.217888287 * rowT - 9.348695305 * colT
    - 7.899265427 * holes - 3.385597225 * wells - tune.poke * poke;
}

// The best reachable placement for `piece` (rotations and column), or null.
// fixedX: only the column it is in. spins: how many rotations to try (1 = as it is).
export function plan(board, piece, { partner = null, silhouette = null, half = null, fixedX = false, spins = 4, tune = DEFAULTS, reserve = null } = {}) {
  const keepFree = new Set();
  if (reserve) for (const [x, y] of reserve) keepFree.add(`${x},${y}`);
  if (partner && !collides(board, partner)) for (const [x, y] of pieceCells(dropIn(board, partner, null))) keepFree.add(`${x},${y}`);
  const shape = silhouette ? new Set(silhouette.map(([x, y]) => `${x},${y}`)) : null;
  let best = null;
  let p = { ...piece };
  for (let r = 0; r < spins; r++) {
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
      const score = evaluate(board, landed, { silhouette: shape, half, tune }) - (clash ? 200 : 0);
      if (!best || score > best.score) best = { rot: t.rot, x: t.x, score };
    }
  }
  return best;
}

const spawnX = (mode, slot) => (mode === 'split' ? (slot === 0 ? 1 : 6) : slot === 0 ? 2 : 5);
const cellsIn = (board, [x0, x1]) => { let n = 0; for (const row of board) for (let x = x0; x <= x1; x++) if (row[x]) n++; return n; };
const halfHeight = (board, [x0, x1]) => { for (let y = 0; y < ROWS; y++) for (let x = x0; x <= x1; x++) if (board[y][x]) return ROWS - y; return 0; };

// Plays player `slot` of a local game. Call stop() when the game ends.
// `timers`, `random` and `now` can be swapped out in tests; `speed` scales every pause;
// `tune` overrides any of DEFAULTS.
export function createBot(game, { slot = 1, timers = globalThis, random = Math.random, speed = 1, now = () => Date.now(), tune = {} } = {}) {
  const T = { ...DEFAULTS, ...tune, arch: { ...DEFAULTS.arch, ...(tune.arch || {}) } };
  let timer = null, stopped = false;
  let pieceKey = null, target = null, readyAt = 0, boardKey = '';
  // pacing: pieces each side has started, counted from the piece numbers
  let gameKey = null, myBase = 0, partnerBase = 0, myHolds = 0, partnerHeld = null;
  // hold: one look per piece
  let holdKey = null;
  // duo: where the piece was last seen, and since when it has rested there
  let duoX = null, duoSince = 0, duoMoved = false;
  const wait = (a, b) => (a + random() * (b - a)) * speed;

  function think() {
    timer = null;
    if (stopped) return;
    const s = game.state();
    let next = 120;
    if (s.running && !s.gameOver) next = turn(s);
    timer = timers.setTimeout(think, next);
  }

  // How many pieces the bot is ahead of its partner (never remembered beyond leadCap).
  function lead(s) {
    const gk = `${s.mode}|${game.startedAt ?? ''}`;
    const mine = s.players[slot].pid, theirs = s.players[1 - slot].pid, held = s.players[1 - slot].hold;
    if (gk !== gameKey) { gameKey = gk; myBase = mine; partnerBase = theirs; myHolds = 0; partnerHeld = held; }
    if (held !== partnerHeld) { partnerHeld = held; partnerBase++; } // a swap is not a piece placed
    let l = (mine - myBase - myHolds) - (theirs - partnerBase);
    const cap = Math.max(T.leadCap, T.lead + 1);
    if (l > cap) { myBase += l - cap; l = cap; }
    if (l < -cap) { partnerBase += -cap - l; l = -cap; }
    return l;
  }

  // Should the bot let its piece fall instead of dropping it, so the person can catch up?
  function patient(s) {
    if (!T.pace) return false;
    if (s.mode === 'split') {
      const mine = slot === 0 ? [0, SPLIT_DIVIDER_COL - 1] : [SPLIT_DIVIDER_COL, COLS - 1];
      const theirs = slot === 0 ? [SPLIT_DIVIDER_COL, COLS - 1] : [0, SPLIT_DIVIDER_COL - 1];
      return cellsIn(s.board, mine) - cellsIn(s.board, theirs) >= T.splitCells;
    }
    if (s.mode === 'shared' || s.mode === 'garbage' || s.mode === 'architect') {
      const l = lead(s);
      // The stack is getting high: no time to be polite (Architect has no game over).
      if (s.mode !== 'architect' && halfHeight(s.board, [0, COLS - 1]) >= T.dangerRows) return false;
      return l >= T.lead;
    }
    return false;
  }

  // One step of play; returns how long to wait before the next one.
  function turn(s) {
    const duo = s.mode === 'duo';
    if (s.mode === 'relay' && s.activeSlot !== slot) { pieceKey = null; return 150; }
    const owner = duo ? 0 : slot;
    const me = s.players[owner];
    const piece = me?.piece;
    if (!piece) { pieceKey = null; return 120; }
    const half = s.mode === 'split' ? (slot === 0 ? [0, SPLIT_DIVIDER_COL - 1] : [SPLIT_DIVIDER_COL, COLS - 1]) : null;
    const silhouette = s.mode === 'architect' ? s.silhouette : null;
    let partner = duo || s.mode === 'relay' ? null : s.players[1 - slot]?.piece || null;
    // A piece its owner has not touched yet says nothing about where it is going.
    if (partner && T.steeredOnly && partner.rot === 0 && partner.x === spawnX(s.mode, 1 - slot)) partner = null;

    const key = `${s.mode}|${owner}|${me.pid}`;
    let bKey = s.board.map((r) => r.map((v) => (v ? 1 : 0)).join('')).join('');
    if (T.watchPartner && partner) bKey += `|${partner.type}${partner.rot}${partner.x}`;
    if (key !== pieceKey) {
      // A new piece: look at it for a moment first, like a person does.
      pieceKey = key; target = null; boardKey = '';
      readyAt = now() + (duo ? wait(...T.duoThink) : wait(350, 700));
      duoX = piece.x; duoSince = now(); duoMoved = false;
    }
    if (duo && piece.x !== duoX) { duoX = piece.x; duoSince = now(); duoMoved = true; target = null; }
    if (now() < readyAt) return Math.max(30, readyAt - now());

    // A piece that fits badly: swap it for the held one (or the next one), once, before touching it.
    if (T.hold && holdKey !== key && !(duo && duoMoved)) {
      holdKey = key;
      const other = s.players[owner].hold || s.players[owner].next?.[0];
      if (other && other !== piece.type) {
        const opts = { partner, silhouette, half, tune: T };
        const cur = plan(s.board, piece, opts);
        const alt = plan(s.board, { type: other, rot: 0, x: piece.x, y: 0 }, opts);
        if (cur && alt && alt.score - cur.score > T.holdMargin && game.act(slot, 'hold')) {
          if (!duo) myHolds++;
          // the piece that comes back is not swapped again, and needs no second long look
          holdKey = pieceKey = `${s.mode}|${owner}|${me.pid + 1}`;
          target = null; boardKey = '';
          readyAt = now() + wait(200, 350);
          duoX = game.state().players[owner].piece?.x ?? duoX; duoSince = now(); duoMoved = false;
          return Math.max(30, readyAt - now());
        }
      }
    }

    if (duo) return duoTurn(s, piece);

    if (!target || bKey !== boardKey) {
      // Work the plan out again whenever the board changed (the partner locked a piece).
      boardKey = bKey;
      let reserve = null;
      const theirs = s.players[1 - slot]?.piece;
      if (theirs && T.reserveBest && T.reserveBest.includes(s.mode)) {
        const theirHalf = s.mode === 'split' ? (slot === 0 ? [SPLIT_DIVIDER_COL, COLS - 1] : [0, SPLIT_DIVIDER_COL - 1]) : null;
        const b = plan(s.board, theirs, { silhouette, half: theirHalf, tune: T });
        if (b) {
          let q = { ...theirs };
          for (let r = 0; r < 4 && q && q.rot !== b.rot; r++) q = rotateIn(s.board, q, theirHalf);
          if (q) reserve = pieceCells(dropIn(s.board, { ...q, x: b.x }, theirHalf));
        }
      }
      target = plan(s.board, piece, { partner, silhouette, half, tune: T, reserve });
      if (!target) { game.act(slot, 'drop'); return wait(300, 500); }
    }
    if (piece.rot !== target.rot) { if (!game.act(slot, 'rotate')) target = null; return wait(140, 230); }
    if (piece.x > target.x) { if (!game.act(slot, 'left')) target = null; return wait(90, 170); }
    if (piece.x < target.x) { if (!game.act(slot, 'right')) target = null; return wait(90, 170); }
    // In place. Ahead of the partner: let it fall and watch (the plan is redone if anything changes).
    if (patient(s)) return 110 * Math.max(speed, 0.2);
    game.act(slot, 'drop');
    pieceKey = null;
    return wait(150, 300);
  }

  // Duo: player 1 (the person) moves and drops the piece; the bot only turns it.
  // First it shows the rotation it likes best anywhere on the board, so the person
  // can find that shape a home. Once the person has parked the piece in a column,
  // it turns it only if another rotation is clearly better there.
  function duoTurn(s, piece) {
    if (!target) {
      if (!duoMoved) target = plan(s.board, piece, { tune: T });
      else {
        if (now() - duoSince < T.duoSettle * speed) return 60 * Math.max(speed, 0.2);
        const here = plan(s.board, piece, { fixedX: true, spins: 1, tune: T });
        const best = plan(s.board, piece, { fixedX: true, tune: T });
        target = best && (!here || best.score - here.score > T.duoMargin) ? best : { rot: piece.rot };
      }
      if (!target) target = { rot: piece.rot };
    }
    if (piece.rot !== target.rot) {
      if (!game.act(slot, 'rotate')) target = { rot: piece.rot };
      duoX = game.state().players[0].piece?.x ?? duoX; // a turn next to a wall can nudge it: that is not the person moving
      return wait(140, 230);
    }
    return 80 * Math.max(speed, 0.2);
  }

  timer = timers.setTimeout(think, 400 * speed);
  return {
    stop() { stopped = true; if (timer) timers.clearTimeout(timer); timer = null; },
  };
}
