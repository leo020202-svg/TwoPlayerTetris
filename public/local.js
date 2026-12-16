// Local co-op: two players on one keyboard, run entirely in this browser.
// The same rules the server uses for the online game (see server.js: startGame,
// spawnPiece, lockPiece, resolveBoardOverlap, doHold), for the Shared and Split
// modes. It hands out a `state` object in the same shape the server sends, so the
// page draws it the same way. No DOM in here: it also runs in node for tests.
import { COLS, ROWS, TYPES, pieceCells, collides, tryMove, tryRotate, hardDropPos } from './shared.js';

export const LOCAL_MODES = ['shared', 'split'];
const SPLIT_DIVIDER_COL = 5;

const emptyBoard = () => Array.from({ length: ROWS }, () => Array(COLS).fill(0));
const halfOf = (slot) => (slot === 0 ? [0, SPLIT_DIVIDER_COL - 1] : [SPLIT_DIVIDER_COL, COLS - 1]);

// Split: a piece must stay on the board, off other blocks, and mostly in its own half.
function collidesInHalf(board, piece, hMin, hMax) {
  const cells = pieceCells(piece);
  let outside = 0;
  for (const [x, y] of cells) {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && board[y][x]) return true;
    if (x < hMin || x > hMax) outside++;
  }
  return outside * 2 > cells.length;
}

// onChange(state) is called after anything changes. `random` and the timer
// functions can be swapped out in tests.
export function createLocalGame({ onChange = () => {}, random = Math.random, timers = globalThis } = {}) {
  const g = {
    mode: 'shared', board: emptyBoard(), running: false, gameOver: false,
    score: 0, lines: 0, level: 1, clearAnim: 0, startedAt: 0,
    players: [0, 1].map(() => ({ piece: null, hold: null, holdUsed: false, queue: [], bag: [], score: 0, pid: 0, color: null })),
  };
  let tickTimer = null;

  const shuffle = (arr) => {
    const a = arr.slice();
    for (let i = a.length - 1; i > 0; i--) { const j = Math.floor(random() * (i + 1)); [a[i], a[j]] = [a[j], a[i]]; }
    return a;
  };
  const fillQueue = (p) => {
    while (p.queue.length < 4) {
      if (!p.bag.length) p.bag = shuffle(TYPES);
      p.queue.push(p.bag.shift());
    }
  };
  const tickMs = () => Math.max(200, 650 - (g.level - 1) * 50);
  const blocked = (piece, slot) => (g.mode === 'split' ? collidesInHalf(g.board, piece, ...halfOf(slot)) : collides(g.board, piece));

  function move(piece, slot, dx, dy) {
    if (g.mode !== 'split') return tryMove(g.board, piece, dx, dy);
    const next = { ...piece, x: piece.x + dx, y: piece.y + dy };
    return blocked(next, slot) ? null : next;
  }
  function rotate(piece, slot) {
    if (g.mode !== 'split') return tryRotate(g.board, piece);
    const next = { ...piece, rot: (piece.rot + 1) % 4 };
    for (const kx of [0, -1, 1, -2, 2]) {
      const test = { ...next, x: next.x + kx };
      if (!blocked(test, slot)) return test;
    }
    return null;
  }
  function dropPos(piece, slot) {
    if (g.mode !== 'split') return hardDropPos(g.board, piece);
    let p = piece;
    for (;;) { const next = move(p, slot, 0, 1); if (!next) return p; p = next; }
  }

  function endGame() {
    g.gameOver = true;
    g.running = false;
    if (tickTimer) { timers.clearInterval(tickTimer); tickTimer = null; }
  }

  function spawn(slot, forcedType = null) {
    const p = g.players[slot];
    fillQueue(p);
    const type = forcedType ?? p.queue.shift();
    fillQueue(p);
    const x = g.mode === 'split' ? (slot === 0 ? 1 : 6) : (slot === 0 ? 2 : 5);
    const piece = { type, rot: 0, x, y: 0 };
    if (blocked(piece, slot)) { endGame(); return null; }
    p.pid++;
    return piece;
  }

  // A piece that overlaps blocks (the partner just locked there) is pushed up;
  // if it leaves the board entirely the game is over.
  function liftOutOfBlocks(slot) {
    const p = g.players[slot];
    while (pieceCells(p.piece).some(([x, y]) => y >= 0 && y < ROWS && x >= 0 && x < COLS && g.board[y][x])) {
      p.piece = { ...p.piece, y: p.piece.y - 1 };
      if (pieceCells(p.piece).every(([, y]) => y < 0)) { p.piece = null; endGame(); return false; }
    }
    return true;
  }

  function restartTick() {
    if (tickTimer) timers.clearInterval(tickTimer);
    tickTimer = timers.setInterval(tick, tickMs());
  }

  function lock(slot) {
    const p = g.players[slot];
    if (!p.piece) return;
    if (!liftOutOfBlocks(slot)) return;
    for (const [x, y] of pieceCells(p.piece)) {
      if (y >= 0 && y < ROWS && x >= 0 && x < COLS) g.board[y][x] = 100 + slot;
    }
    let cleared = 0;
    for (let r = ROWS - 1; r >= 0; r--) {
      if (g.board[r].every((v) => v !== 0)) {
        g.board.splice(r, 1);
        g.board.unshift(Array(COLS).fill(0));
        cleared++;
        r++;
      }
    }
    if (cleared) {
      const pts = [0, 100, 300, 500, 800][cleared] * g.level;
      p.score += pts;
      g.score += pts;
      g.lines += cleared;
      const newLevel = 1 + Math.floor(g.lines / 10);
      if (newLevel !== g.level) { g.level = newLevel; restartTick(); }
      g.clearAnim = Date.now();
    }
    const other = g.players[1 - slot];
    if (other.piece && !liftOutOfBlocks(1 - slot)) return;
    p.holdUsed = false;
    p.piece = spawn(slot);
  }

  // Gravity: both pieces fall one row; one that can't is locked.
  function tick() {
    if (!g.running) return;
    for (let slot = 0; slot < 2 && g.running; slot++) {
      const p = g.players[slot];
      if (!p.piece) continue;
      const next = move(p.piece, slot, 0, 1);
      if (next) p.piece = next; else lock(slot);
    }
    onChange(state());
  }

  function state() {
    return {
      type: 'state', local: true, code: 'LOCAL', mode: g.mode, board: g.board,
      players: g.players.map((p, slot) => ({
        id: `local${slot}`, slot,
        piece: p.piece ? { ...p.piece } : null,
        hold: p.hold, next: p.queue.slice(0, 3), score: p.score, pid: p.pid,
        away: false, lastSeq: 0, color: p.color,
      })),
      running: g.running, paused: false, gameOver: g.gameOver,
      score: g.score, lines: g.lines, level: g.level, playerCount: 2,
      clearAnim: g.clearAnim, tickMs: tickMs(),
      nextGarbageAt: null, activeSlot: null, silhouette: null, silhouetteProgress: null,
      architectLevel: null, architectWinAt: null, architectResetAt: null,
    };
  }

  return {
    state,
    get startedAt() { return g.startedAt; },

    start(mode = g.mode) {
      g.mode = LOCAL_MODES.includes(mode) ? mode : 'shared';
      Object.assign(g, { board: emptyBoard(), running: true, gameOver: false, score: 0, lines: 0, level: 1, clearAnim: 0, startedAt: Date.now() });
      for (const p of g.players) Object.assign(p, { bag: shuffle(TYPES), queue: [], hold: null, holdUsed: false, score: 0, piece: null });
      for (let slot = 0; slot < 2 && g.running; slot++) g.players[slot].piece = spawn(slot);
      restartTick();
      onChange(state());
    },

    stop() {
      g.running = false;
      if (tickTimer) { timers.clearInterval(tickTimer); tickTimer = null; }
    },

    // Freeze the falling (the tab went out of view) and carry on later.
    pause() { if (tickTimer) { timers.clearInterval(tickTimer); tickTimer = null; } },
    resume() { if (g.running && !tickTimer) restartTick(); },

    setColor(slot, color) { g.players[slot].color = color; onChange(state()); },

    // action: left | right | down | rotate | drop | hold. Returns true if something changed.
    act(slot, action) {
      const p = g.players[slot];
      if (!g.running || !p?.piece) return false;
      let changed = true;
      if (action === 'left' || action === 'right' || action === 'down') {
        const next = move(p.piece, slot, action === 'left' ? -1 : action === 'right' ? 1 : 0, action === 'down' ? 1 : 0);
        if (next) p.piece = next; else changed = false;
      } else if (action === 'rotate') {
        const next = rotate(p.piece, slot);
        if (next) p.piece = next; else changed = false;
      } else if (action === 'drop') {
        p.piece = dropPos(p.piece, slot);
        lock(slot);
      } else if (action === 'hold') {
        if (p.holdUsed) changed = false;
        else {
          const cur = p.piece.type;
          const swap = p.hold;
          p.hold = cur;
          p.piece = spawn(slot, swap);
          p.holdUsed = true;
        }
      } else changed = false;
      if (changed) onChange(state());
      return changed;
    },
  };
}
