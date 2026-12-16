// Local co-op: two players on one keyboard, run entirely in this browser.
// The same rules the server uses for the online game (see server.js: startGame,
// spawnPiece, lockPiece, resolveBoardOverlap, doHold, raiseGarbage, tick), for
// all six modes. It hands out a `state` object in the same shape the server
// sends, so the page draws it the same way. No DOM in here: it also runs in
// node for tests.
import { COLS, ROWS, TYPES, pieceCells, collides, tryMove, tryRotate, hardDropPos } from './shared.js';
import { pickSilhouette } from './architect.js';

export const LOCAL_MODES = ['shared', 'split', 'garbage', 'relay', 'duo', 'architect'];
const SPLIT_DIVIDER_COL = 5;
const GARBAGE_INTERVAL_MS = 10000;
const GARBAGE_COLOR = 8;
// Duo: one shared piece. Player 1 moves and drops it, player 2 rotates and holds.
const DUO_ACTIONS = [new Set(['left', 'right', 'down', 'drop']), new Set(['rotate', 'hold', 'down'])];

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

// onChange(state) is called after anything changes. `random`, `now` and the
// timer functions can be swapped out in tests.
export function createLocalGame({ onChange = () => {}, random = Math.random, timers = globalThis, now = Date.now } = {}) {
  const g = {
    mode: 'shared', board: emptyBoard(), running: false, gameOver: false,
    score: 0, lines: 0, quads: 0, level: 1, clearAnim: 0, startedAt: 0,
    active: 0,            // relay: whose turn it is
    nextGarbageAt: 0,     // garbage: when the next row rises
    silhouette: null, architectLevel: 1, architectWinAt: 0, architectResetAt: 0,
    players: [0, 1].map(() => ({ piece: null, hold: null, holdUsed: false, queue: [], bag: [], score: 0, pid: 0, color: null })),
  };
  let tickTimer = null;
  let pausedGarbageLeft = null;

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

  function stopTimer() { if (tickTimer) { timers.clearInterval(tickTimer); tickTimer = null; } }
  function endGame() {
    g.gameOver = true;
    g.running = false;
    stopTimer();
  }
  // Architect has no game over: a full board is wiped and the same shape tried again.
  function architectReset() {
    g.board = emptyBoard();
    g.architectResetAt = now();
  }

  function spawn(slot, forcedType = null) {
    const p = g.players[slot];
    fillQueue(p);
    const type = forcedType ?? p.queue.shift();
    fillQueue(p);
    let x;
    if (g.mode === 'split') x = slot === 0 ? 1 : 6;
    else if (g.mode === 'relay' || g.mode === 'duo') x = 3; // one piece at a time: centre
    else x = slot === 0 ? 2 : 5;
    const piece = { type, rot: 0, x, y: 0 };
    let bad = blocked(piece, slot);
    if (bad && g.mode === 'architect') { architectReset(); bad = false; }
    if (bad) { endGame(); return null; }
    p.pid++;
    return piece;
  }

  // A piece that overlaps blocks (the partner just locked there, or garbage
  // rose into it) is pushed up; if it leaves the board entirely the game is over.
  function liftOutOfBlocks(slot) {
    const p = g.players[slot];
    while (pieceCells(p.piece).some(([x, y]) => y >= 0 && y < ROWS && x >= 0 && x < COLS && g.board[y][x])) {
      p.piece = { ...p.piece, y: p.piece.y - 1 };
      if (pieceCells(p.piece).every(([, y]) => y < 0)) {
        if (g.mode === 'architect') { architectReset(); p.piece = spawn(slot); return false; }
        p.piece = null; endGame(); return false;
      }
    }
    return true;
  }

  function restartTick() {
    stopTimer();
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
    for (let r = ROWS - 1; r >= 0 && g.mode !== 'architect'; r--) {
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
      if (cleared === 4) g.quads += 1; // four rows at once, shown on the result card
      const newLevel = 1 + Math.floor(g.lines / 10);
      if (newLevel !== g.level) { g.level = newLevel; restartTick(); }
      g.clearAnim = now();
    }
    const other = g.players[1 - slot];
    if (other.piece) liftOutOfBlocks(1 - slot);
    if (!g.running) return;
    p.holdUsed = false;

    if (g.mode === 'architect' && g.silhouette) {
      const done = g.silhouette.cells.every(([x, y]) => y >= 0 && y < ROWS && x >= 0 && x < COLS && g.board[y][x]);
      if (done) {
        const bonus = 500 * g.architectLevel;
        g.score += bonus;
        p.score += bonus;
        g.architectLevel += 1;
        g.silhouette = pickSilhouette(g.architectLevel);
        g.board = emptyBoard();
        g.architectWinAt = now();
        for (let s = 0; s < 2; s++) { g.players[s].holdUsed = false; g.players[s].piece = spawn(s); }
        return;
      }
    }

    if (g.mode === 'relay') {
      p.piece = null;
      g.active = 1 - slot;
      g.players[g.active].piece = spawn(g.active);
    } else if (g.mode === 'duo') {
      g.players[0].piece = spawn(0);
    } else {
      p.piece = spawn(slot);
    }
  }

  // Garbage Survival: a row with one gap rises from the bottom.
  function raiseGarbage() {
    if (g.board[0].some((v) => v)) { endGame(); return; }
    g.board.shift();
    const row = Array(COLS).fill(GARBAGE_COLOR);
    row[Math.floor(random() * COLS)] = 0;
    g.board.push(row);
    for (let slot = 0; slot < 2 && g.running; slot++) if (g.players[slot].piece) liftOutOfBlocks(slot);
    g.nextGarbageAt = now() + GARBAGE_INTERVAL_MS;
  }

  // Gravity: every falling piece drops one row; one that can't is locked.
  function tick() {
    if (!g.running) return;
    if (g.mode === 'garbage' && now() >= g.nextGarbageAt) raiseGarbage();
    for (let slot = 0; slot < 2 && g.running; slot++) {
      const p = g.players[slot];
      if (!p.piece) continue;
      const next = move(p.piece, slot, 0, 1);
      if (next) p.piece = next; else lock(slot);
    }
    onChange(state());
  }

  function silhouetteProgress() {
    if (!g.silhouette) return { filled: 0, total: 0 };
    let filled = 0;
    for (const [x, y] of g.silhouette.cells) if (y >= 0 && y < ROWS && x >= 0 && x < COLS && g.board[y][x]) filled++;
    return { filled, total: g.silhouette.cells.length, name: g.silhouette.name };
  }

  function state() {
    const arch = g.mode === 'architect';
    return {
      type: 'state', local: true, code: 'LOCAL', mode: g.mode, board: g.board,
      players: g.players.map((p, slot) => ({
        id: `local${slot}`, slot,
        piece: p.piece ? { ...p.piece } : null,
        hold: p.hold, next: p.queue.slice(0, 3), score: p.score, pid: p.pid,
        away: false, lastSeq: 0, color: p.color,
      })),
      running: g.running, paused: false, gameOver: g.gameOver,
      score: g.score, lines: g.lines, quads: g.quads, level: g.level, playerCount: 2,
      clearAnim: g.clearAnim, tickMs: tickMs(),
      nextGarbageAt: g.mode === 'garbage' ? g.nextGarbageAt : null,
      activeSlot: g.mode === 'relay' ? g.active : null,
      silhouette: arch && g.silhouette ? g.silhouette.cells : null,
      silhouetteProgress: arch ? silhouetteProgress() : null,
      architectLevel: arch ? g.architectLevel : null,
      architectWinAt: arch ? g.architectWinAt : null,
      architectResetAt: arch ? g.architectResetAt : null,
    };
  }

  return {
    state,
    get startedAt() { return g.startedAt; },

    start(mode = g.mode) {
      g.mode = LOCAL_MODES.includes(mode) ? mode : 'shared';
      Object.assign(g, { board: emptyBoard(), running: true, gameOver: false, score: 0, lines: 0, quads: 0, level: 1, clearAnim: 0, startedAt: now(),
        active: 0, nextGarbageAt: 0, silhouette: null, architectLevel: 1, architectWinAt: 0, architectResetAt: 0 });
      pausedGarbageLeft = null;
      if (g.mode === 'architect') g.silhouette = pickSilhouette(1);
      if (g.mode === 'garbage') g.nextGarbageAt = now() + GARBAGE_INTERVAL_MS;
      for (const p of g.players) Object.assign(p, { bag: shuffle(TYPES), queue: [], hold: null, holdUsed: false, score: 0, piece: null });
      for (const p of g.players) fillQueue(p);
      if (g.mode === 'relay' || g.mode === 'duo') g.players[0].piece = spawn(0);
      else for (let slot = 0; slot < 2 && g.running; slot++) g.players[slot].piece = spawn(slot);
      if (g.running) restartTick();
      onChange(state());
    },

    stop() {
      g.running = false;
      stopTimer();
    },

    // Freeze the falling (the tab went out of view) and carry on later.
    pause() {
      if (!tickTimer) return;
      stopTimer();
      if (g.mode === 'garbage') pausedGarbageLeft = Math.max(0, g.nextGarbageAt - now());
    },
    resume() {
      if (!g.running || tickTimer) return;
      if (pausedGarbageLeft != null) { g.nextGarbageAt = now() + pausedGarbageLeft; pausedGarbageLeft = null; }
      restartTick();
      onChange(state());
    },

    setColor(slot, color) { g.players[slot].color = color; onChange(state()); },

    // action: left | right | down | rotate | drop | hold, pressed by player `slot`.
    // Returns true if something changed.
    act(slot, action) {
      if (!g.running || !tickTimer) return false;
      let owner = slot; // whose piece the key moves
      if (g.mode === 'relay') { if (slot !== g.active) return false; }
      else if (g.mode === 'duo') { if (!DUO_ACTIONS[slot]?.has(action)) return false; owner = 0; }
      const p = g.players[owner];
      if (!p?.piece) return false;
      let changed = true;
      if (action === 'left' || action === 'right' || action === 'down') {
        const next = move(p.piece, owner, action === 'left' ? -1 : action === 'right' ? 1 : 0, action === 'down' ? 1 : 0);
        if (next) p.piece = next; else changed = false;
      } else if (action === 'rotate') {
        const next = rotate(p.piece, owner);
        if (next) p.piece = next; else changed = false;
      } else if (action === 'drop') {
        p.piece = dropPos(p.piece, owner);
        lock(owner);
      } else if (action === 'hold') {
        if (p.holdUsed) changed = false;
        else {
          const cur = p.piece.type;
          const swap = p.hold;
          p.hold = cur;
          p.piece = spawn(owner, swap);
          p.holdUsed = true;
        }
      } else changed = false;
      if (changed) onChange(state());
      return changed;
    },
  };
}
