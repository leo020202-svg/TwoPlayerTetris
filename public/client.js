import { createLocalGame, LOCAL_MODES } from './local.js';
import { createBot } from './bot.js';
import {
  COLS, ROWS, COLOR_INDEX,
  pieceCells, ghostCells,
  tryMove as sharedTryMove,
  tryRotate as sharedTryRotate,
  hardDropPos,
} from './shared.js';
import { drawResultCard } from './card.js';

const BLOCK = 30;

// Shown inside another page (the itch.io embed): use the compact layout in
// style.css so the buttons, the scores and the whole board fit in the frame.
const framed = (() => { try { return window.self !== window.top; } catch { return true; } })();
if (framed) document.documentElement.classList.add('framed');

// Laptops and desktops: style.css sizes the board from --board-top (how far down
// the page the board starts, under the buttons and scores) so the whole board
// shows when the page opens.
// Measured to the top of the game row, so a mode banner above the board
// (Split, Relay...) is counted too. Written only when it changes, one frame
// later, so a resize can't feed back into itself (ResizeObserver loop).
let boardTopPx = -1;
let boardTopFrame = 0;
function measureBoardTop() {
  const area = document.querySelector('.gameArea');
  if (!area) return;
  const top = Math.round(area.getBoundingClientRect().top + scrollY);
  if (top === boardTopPx) return;
  boardTopPx = top;
  document.documentElement.style.setProperty('--board-top', `${top}px`);
}
function queueBoardTop() {
  if (boardTopFrame) return;
  boardTopFrame = requestAnimationFrame(() => { boardTopFrame = 0; measureBoardTop(); });
}
measureBoardTop();
addEventListener('resize', queueBoardTop);
if (window.ResizeObserver) {
  const ro = new ResizeObserver(queueBoardTop);
  for (const sel of ['.site-header', '.room-bar', '.mode-bar', '.topstats', '#modeBanner']) { const el = document.querySelector(sel); if (el) ro.observe(el); }
}
const SPLIT_DIVIDER_COL = 5;

const canvas1 = document.getElementById('board');
const ctx1 = canvas1.getContext('2d');
const canvas2 = document.getElementById('board2');
if (canvas2) canvas2.hidden = true;

const LOCKED_COLORS = [
  '#05080f',
  '#4ccfff', '#ffd93d', '#c77dff', '#7ae582', '#ff5c7a', '#5c7aff', '#ff9f43',
  '#6b7280',
];

const DEFAULT_PLAYER_COLORS = ['#4ccfff', '#ff4d6d'];

const COLOR_PRESETS = [
  '#4ccfff', '#ff4d6d', '#ffd93d', '#7ae582',
  '#c77dff', '#ff9f43', '#5c7aff', '#f8f8f8',
];

const COLOR_NAMES = {
  '#4ccfff': 'Cyan', '#ff4d6d': 'Pink', '#ffd93d': 'Yellow', '#7ae582': 'Green',
  '#c77dff': 'Purple', '#ff9f43': 'Orange', '#5c7aff': 'Blue', '#f8f8f8': 'White',
};

const isTouchDevice = matchMedia('(pointer: coarse)').matches;

// Each screen picks both colours for itself, in the two player boxes: its own
// player's (also sent to the friend, who sees it unless they picked another)
// and the other player's.
const sameColor = (a, b) => String(a || '').toLowerCase() === String(b || '').toLowerCase();
function mySlotForColors() { return state?.local ? 0 : (mySlot === 1 ? 1 : 0); }
function playerColor(slot) {
  const mineSlot = mySlotForColors();
  const mine = chosenColor || (state?.local ? null : state?.players?.[mineSlot]?.color) || DEFAULT_PLAYER_COLORS[mineSlot];
  if (slot === mineSlot) return mine;
  const theirs = partnerColor || (state?.local ? null : state?.players?.[slot]?.color) || DEFAULT_PLAYER_COLORS[slot] || '#fff';
  // Two players in one colour can't be told apart: fall back to a default that differs.
  return sameColor(theirs, mine) ? DEFAULT_PLAYER_COLORS.find((c) => !sameColor(c, mine)) : theirs;
}

const SHAPES_PREVIEW = {
  I: [[1,1,1,1]],
  O: [[1,1],[1,1]],
  T: [[0,1,0],[1,1,1]],
  S: [[0,1,1],[1,1,0]],
  Z: [[1,1,0],[0,1,1]],
  J: [[1,0,0],[1,1,1]],
  L: [[0,0,1],[1,1,1]],
};

const MODE_BLURBS = {
  shared: 'Shared field: one board, pieces pass through each other mid-flight.',
  split: 'Split: one board, divided down the middle. P1 plays the left 5 columns, P2 the right 5. Fill full 10-wide rows together to clear lines.',
  garbage: 'Garbage Survival: every 10 seconds, a new garbage row rises from the bottom. Keep the stack down.',
  relay: 'Relay: one piece at a time. Control alternates after every lock.',
  duo: 'Duo Controls: one shared piece. P1 moves and hard-drops, P2 rotates and holds.',
  architect: 'Architect: fill the dashed target silhouette together. No win/lose — rows never clear, and a full board is simply wiped.',
};

let myId = null;
let mySlot = -1;
let myCode = '----';
let state = null;
let lastClearAnim = 0;
let flashUntil = 0;
let lastArchitectWinAt = 0;
let architectCelebrateUntil = 0;
let lastArchitectResetAt = 0;
let architectResetUntil = 0;

let myPredicted = null;
let myPid = null; // the server's number for the piece myPredicted stands for
let gameOverAt = 0;
let inputSeq = 0;
let lastSentSeq = 0;
// Duo: my moves the server has not confirmed yet, as { seq, action }.
let duoPending = [];
let lastWasGameOver = false;
let lastWasRunning = false;
let roundStartAt = 0;
let roundMode = null;
let pendingDrop = false;
let pendingDropTimer = null;
let localGravityInterval = null;
let localGravityMs = null;
let lastSavedKey = null;
let playerName = (localStorage.getItem('tetrisPlayerName') || '').slice(0, 20);

const LEADERBOARD_KEY = 'tetrisLeaderboard';
const MAX_LEADERBOARD = 50;

const MODE_LABELS = {
  shared: 'Shared',
  split: 'Split',
  garbage: 'Garbage',
  relay: 'Relay',
  duo: 'Duo',
  architect: 'Architect',
};

const roomCodeEl = document.getElementById('roomCode');
const roomMsgEl = document.getElementById('roomMsg');
const joinInput = document.getElementById('joinInput');
const joinForm = document.getElementById('joinForm');
const copyBtn = document.getElementById('copyCode');
if (isTouchDevice && navigator.share) {
  for (const id of ['copyCode', 'botInvite']) { const b = document.getElementById(id); if (b) b.textContent = 'SHARE INVITE LINK'; }
  copyBtn.setAttribute('aria-label', 'Share an invite link to your room');
}
const newRoomBtn = document.getElementById('newRoomBtn');
const modeSharedBtn = document.getElementById('modeShared');
const modeSplitBtn = document.getElementById('modeSplit');
const modeGarbageBtn = document.getElementById('modeGarbage');
const modeRelayBtn = document.getElementById('modeRelay');
const modeDuoBtn = document.getElementById('modeDuo');
const modeArchitectBtn = document.getElementById('modeArchitect');
const modeBannerEl = document.getElementById('modeBanner');
const controlsDefaultEl = document.getElementById('controlsDefault');
const controlsLocalEl = document.getElementById('controlsLocal');
const localBtn = document.getElementById('localBtn');
const onlineBtn = document.getElementById('onlineBtn');
const controlsDuoEl = document.getElementById('controlsDuo');
const modeBlurbEl = document.getElementById('modeBlurb');
const gameAreaEl = document.querySelector('.gameArea');
const nameInput = document.getElementById('nameInput');
const leaderboardBody = document.getElementById('leaderboardBody');
const clearLeaderboardBtn = document.getElementById('clearLeaderboard');
let chosenColor = localStorage.getItem('tetrisPlayerColor') || null;   // my pieces
let partnerColor = localStorage.getItem('tetrisPartnerColor') || null; // how I see the other player's
// The colour dot in each player box opens that player's palette.
const colorUi = [0, 1].map((slot) => ({ dot: document.getElementById(`p${slot + 1}Color`), palette: document.getElementById(`p${slot + 1}Palette`), name: document.querySelector(`#p${slot + 1}Panel .player-name`) }));

if (nameInput) nameInput.value = playerName;
nameInput?.addEventListener('keydown', (e) => { if (e.key === 'Enter') nameInput.blur(); });
// The name goes to the other player in the room (it's shown in their game and on
// the result picture). The server passes it on and doesn't keep it.
let nameTimer = null;
function sendName() { send({ type: 'setName', name: (playerName || '').trim().slice(0, 20) }); }
nameInput?.addEventListener('input', () => {
  playerName = nameInput.value.slice(0, 20);
  localStorage.setItem('tetrisPlayerName', playerName);
  clearTimeout(nameTimer);
  nameTimer = setTimeout(sendName, 400);
});
clearLeaderboardBtn?.addEventListener('click', () => {
  if (!confirm('Clear your best scores on this device? This cannot be undone.')) return;
  localStorage.removeItem(LEADERBOARD_KEY);
  try { localStorage.removeItem(BEST_KEY); } catch {}
  bests = {};
  renderBests();
  updateHUD();
});

// ---- best score in each mode, kept in this browser ----
// Modes differ a lot in how many points they give, so one high score for all
// of them would always be a Shared score. Architect has no game over and its
// points come from bonuses, so it keeps the highest level reached instead.
const BEST_KEY = 'tptBestByMode';
const MODE_ORDER = ['shared', 'split', 'garbage', 'relay', 'duo', 'architect'];
function readBests() {
  try {
    const saved = JSON.parse(localStorage.getItem(BEST_KEY) || 'null');
    if (saved && typeof saved === 'object') return saved;
  } catch {}
  // First time: rebuild the records from the saved list of finished games.
  const rebuilt = {};
  for (const e of readLeaderboard()) {
    if (!e || !MODE_LABELS[e.mode] || e.mode === 'architect' || !(e.score > 0)) continue;
    if (!rebuilt[e.mode] || e.score > rebuilt[e.mode].score) rebuilt[e.mode] = { score: e.score, lines: e.lines || 0, ts: e.ts || Date.now() };
  }
  try { localStorage.setItem(BEST_KEY, JSON.stringify(rebuilt)); } catch {}
  return rebuilt;
}
let bests = readBests();
function saveBests() { try { localStorage.setItem(BEST_KEY, JSON.stringify(bests)); } catch {} }
function bestScore(mode) { return bests[mode]?.score || 0; }
function bestLevel() { return bests.architect?.level || 0; }
// The record as it stood when the current round began, to spot a new best.
let roundBestMode = null;
let roundBestBefore = 0;
let roundIsNewBest = false;
let bestTableMode = null;

function newBestLine() {
  if (!roundIsNewBest || !state || state.mode === 'architect') return null;
  const label = MODE_LABELS[state.mode] || state.mode;
  return roundBestBefore > 0 ? `New best in ${label}` : `Your first ${label} score`;
}

setCanvasSize(canvas1, BLOCK);
document.getElementById('highScore').textContent = bestScore('shared');
renderBests();
buildColorSwatches();

function buildColorSwatches() {
  colorUi.forEach(({ dot, palette }, slot) => {
    if (!dot || !palette) return;
    for (const c of COLOR_PRESETS) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'color-swatch';
      btn.style.background = c;
      btn.dataset.color = c;
      btn.title = COLOR_NAMES[c] || c;
      btn.setAttribute('aria-label', `${COLOR_NAMES[c] || c} pieces`);
      // blur: so Space / Enter go to the game afterwards, not the swatch
      btn.addEventListener('click', () => { pickColor(slot, c); btn.blur(); });
      palette.appendChild(btn);
    }
  });
  updateColorUi();
}

// Dots, names and the ticked swatch follow the colours in use. A colour the
// other player has is not offered.
function updateColorUi() {
  colorUi.forEach(({ dot, palette, name }, slot) => {
    if (!dot || !palette) return;
    const own = playerColor(slot), other = playerColor(1 - slot);
    dot.style.background = own;
    if (name) name.style.color = own;
    // The player's box edge in the same colour, as soft as the default edges.
    const panel = name?.closest('.player-panel');
    if (panel) panel.style.borderColor = `color-mix(in srgb, ${own} 45%, transparent)`;
    for (const el of palette.querySelectorAll('.color-swatch')) {
      el.classList.toggle('selected', sameColor(el.dataset.color, own));
      el.setAttribute('aria-pressed', String(sameColor(el.dataset.color, own)));
      el.disabled = sameColor(el.dataset.color, other);
    }
  });
}

function pickColor(slot, c) {
  if (slot === mySlotForColors()) {
    chosenColor = c;
    localStorage.setItem('tetrisPlayerColor', c);
    send({ type: 'setColor', color: c });
  } else {
    partnerColor = c;
    localStorage.setItem('tetrisPartnerColor', c);
  }
  updateColorUi();
  scheduleRender();
  updateHUD();
}

// A random ID kept in this browser so the site's own stats can tell a returning
// player from a new one. It is not linked to a name or anything else.
function playerKey() {
  try {
    let k = localStorage.getItem('tptPlayer');
    if (!/^[a-f0-9]{32}$/.test(k || '')) {
      k = Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
      localStorage.setItem('tptPlayer', k);
    }
    return k;
  } catch { return ''; }
}

// An invite link (?room=ABCD) joins that room as soon as we're connected.
const inviteCode = (new URLSearchParams(location.search).get('room') || '').toUpperCase().trim();
let inviteHandled = !/^[A-Z2-9]{4}$/.test(inviteCode);
let inviteJoinPending = false;

function inviteLink(code) {
  return `${location.origin}/?room=${code}`;
}

// A random token for this tab (kept for the tab's lifetime, reloads included).
// If the connection drops, the server holds this tab's place in the room for a
// while and gives it back to a new connection carrying the same token.
function seatToken() {
  const fresh = () => Array.from(crypto.getRandomValues(new Uint8Array(16)), (b) => b.toString(16).padStart(2, '0')).join('');
  try {
    let k = sessionStorage.getItem('tptSeat');
    if (!/^[a-f0-9]{32}$/.test(k || '')) { k = fresh(); sessionStorage.setItem('tptSeat', k); }
    return k;
  } catch { return fresh(); }
}

const wsProto = location.protocol === 'https:' ? 'wss:' : 'ws:';
const wsQuery = new URLSearchParams({ p: playerKey(), k: seatToken(), s: location.search.slice(0, 300), r: document.referrer.slice(0, 300) });
const RECONNECT_FOR_MS = 10 * 60_000; // as long as the server keeps a lone player's room
let ws = null;
let offline = true;        // no working connection right now
let offlineSince = 0;
let reconnectTimer = null;
let reconnectTries = 0;
let gaveUp = false;
let everConnected = false;
let localGame = null;
let bot = null;        // the computer partner while someone plays with a bot (a local game too)   // the local co-op engine while two people play on this keyboard
let serverState = null; // the online room's latest state, kept while local co-op is on

// ---- health report: how the game runs on this device (no personal data) ----
// Counts since the last report; sent to the server every minute while connected.
const health = { errors: 0, errorMsgs: [], corrections: 0, moves: 0, reconnects: 0, longTasks: 0, pings: [],
  // how people play: invite and share presses, keyboard or buttons, time to the first move
  invites: 0, inviteShare: 0, shareSheet: 0, shareDownload: 0, keysMoves: 0, touchMoves: 0, firstMoves: [] };
let screenSent = false;
let firstMoveFrom = 0; // when the current round with a friend started, until the first move
function noteError(msg) {
  health.errors++;
  const m = String(msg || 'unknown').replace(/https?:\/\/\S+/g, '').slice(0, 120);
  if (health.errorMsgs.length < 3 && !health.errorMsgs.includes(m)) health.errorMsgs.push(m);
}
window.addEventListener('error', (e) => noteError(e.message));
window.addEventListener('unhandledrejection', (e) => noteError(e.reason?.message || e.reason));
try {
  // Moments the page froze for 200 ms or more (Chrome and Android; Safari doesn't report these).
  new PerformanceObserver((list) => { for (const t of list.getEntries()) if (t.duration >= 200) health.longTasks++; })
    .observe({ type: 'longtask', buffered: false });
} catch {}
let lastHealthSent = 0;
function sendHealth() {
  if (!ws || ws.readyState !== 1) return;
  if (Date.now() - lastHealthSent < 31_000) return; // keep counting; it goes with the next one
  lastHealthSent = Date.now();
  const h = health;
  if (!h.errors && !h.corrections && !h.moves && !h.reconnects && !h.longTasks && !h.pings.length && !h.invites && !h.shareSheet && !h.shareDownload && !h.keysMoves && !h.touchMoves && !h.firstMoves.length && screenSent) return;
  ws.send(JSON.stringify({ type: 'health', errors: h.errors, errorMsgs: h.errorMsgs, corrections: h.corrections, moves: h.moves,
    reconnects: h.reconnects, longTasks: h.longTasks, pings: h.pings.slice(0, 20), touch: isTouchDevice,
    invites: h.invites, inviteShare: h.inviteShare, shareSheet: h.shareSheet, shareDownload: h.shareDownload,
    keysMoves: h.keysMoves, touchMoves: h.touchMoves, firstMoves: h.firstMoves.slice(0, 5),
    screen: screenSent ? undefined : screenBucket() }));
  screenSent = true;
  Object.assign(h, { errors: 0, errorMsgs: [], corrections: 0, moves: 0, reconnects: 0, longTasks: 0, pings: [],
    invites: 0, inviteShare: 0, shareSheet: 0, shareDownload: 0, keysMoves: 0, touchMoves: 0, firstMoves: [] });
}
function screenBucket() {
  const w = window.innerWidth;
  return w < 400 ? '<400' : w < 768 ? '400-767' : w < 1280 ? '768-1279' : w < 1600 ? '1280-1599' : '1600+';
}
setInterval(sendHealth, 60_000); // the server takes at most one every 30 s per connection
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') sendHealth(); });
// Round-trip time to the server, every 10 s while playing.
setInterval(() => {
  if (ws?.readyState === 1 && state?.running && !document.hidden) ws.send(JSON.stringify({ type: 'rtt', t: performance.now() }));
}, 10_000);

function connect() {
  if (gaveUp) return;
  if (ws && (ws.readyState === 0 || ws.readyState === 1)) return;
  clearTimeout(reconnectTimer);
  reconnectTimer = null;
  let sock;
  try { sock = new WebSocket(`${wsProto}//${location.host}/?${wsQuery}`); }
  catch { reconnectTimer = setTimeout(connect, 3000); return; }
  ws = sock;
  sock.addEventListener('message', onServerMessage);
  sock.addEventListener('close', (e) => {
    if (ws !== sock) return;
    goOffline();
    if (e.code === 4001) {
      gaveUp = true;
      if (!localGame) setStatus('This game was opened in another tab. Refresh to play here.');
      return;
    }
    if (Date.now() - offlineSince > RECONNECT_FOR_MS) {
      gaveUp = true;
      if (!localGame) setStatus('Disconnected. Refresh to reconnect.');
      return;
    }
    if (!localGame) setStatus('Connection lost. Reconnecting…'); // a local game doesn't need the connection
    const delay = [300, 1000, 2000, 3000][reconnectTries] ?? 5000;
    reconnectTries++;
    reconnectTimer = setTimeout(connect, delay);
  });
}

// Freeze the game on this side until the server answers again.
function goOffline() {
  offline = true;
  if (!offlineSince) offlineSince = Date.now();
  stopAllRepeats();
  if (localGravityInterval) { clearInterval(localGravityInterval); localGravityInterval = null; localGravityMs = null; }
  scheduleRender();
}

// Coming back to the tab (or back online) retries at once instead of waiting
// for the next timer; phones throttle timers in background tabs.
function reconnectNow() {
  if (document.visibilityState === 'hidden') return;
  if (!ws || ws.readyState > 1) connect();
}
document.addEventListener('visibilitychange', reconnectNow);
window.addEventListener('pageshow', reconnectNow);
window.addEventListener('online', reconnectNow);

function onServerMessage(e) {
  if (e.target !== ws) return;
  const msg = JSON.parse(e.data);
  if (msg.type === 'rtt') {
    const ms = Math.round(performance.now() - msg.t);
    if (ms >= 0 && ms < 30_000 && health.pings.length < 20) health.pings.push(ms);
    return;
  }
  if (msg.type === 'welcome') {
    sendTouched(); // a key or tap before the connection was up
    // Only a welcome after a lost connection is a reconnect; joining a friend's room
    // also sends a welcome, and must not say "Reconnected".
    const wasOffline = everConnected && offline;
    everConnected = true;
    offline = false;
    offlineSince = 0;
    reconnectTries = 0;
    if (wasOffline) {
      health.reconnects++;
      // During local co-op the connection is only in the background: say nothing.
      if (!localGame) setRoomMsg(msg.resumed ? 'Reconnected' : 'Reconnected, but your old room had closed. This is a new room.', msg.resumed ? 'info' : 'error', msg.resumed ? 2500 : undefined);
    }
    myId = msg.id;
    mySlot = msg.slot;
    myCode = msg.code;
    roomCodeEl.textContent = myCode;
    resetInviteLink();
    if (myCode === inviteCode) inviteJoinPending = false;
    document.getElementById('p1You').hidden = !!localGame || mySlot !== 0;
    document.getElementById('p2You').hidden = !!localGame || mySlot !== 1;
    myPredicted = null;
    myPid = null;
    inputSeq = 0;
    lastSentSeq = 0;
    duoPending = [];
    if (chosenColor) send({ type: 'setColor', color: chosenColor });
    if ((playerName || '').trim()) sendName();
    if (!wasOffline) setRoomMsg('');
    if (!inviteHandled) {
      inviteHandled = true;
      if (inviteCode !== myCode) { inviteJoinPending = true; send({ type: 'join', code: inviteCode }); }
      // Drop ?room= from the address bar so a refresh or a copied URL doesn't
      // try to join an old room.
      try { history.replaceState(null, '', location.pathname); } catch {}
    }
  } else if (msg.type === 'error') {
    setRoomMsg(inviteJoinPending
      ? `${msg.message}: that invite link has ended. Ask your friend to send a new one.`
      : msg.message, 'error');
    inviteJoinPending = false;
  } else if (msg.type === 'state') {
    serverState = msg;
    if (localGame) {
      // Playing on one keyboard: the online room waits in the background, unless
      // the friend it was waiting for arrives.
      // (Last messages from a room we just walked out of don't count.)
      if (msg.playerCount === 2 && msg.running && msg.code !== localLeftCode) leaveLocal('Your friend joined, so the online game started.', 'friend');
      return;
    }
    applyState(msg);
  }
}

// Take a game state (from the server, or from the local co-op engine) and show it.
function applyState(msg) {
  {
    state = msg;
    applyModeLayout(state.mode);
    if (!state.local && state.code && state.code !== myCode) {
      myCode = state.code;
      roomCodeEl.textContent = myCode;
      resetInviteLink();
    }
    if (state.clearAnim && state.clearAnim !== lastClearAnim) {
      lastClearAnim = state.clearAnim;
      flashUntil = performance.now() + 220;
    }
    if (state.architectWinAt && state.architectWinAt !== lastArchitectWinAt) {
      lastArchitectWinAt = state.architectWinAt;
      architectCelebrateUntil = performance.now() + 1800;
    }
    if (state.architectResetAt && state.architectResetAt !== lastArchitectResetAt) {
      lastArchitectResetAt = state.architectResetAt;
      architectResetUntil = performance.now() + 1800;
    }
    // per-mode records: note the record at the start of each round, then keep
    // the record up to date as the score climbs
    if (state.running && (!lastWasRunning || state.mode !== roundBestMode)) {
      roundBestMode = state.mode;
      roundBestBefore = state.mode === 'architect' ? bestLevel() : bestScore(state.mode);
      roundIsNewBest = false;
    }
    if (state.mode === 'architect') {
      const lvl = state.architectLevel || 1;
      if (state.running && lvl > bestLevel()) { bests.architect = { level: lvl, ts: Date.now() }; saveBests(); renderBests(); }
    } else if (MODE_LABELS[state.mode] && state.score > 0) {
      if (state.score > bestScore(state.mode)) {
        bests[state.mode] = { score: state.score, lines: state.lines || 0, ts: Date.now() };
        saveBests(); renderBests();
      }
      if (state.mode === roundBestMode && state.score > roundBestBefore) roundIsNewBest = true;
    }
    if (state.gameOver && !lastWasGameOver) {
      gameOverAt = Date.now();
      saveScoreEntry();
    }
    if (!state.gameOver && lastWasGameOver) {
      lastSavedKey = null;
    }
    lastWasGameOver = !!state.gameOver;
    // On phones the controls sit above the board; bring the play area into view
    // when a round starts.
    // A round is starting: if the cursor is still in the name box, the game
    // keys would type letters instead of moving pieces.
    if (state.running && !lastWasRunning && document.activeElement === nameInput) nameInput.blur();
    // The same on a laptop screen too short to show the whole board under the
    // room and mode bars.
    // Also when the board's top is above the screen, e.g. after scrolling down
    // to the scores and restarting.
    const boardBox = canvas1.getBoundingClientRect();
    if (state.running && !lastWasRunning && (isTouchDevice || boardBox.bottom > innerHeight || boardBox.top < 0)) {
      document.querySelector('.topstats')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
    }
    if ((state.running && !lastWasRunning) || state.mode !== roundMode) { roundStartAt = Date.now(); roundMode = state.mode; }
    if (state.running && !lastWasRunning && !state.local && state.playerCount === 2) firstMoveFrom = Date.now();
    lastWasRunning = !!state.running;
    countBotPieces(state);
    if (state.local && state.gameOver) reportLocalRound('end', 'gameover');
    reconcileMyPiece();
    setupLocalGravity();
    resolveLocalOverlapIfNeeded();
    scheduleRender();
    updateHUD();
  }
}

function applyModeLayout(mode) {
  const modes = ['shared', 'split', 'garbage', 'relay', 'duo', 'architect'];
  for (const m of modes) gameAreaEl.classList.remove(`mode-${m}`);
  gameAreaEl.classList.add(`mode-${mode}`);
  gameAreaEl.classList.remove('split');

  if (canvas2) canvas2.hidden = true;
  setCanvasSize(canvas1, BLOCK);

  [modeSharedBtn, modeSplitBtn, modeGarbageBtn, modeRelayBtn, modeDuoBtn, modeArchitectBtn]
    .forEach(b => { if (b) { b.classList.remove('active'); b.setAttribute('aria-pressed', 'false'); } });
  const activeBtn = {
    shared: modeSharedBtn, split: modeSplitBtn,
    garbage: modeGarbageBtn, relay: modeRelayBtn,
    duo: modeDuoBtn, architect: modeArchitectBtn,
  }[mode];
  if (activeBtn) { activeBtn.classList.add('active'); activeBtn.setAttribute('aria-pressed', 'true'); }

  const local = !!state?.local && !bot; // with a bot, one person plays: the usual controls
  controlsDefaultEl.hidden = local || mode === 'duo';
  controlsDuoEl.hidden = local || mode !== 'duo';
  if (controlsLocalEl) controlsLocalEl.hidden = !local;
  const duoLocal = local && mode === 'duo';
  document.getElementById('controlsLocalAll')?.toggleAttribute('hidden', duoLocal);
  document.getElementById('controlsLocalDuo')?.toggleAttribute('hidden', !duoLocal);

  modeBlurbEl.textContent = MODE_BLURBS[mode] || '';
}

function setCanvasSize(c, block) {
  // Setting a canvas's size wipes it and rebuilds its memory, even to the same
  // value, and this runs on every server message: only do it when it changes.
  if (c.width === COLS * block && c.height === ROWS * block) return;
  c.width = COLS * block;
  c.height = ROWS * block;
  c.style.width = (COLS * block) + 'px';
  c.style.height = (ROWS * block) + 'px';
}

function myBoard() {
  return state?.board ?? null;
}

function halfBoundsForSlot(slot) {
  return slot === 0 ? [0, SPLIT_DIVIDER_COL - 1] : [SPLIT_DIVIDER_COL, COLS - 1];
}

function reconcileMyPiece() {
  if (state?.local) { myPredicted = null; clearPendingDrop(); return; } // nothing to predict: the game runs right here
  if (state?.mode === 'duo') {
    // One shared piece that the server moves. To make my own keys show at once,
    // take the server's piece and put back on top every move of mine it has not
    // confirmed yet. The partner's moves and the falling arrive with the server's piece.
    const slot0 = state.players.find(p => p.slot === 0);
    const me = state.players.find(p => p.id === myId);
    const srv = slot0?.piece;
    if (!srv || !state.running) { myPredicted = srv ? { ...srv } : null; duoPending = []; clearPendingDrop(); return; }
    if (slot0.pid !== myPid || state.paused) { duoPending = []; clearPendingDrop(); myPid = slot0.pid; }
    const seen = me?.lastSeq || 0;
    duoPending = duoPending.filter(m => m.seq > seen);
    let p = { type: srv.type, rot: srv.rot, x: srv.x, y: srv.y };
    for (const m of duoPending) p = duoApply(p, m.action);
    myPredicted = p;
    return;
  }
  if (state?.mode === 'relay') {
    if (state.activeSlot !== mySlot) { myPredicted = null; clearPendingDrop(); return; }
    const me = state.players.find(p => p.id === myId);
    const srv = me?.piece;
    if (!srv) { myPredicted = null; return; }
    if (!myPredicted || me.pid !== myPid || (me.lastSeq || 0) >= lastSentSeq) {
      if (me.pid !== myPid) clearPendingDrop();
      myPredicted = { type: srv.type, rot: srv.rot, x: srv.x, y: srv.y };
      myPid = me.pid;
    }
    return;
  }
  // Client-authoritative modes (shared / split / garbage / architect):
  // we only adopt the server's piece position when the server's piece number
  // changes (= it just spawned a fresh piece for us after a lock, hold,
  // restart or level-up). For ongoing movement the client owns the piece
  // outright, eliminating mid-flight snap-backs.
  const me = state.players.find(p => p.id === myId);
  if (!me?.piece) { myPredicted = null; clearPendingDrop(); return; }
  const srv = me.piece;
  // While the game is paused (a player is reconnecting) the server ignores moves,
  // so a move sent just before the pause reached us may not have counted: take
  // the server's position again.
  if (!myPredicted || me.pid !== myPid || state.paused) {
    myPredicted = { type: srv.type, rot: srv.rot, x: srv.x, y: srv.y };
    myPid = me.pid;
    clearPendingDrop();
    return;
  }
  // Self-check: once the server has handled every move we sent, its copy of the
  // piece and ours must be the same. They can differ when the server refused a
  // move we had already shown (the other player's piece locked there first, more
  // likely with a slow connection). Take the server's copy, or the piece would
  // land somewhere else than drawn.
  if (!pendingDrop && (me.lastSeq || 0) === lastSentSeq
      && (srv.x !== myPredicted.x || srv.y !== myPredicted.y || srv.rot !== myPredicted.rot)) {
    health.corrections++;
    myPredicted = { type: srv.type, rot: srv.rot, x: srv.x, y: srv.y };
  }
}

function duoApply(piece, action) {
  const board = myBoard();
  if (!board) return piece;
  if (action === 'left') return sharedTryMove(board, piece, -1, 0) || piece;
  if (action === 'right') return sharedTryMove(board, piece, 1, 0) || piece;
  if (action === 'down') return sharedTryMove(board, piece, 0, 1) || piece;
  if (action === 'rotate') return sharedTryRotate(board, piece) || piece;
  if (action === 'drop') return hardDropPos(board, piece);
  return piece;
}

function resolveLocalOverlapIfNeeded() {
  // After a board change we may overlap newly raised garbage / opponent locks.
  if (state?.mode === 'duo' || state?.mode === 'relay') return;
  if (!myPredicted || !state?.board) return;
  const board = state.board;
  let bumped = 0;
  while (pieceCells(myPredicted).some(([x, y]) =>
    y >= 0 && y < ROWS && x >= 0 && x < COLS && board[y][x]
  )) {
    myPredicted = { ...myPredicted, y: myPredicted.y - 1 };
    bumped++;
    if (pieceCells(myPredicted).every(([, y]) => y < 0)) {
      send({ type: 'gameOver' });
      myPredicted = null;
      return;
    }
    if (bumped > ROWS) break;
  }
  if (bumped > 0) sendPieceUpdate();
}

function sendPieceUpdate() {
  if (state?.mode === 'duo' || state?.mode === 'relay') return;
  if (!myPredicted) return;
  inputSeq++;
  lastSentSeq = inputSeq;
  send({ type: 'piece', piece: { ...myPredicted }, pid: myPid, seq: inputSeq });
}

function setupLocalGravity() {
  const isClientAuth = state?.mode && state.mode !== 'duo' && state.mode !== 'relay';
  const wantRunning = !!(state?.running && !state.paused && !offline && state?.tickMs && myPredicted && isClientAuth);
  if (!wantRunning) {
    if (localGravityInterval) { clearInterval(localGravityInterval); localGravityInterval = null; localGravityMs = null; }
    return;
  }
  if (state.tickMs !== localGravityMs) {
    if (localGravityInterval) clearInterval(localGravityInterval);
    localGravityMs = state.tickMs;
    localGravityInterval = setInterval(localGravityTick, state.tickMs);
  }
}

function localGravityTick() {
  if (!state?.running || state.paused || offline || !myPredicted) return;
  if (state.mode === 'duo' || state.mode === 'relay') return;
  if (pendingDrop) return;
  const next = localTryMove(myPredicted, 0, 1);
  if (next) {
    myPredicted = next;
    inputSeq++;
    lastSentSeq = inputSeq;
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'down', seq: inputSeq, pid: myPid }));
    scheduleRender();
  } else {
    pendingDrop = true;
    if (pendingDropTimer) clearTimeout(pendingDropTimer);
    pendingDropTimer = setTimeout(() => { pendingDrop = false; pendingDropTimer = null; }, 1500);
    inputSeq++;
    lastSentSeq = inputSeq;
    if (ws.readyState === 1) ws.send(JSON.stringify({ type: 'drop', seq: inputSeq, pid: myPid }));
  }
}

function clearPendingDrop() {
  pendingDrop = false;
  if (pendingDropTimer) { clearTimeout(pendingDropTimer); pendingDropTimer = null; }
}


function send(payload) {
  if (!ws || ws.readyState !== 1) return;
  const obj = typeof payload === 'string' ? { type: payload } : payload;
  const action = obj.type;
  if (['left','right','down','rotate','drop','hold'].includes(action)) {
    inputSeq++;
    lastSentSeq = inputSeq;
    obj.seq = inputSeq;
    // Which piece this move is for (not in Relay, where the server goes by whose turn it is).
    if (state?.mode !== 'relay' && myPid != null) obj.pid = myPid;
  }
  ws.send(JSON.stringify(obj));
}

// Invite: on phones open the share sheet, elsewhere copy a link that drops the
// friend straight into this room.
copyBtn.addEventListener('click', async () => {
  if (botPlayedHere) sendBotEvent('invite'); // inviting a friend during or after a bot game
  health.invites++;
  if (!/^[A-Z2-9]{4}$/.test(myCode)) return;
  const link = inviteLink(myCode);
  if (isTouchDevice && navigator.share) {
    try {
      health.inviteShare++;
      await navigator.share({ title: 'Two Player Tetris', text: `Play co-op with me, room ${myCode}:`, url: link });
      showInviteLink(link);
      return;
    } catch (err) {
      if (err?.name === 'AbortError') return;
    }
  }
  if (await copyText(link)) {
    showInviteLink(link);
  } else {
    setRoomMsg(`Copy failed. Send your friend: ${link}`, 'error');
  }
});

// After inviting, the button turns into a field showing the link that was
// copied (with a tick), next to the code. Click the field to copy again.
// A new room brings the button back.
const inviteSets = [['copyCode', 'inviteLink'], ['botInvite', 'botInviteLink']]
  .map((ids) => ids.map((id) => document.getElementById(id)));
let shownLinkCode = '';
function showInviteLink(link) {
  shownLinkCode = myCode;
  for (const [btn, box] of inviteSets) {
    if (!btn || !box) continue;
    btn.hidden = true; box.hidden = false;
    const input = box.querySelector('input');
    input.value = link.replace(/^https?:\/\//, '');
    // As wide as the link (the field shrinks, cutting the end, only if it must).
    const g = (showInviteLink.ctx ??= document.createElement('canvas').getContext('2d'));
    g.font = getComputedStyle(input).font;
    input.style.width = `${Math.ceil(g.measureText(input.value).width) + 2}px`;
  }
}
function resetInviteLink() {
  if (!shownLinkCode || shownLinkCode === myCode) return;
  shownLinkCode = '';
  for (const [btn, box] of inviteSets) if (btn && box) { btn.hidden = false; box.hidden = true; }
}
for (const [, box] of inviteSets) {
  box?.addEventListener('click', async () => {
    const input = box.querySelector('input');
    input.select();
    if (await copyText(inviteLink(myCode))) { box.classList.add('flash'); setTimeout(() => box.classList.remove('flash'), 400); }
    input.blur(); // so the game keys work again
  });
}

// Copy text to the clipboard. Inside a game portal's frame (itch.io) the
// Clipboard API is blocked, so fall back to the old select-and-copy way.
async function copyText(text) {
  try { await navigator.clipboard.writeText(text); return true; } catch {}
  const area = document.createElement('textarea');
  area.value = text;
  area.setAttribute('readonly', '');
  area.style.position = 'fixed';
  area.style.opacity = '0';
  document.body.appendChild(area);
  area.select();
  let ok = false;
  try { ok = document.execCommand('copy'); } catch {}
  area.remove();
  return ok;
}

joinForm.addEventListener('submit', (e) => {
  e.preventDefault();
  const code = joinInput.value.trim().toUpperCase();
  if (!/^[A-Z2-9]{4}$/.test(code)) { setRoomMsg('Enter a 4-letter code', 'error'); return; }
  send({ type: 'join', code });
  joinInput.value = '';
  joinInput.blur();
});

newRoomBtn?.addEventListener('click', () => {
  send({ type: 'newRoom' });
  setRoomMsg('New room created', 'info', 1500);
});

// Changing mode restarts the game for both players, so ask first if a game
// with something on the board is under way.
function pickMode(mode) {
  if (localGame) {
    if (!LOCAL_MODES.includes(mode)) return;
    if (state?.mode === mode) return;
    const underWay = state?.running && (state.score > 0 || state.board?.some(row => row.some(v => v)));
    if (underWay && !confirm('Switch mode? This ends the current game.')) return;
    setRoomMsg('');
    startLocalRound(mode);
    return;
  }
  if (state?.mode === mode) return;
  const gameUnderWay = state?.running && state.playerCount === 2
    && (state.score > 0 || state.board?.some(row => row.some(v => v)));
  if (gameUnderWay && !confirm('Switch mode? This ends the current game for both of you.')) return;
  send({ type: 'setMode', mode });
}
modeSharedBtn.addEventListener('click', () => pickMode('shared'));
modeSplitBtn.addEventListener('click', () => pickMode('split'));
modeGarbageBtn.addEventListener('click', () => pickMode('garbage'));
modeRelayBtn.addEventListener('click', () => pickMode('relay'));
modeDuoBtn.addEventListener('click', () => pickMode('duo'));
modeArchitectBtn.addEventListener('click', () => pickMode('architect'));

joinInput.addEventListener('input', () => {
  joinInput.value = joinInput.value.toUpperCase().replace(/[^A-Z2-9]/g, '').slice(0, 4);
});

const DAS_MS = 140;
const ARR_MS = 40;
const SOFT_DROP_REPEAT = 35;
const keyTimers = {};

function canControl() {
  if (mySlot < 0 || !state?.running || state.paused || offline) return false;
  if (state.mode === 'relay' && state.activeSlot !== mySlot) return false;
  if (!myBoard()) return false;
  return true;
}

function isDuoActionAllowed(action) {
  if (state?.mode !== 'duo') return true;
  const allowedP1 = new Set(['left', 'right', 'down', 'drop']);
  const allowedP2 = new Set(['rotate', 'hold', 'down']);
  return mySlot === 0 ? allowedP1.has(action) : allowedP2.has(action);
}

function wouldCollideInHalf(board, piece, hMin, hMax) {
  const cells = pieceCells(piece);
  let outside = 0;
  for (const [x, y] of cells) {
    if (x < 0 || x >= COLS || y >= ROWS) return true;
    if (y >= 0 && board[y][x]) return true;
    if (x < hMin || x > hMax) outside++;
  }
  if (outside * 2 > cells.length) return true;
  return false;
}

function localTryMove(piece, dx, dy) {
  if (state?.mode === 'split') {
    const [hMin, hMax] = halfBoundsForSlot(mySlot);
    const next = { ...piece, x: piece.x + dx, y: piece.y + dy };
    return wouldCollideInHalf(myBoard(), next, hMin, hMax) ? null : next;
  }
  return sharedTryMove(myBoard(), piece, dx, dy);
}

function localTryRotate(piece) {
  if (state?.mode === 'split') {
    const [hMin, hMax] = halfBoundsForSlot(mySlot);
    const next = { ...piece, rot: (piece.rot + 1) % 4 };
    for (const kx of [0, -1, 1, -2, 2]) {
      const test = { ...next, x: next.x + kx };
      if (!wouldCollideInHalf(myBoard(), test, hMin, hMax)) return test;
    }
    return null;
  }
  return sharedTryRotate(myBoard(), piece);
}

function localHardDrop(piece) {
  if (state?.mode === 'split') {
    let p = piece;
    while (true) {
      const next = localTryMove(p, 0, 1);
      if (!next) break;
      p = next;
    }
    return p;
  }
  return hardDropPos(myBoard(), piece);
}

function attemptLocalMove(dx, dy) {
  if (!canControl() || !myPredicted || pendingDrop) return false;
  if (state.mode === 'duo') return false;
  const next = localTryMove(myPredicted, dx, dy);
  if (next) { myPredicted = next; return true; }
  return false;
}

function attemptLocalRotate() {
  if (!canControl() || !myPredicted || pendingDrop) return false;
  if (state.mode === 'duo') return false;
  const next = localTryRotate(myPredicted);
  if (next) { myPredicted = next; return true; }
  return false;
}

function attemptLocalHardDrop() {
  if (!canControl() || !myPredicted || pendingDrop) return false;
  if (state.mode === 'duo') return false;
  pendingDrop = true;
  if (pendingDropTimer) clearTimeout(pendingDropTimer);
  pendingDropTimer = setTimeout(() => { pendingDrop = false; pendingDropTimer = null; }, 1500);
  // Show the piece landed right away instead of waiting for the server's answer.
  myPredicted = localHardDrop(myPredicted);
  return true;
}

function doMove(action) {
  if (firstMoveFrom && !localGame) { if (health.firstMoves.length < 5) health.firstMoves.push(Date.now() - firstMoveFrom); firstMoveFrom = 0; }
  // Playing with a bot (also on phones): the buttons steer player 1 of the local game.
  if (localGame) { if (bot) localAct(0, action); return; }
  if (!isDuoActionAllowed(action)) return;
  if (!canControl() || !myPredicted) return;
  health.moves++;
  // Duo: the server moves the shared piece. Send the key and show it at once;
  // reconcileMyPiece keeps it on screen until the server confirms it. A move that
  // looks blocked here is still sent: the partner may have turned the piece already.
  if (state.mode === 'duo') {
    if (pendingDrop) return;
    if (action === 'drop') {
      pendingDrop = true;
      if (pendingDropTimer) clearTimeout(pendingDropTimer);
      pendingDropTimer = setTimeout(() => { pendingDrop = false; pendingDropTimer = null; }, 1500);
    }
    send(action);
    if (action !== 'hold') {
      duoPending.push({ seq: inputSeq, action });
      myPredicted = duoApply(myPredicted, action);
      scheduleRender();
    }
    return;
  }
  if (pendingDrop) return;
  let moved = false;
  if (action === 'left') moved = attemptLocalMove(-1, 0);
  else if (action === 'right') moved = attemptLocalMove(1, 0);
  else if (action === 'down') moved = attemptLocalMove(0, 1);
  else if (action === 'rotate') moved = attemptLocalRotate();
  else if (action === 'drop') moved = attemptLocalHardDrop();
  else if (action === 'hold') moved = true; // the server allows one hold per piece
  // Where this browser owns its piece, a move that was blocked here must not
  // reach the server, or the two copies of the piece drift apart.
  if (!moved && state.mode !== 'relay') return;
  send(action);
  if (moved) scheduleRender();
}

function startRepeat(key, action, softDrop = false, run = () => doMove(action)) {
  stopRepeat(key);
  run();
  const delay = softDrop ? SOFT_DROP_REPEAT : DAS_MS;
  keyTimers[key] = {
    timeout: setTimeout(() => {
      keyTimers[key] = {
        interval: setInterval(run, softDrop ? SOFT_DROP_REPEAT : ARR_MS),
      };
    }, delay),
  };
}

function stopRepeat(key) {
  const t = keyTimers[key];
  if (!t) return;
  if (t.timeout) clearTimeout(t.timeout);
  if (t.interval) clearInterval(t.interval);
  delete keyTimers[key];
}

function stopAllRepeats() { for (const k of Object.keys(keyTimers)) stopRepeat(k); }

document.addEventListener('keydown', (e) => {
  const tag = document.activeElement?.tagName;
  if (tag === 'INPUT' || tag === 'TEXTAREA') return;
  if (state?.gameOver && (e.key === 's' || e.key === 'S') && canShareResult()) { e.preventDefault(); shareResult(); return; }
  if (localGame) { if (LOCAL_KEYS[e.code] && !e.repeat) health.keysMoves++; localKeyDown(e); return; }
  if (state?.gameOver && (e.key === 'Enter' || e.key === 'r' || e.key === 'R')) {
    send({ type: 'restart' }); return;
  }
  if (mySlot < 0) return;
  const k = e.key;
  const isGameKey = ['ArrowLeft', 'ArrowRight', 'ArrowDown', 'ArrowUp', ' ', 'a', 'A', 'd', 'D', 's', 'S', 'w', 'W', 'c', 'C', 'Shift'].includes(k);
  if (!isGameKey) return;
  // Also on the browser's own key repeats, or holding Down / Space scrolls the page.
  if (k !== 'Shift') e.preventDefault();
  if (e.repeat) return;
  health.keysMoves++;
  if (k === 'ArrowLeft'  || k === 'a' || k === 'A') startRepeat('L', 'left');
  else if (k === 'ArrowRight' || k === 'd' || k === 'D') startRepeat('R', 'right');
  else if (k === 'ArrowDown'  || k === 's' || k === 'S') startRepeat('D', 'down', true);
  else if (k === 'ArrowUp'    || k === 'w' || k === 'W') doMove('rotate');
  else if (k === ' ') doMove('drop');
  else doMove('hold');
});

document.addEventListener('keyup', (e) => {
  const lk = LOCAL_KEYS[e.code];
  if (lk) stopRepeat(`local${bot ? 0 : lk[0]}${lk[1]}`); // with a bot, both key sets steer player 1
  const k = e.key;
  if (k === 'ArrowLeft'  || k === 'a' || k === 'A') stopRepeat('L');
  else if (k === 'ArrowRight' || k === 'd' || k === 'D') stopRepeat('R');
  else if (k === 'ArrowDown'  || k === 's' || k === 'S') stopRepeat('D');
});

window.addEventListener('blur', stopAllRepeats);

// On-screen buttons for phones and tablets. Move and soft drop auto-repeat while
// held, like the arrow keys.
const touchControlsEl = document.getElementById('touchControls');
const TOUCH_REPEAT = { left: ['tL', false], right: ['tR', false], down: ['tD', true] };

function showTouchControls() {
  if (touchControlsEl) touchControlsEl.hidden = false;
}

if (touchControlsEl) {
  if (isTouchDevice) showTouchControls();
  window.addEventListener('touchstart', showTouchControls, { once: true, passive: true });

  for (const btn of touchControlsEl.querySelectorAll('.touch-btn')) {
    const action = btn.dataset.action;
    const repeat = TOUCH_REPEAT[action];
    const release = () => {
      btn.classList.remove('pressed');
      if (repeat) stopRepeat(repeat[0]);
    };
    btn.addEventListener('pointerdown', (e) => {
      health.touchMoves++;
      e.preventDefault();
      btn.setPointerCapture?.(e.pointerId);
      btn.classList.add('pressed');
      if (state?.gameOver) { if (canRestartNow()) { if (localGame) startLocalRound(); else send({ type: 'restart' }); } return; }
      if (mySlot < 0) return;
      if (repeat) startRepeat(repeat[0], action, repeat[1]);
      else doMove(action);
    });
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointercancel', release);
    btn.addEventListener('lostpointercapture', release);
    btn.addEventListener('contextmenu', (e) => e.preventDefault());
  }
}

// A tap in the first moment after game over is almost always a leftover from
// playing, so it doesn't restart: the players get to see the result first.
function canRestartNow() {
  return Date.now() - gameOverAt > 1200;
}

canvas1.addEventListener('pointerdown', () => {
  if (!state?.gameOver || !canRestartNow()) return;
  if (localGame) startLocalRound(); else send({ type: 'restart' });
});

// ---- local co-op: two players on this keyboard, no second device ----
// What each player does, per mode (status line and controls panel).
const LOCAL_HINTS = {
  shared: 'Player 1: W A S D and Space. Player 2: arrow keys and Enter.',
  split: 'Player 1 has the left half (W A S D, Space), player 2 the right half (arrow keys, Enter).',
  garbage: 'Player 1: W A S D and Space. Player 2: arrow keys and Enter. Clear lines before the garbage reaches the top.',
  relay: 'One piece at a time, taking turns. Player 1: W A S D and Space. Player 2: arrow keys and Enter.',
  duo: 'One shared piece. Player 1 moves and drops it (A, D, S, Space). Player 2 rotates and holds it (Up, Down, right Shift).',
  architect: 'Fill the dashed shape together. Player 1: W A S D and Space. Player 2: arrow keys and Enter.',
};
// Player 1 has the left side of the keyboard, player 2 the arrow keys.
const LOCAL_KEYS = {
  KeyA: [0, 'left'], KeyD: [0, 'right'], KeyS: [0, 'down'], KeyW: [0, 'rotate'], Space: [0, 'drop'], KeyC: [0, 'hold'], ShiftLeft: [0, 'hold'],
  ArrowLeft: [1, 'left'], ArrowRight: [1, 'right'], ArrowDown: [1, 'down'], ArrowUp: [1, 'rotate'], Enter: [1, 'drop'], NumpadEnter: [1, 'drop'], ShiftRight: [1, 'hold'],
};

function localKeyDown(e) {
  if (state?.gameOver) {
    // S shares the result, as in the online game (the game-over screen says so).
    if (e.code === 'KeyS' && !e.repeat && canShareResult()) { e.preventDefault(); shareResult(); return; }
    if (e.code === 'KeyR' || e.code === 'Enter' || e.code === 'NumpadEnter') {
      e.preventDefault();
      // Enter is also player 2's drop key: a press left over from playing must not restart.
      if (!e.repeat && canRestartNow()) startLocalRound();
    }
    // The other game keys do nothing now, but must not scroll the page
    // (Space, the arrows) while someone is still pressing them.
    else if (LOCAL_KEYS[e.code] && !e.code.startsWith('Shift')) e.preventDefault();
    return;
  }
  const m = LOCAL_KEYS[e.code];
  if (!m) return;
  if (!e.code.startsWith('Shift')) e.preventDefault();
  if (e.repeat) return;
  const [keySlot, action] = m;
  const slot = bot ? 0 : keySlot; // with a bot partner, either set of keys steers player 1
  const run = () => { localAct(slot, action); }; // not counted in the health report's moves: those are for online play
  if (action === 'left' || action === 'right') startRepeat(`local${slot}${action}`, action, false, run);
  else if (action === 'down') startRepeat(`local${slot}down`, action, true, run);
  else run();
}

// Tell the server a local round started or ended, only so the stats can count them.
let localRoundOpen = false;
// Bot games also say how they ended, the score, and how many pieces each side
// placed, so the stats can show whether playing with the bot goes well.
// reason: gameover | stop | friend | keyboard | restart | mode | left
const botTally = { mine: 0, bots: 0, pids: [0, 0] };
function reportLocalRound(what, reason = 'restart') {
  if (what === 'end' && !localRoundOpen) return;
  if (what === 'end') localRoundOpen = false;
  if (!ws || ws.readyState !== 1 || !state) return;
  if (what === 'start') localRoundOpen = true;
  const msg = { type: 'localRound', what, mode: state.mode, kind: bot ? 'bot' : 'local' };
  if (what === 'end') msg.ms = Math.max(0, Date.now() - (localGame?.startedAt || Date.now()));
  if (bot && what === 'end') Object.assign(msg, { reason, score: state.score || 0, lines: state.lines || 0, mine: botTally.mine, bots: botTally.bots });
  // start from the new game's first pieces, so the very first drop is counted too
  if (bot && what === 'start') Object.assign(botTally, { mine: 0, bots: 0, pids: [0, 1].map((slot) => state.players?.[slot]?.pid || 0) });
  ws.send(JSON.stringify(msg));
}
// Pieces each side placed in a bot game: a new piece number means the last one landed (or was held).
function countBotPieces(s) {
  if (!bot || !s?.local) return;
  s.players.forEach((p, slot) => {
    if (p.pid > botTally.pids[slot]) { if (botTally.pids[slot] || p.pid > 1) { if (slot === 0) botTally.mine += p.pid - botTally.pids[slot]; else botTally.bots += p.pid - botTally.pids[slot]; } botTally.pids[slot] = p.pid; }
  });
}
function sendBotEvent(what) { if (ws?.readyState === 1) ws.send(JSON.stringify({ type: 'botEvent', what })); }
// A move in a local game. In a bot round the first one is told to the stats, so
// they can tell rounds the person played from rounds left to the bot.
let botMovedThisRound = false;
function localAct(slot, action) {
  if (bot && !botMovedThisRound) { botMovedThisRound = true; sendBotEvent('move'); }
  localGame?.act(slot, action);
}

// The page's first key, tap, click or scroll, told once to the stats: people who
// left alone without doing anything are counted apart from those who tried things.
let touchedPending = false, touchedSent = false, firstWhat = '', firstMs = 0;
function sendTouched() {
  if (!touchedPending || touchedSent || ws?.readyState !== 1) return;
  ws.send(JSON.stringify({ type: 'touched' }));
  ws.send(JSON.stringify({ type: 'first', what: firstWhat, ms: firstMs }));
  touchedSent = true;
}
// The first thing pressed, for the stats (what people do when they arrive alone).
// The server keeps only the words in its own list; anything else counts as 'other'.
function whatWasPressed(e) {
  const t = e.target instanceof Element ? e.target : null;
  const on = (sel) => !!t?.closest(sel);
  if (e.type === 'wheel') return 'scroll';
  if (e.type === 'keydown') {
    if (on('#nameInput')) return 'name';
    if (on('#joinForm')) return 'join';
    return on('input, textarea') ? 'typing' : 'key';
  }
  if (on('#copyCode, #inviteLink, #roomCode, #inviteCap, #botInvite, #botInviteLink, #botCode')) return 'invite';
  if (on('#joinForm')) return 'join';
  if (on('#botBtn')) return 'bot';
  if (on('#localBtn')) return 'keyboard';
  if (on('.mode-btn')) return 'mode';
  if (on('#touchControls, [data-action]')) return 'game buttons';
  if (on('#boardWrap')) return 'board';
  if (on('#nameInput')) return 'name';
  if (on('.color-swatches')) return 'colour';
  if (on('a[href]')) return 'link';
  // a touch on an empty part of the page is nearly always the start of a scroll
  if (e.pointerType === 'touch' || e.type === 'touchstart') return 'scroll';
  return 'other';
}
const FIRST_INPUTS = ['pointerdown', 'keydown', 'wheel', 'touchstart'];
function onFirstInput(e) {
  for (const t of FIRST_INPUTS) removeEventListener(t, onFirstInput, true);
  firstWhat = whatWasPressed(e);
  firstMs = Math.round(performance.now()); // since the page started opening
  touchedPending = true;
  sendTouched();
}
for (const t of FIRST_INPUTS) addEventListener(t, onFirstInput, { capture: true, passive: true });
let botPlayedHere = false; // this page has played with the bot: an invite afterwards counts as one the bot led to
// Closing the page in the middle of a bot game.
window.addEventListener('pagehide', () => { if (bot) reportLocalRound('end', 'left'); });

function startLocalRound(mode) {
  if (!localGame) return;
  reportLocalRound('end', mode && mode !== state?.mode ? 'mode' : 'restart');
  localGame.start(mode);
  botMovedThisRound = false;
  reportLocalRound('start');
}

let localLeftCode = null; // the online room left behind when local co-op started with a friend in it
// A computer partner for someone who arrives alone. The online room stays open
// meanwhile (with the invite controls), and a friend who joins takes over.
function enterBot() {
  if (localGame) return;
  if (state?.playerCount === 2) return; // a friend is already here
  sendBotEvent('click');
  botPlayedHere = true;
  localLeftCode = null;
  stopAllRepeats();
  localGame = createLocalGame({ onChange: applyState });
  bot = createBot(localGame, { slot: 1 });
  showPlayMode('bot');
  document.getElementById('p1You').hidden = true; // the panel itself says "You"
  document.getElementById('p2You').hidden = true;
  setRoomMsg('');
  startLocalRound(LOCAL_MODES.includes(state?.mode) ? state.mode : 'shared');
  botBtn?.blur();
  if (isTouchDevice) document.querySelector('.topstats')?.scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function enterLocal() {
  if (bot) leaveLocal('', 'keyboard'); // from the bot game straight to two people on this keyboard
  if (localGame || isTouchDevice) return;
  if (state?.playerCount === 2) {
    // A friend is in the online room: leave it for a fresh room, so they aren't left with a frozen partner.
    if (!confirm('Leave the online game with your friend and play on this keyboard?')) return;
    localLeftCode = state.code;
    send({ type: 'newRoom' });
  } else localLeftCode = null;
  stopAllRepeats();
  localGame = createLocalGame({ onChange: applyState });
  showPlayMode(true);
  document.getElementById('p1You').hidden = true;
  document.getElementById('p2You').hidden = true;
  setRoomMsg('');
  startLocalRound(LOCAL_MODES.includes(state?.mode) ? state.mode : 'shared');
  localBtn?.blur(); // or Space / Enter would press the button instead of dropping a piece
}

function leaveLocal(message = '', reason = 'stop') {
  if (!localGame) return;
  reportLocalRound('end', reason);
  stopAllRepeats();
  bot?.stop();
  bot = null;
  localGame.stop();
  localGame = null;
  showPlayMode(false);
  document.getElementById('p1You').hidden = mySlot !== 0;
  document.getElementById('p2You').hidden = mySlot !== 1;
  // Carry on from where the online room is: a game over there from earlier is
  // not a new one (it would be saved to the leaderboard a second time).
  lastWasGameOver = !!serverState?.gameOver;
  lastWasRunning = false;
  localBtn?.blur(); onlineBtn?.blur(); // or Enter would press a button and jump between the two
  if (serverState) applyState(serverState);
  else { state = null; ctx1.fillStyle = '#05080f'; ctx1.fillRect(0, 0, canvas1.width, canvas1.height); }
  setRoomMsg(message, 'info');
}

// Nobody can play a tab they can't see: the local game waits until it is back.
document.addEventListener('visibilitychange', () => {
  if (!localGame) return;
  if (document.hidden) { stopAllRepeats(); localGame.pause(); } else localGame.resume();
});

// The room bar shows the three ways to play while online; a local game only
// needs its keys and the way back.
// mode: false (online), true (two people on this keyboard) or 'bot'.
function showPlayMode(mode) {
  const local = mode === true;
  document.body.classList.toggle('local-mode', local);
  document.body.classList.toggle('bot-mode', mode === 'bot');
  const controls = document.getElementById('onlineControls'), note = document.getElementById('localNote'), botNote = document.getElementById('botNote');
  // The bar keeps the same three sections in every state; only the third one
  // changes, to say what is going on and offer the way back.
  if (controls) controls.hidden = false;
  if (note) note.hidden = true;
  if (botNote) botNote.hidden = true;
  const cap = document.getElementById('localCap'), way = document.getElementById('localWay');
  if (cap) cap.textContent = mode === 'bot' ? 'Playing with a bot' : local ? 'Two players on this keyboard' : 'Play together on one computer';
  if (localBtn) { localBtn.textContent = mode ? (mode === 'bot' ? 'STOP' : 'BACK TO ONLINE') : 'PLAY ON THIS KEYBOARD'; localBtn.hidden = isTouchDevice && mode !== 'bot'; }
  if (way) way.hidden = isTouchDevice && mode !== 'bot'; // phones have no keyboard for two, but need a way to stop the bot
}

const botBtn = document.getElementById('botBtn');
botBtn?.addEventListener('click', enterBot);
document.getElementById('botStopBtn')?.addEventListener('click', (e) => { leaveLocal(); e.currentTarget.blur(); });
document.getElementById('botInvite')?.addEventListener('click', (e) => { copyBtn.click(); e.currentTarget.blur(); });
// Shown over the waiting screen while nobody else is in the room.
function updateBotButton() {
  const code = document.getElementById('botCode');
  if (code && myCode) code.textContent = myCode;
  if (!botBtn) return;
  botBtn.hidden = !!localGame || !state || state.running || state.playerCount >= 2 || state.players?.some((p) => p.away);
}

// Phones have no keyboard for two, so that way to play isn't offered there.
if (isTouchDevice) { document.body.classList.add('touch'); document.getElementById('localWay').hidden = true; if (localBtn) localBtn.hidden = true; }
// The third section's button: start keyboard co-op, or end the keyboard / bot game.
localBtn?.addEventListener('click', () => { if (localGame) leaveLocal(); else enterLocal(); localBtn.blur(); });
onlineBtn?.addEventListener('click', () => { if (localGame) leaveLocal(); onlineBtn.blur(); });

let renderScheduled = false;
function scheduleRender() {
  if (renderScheduled) return;
  renderScheduled = true;
  requestAnimationFrame(() => { renderScheduled = false; render(); });
}

function ghostCellsClamped(board, piece, slot) {
  if (state?.mode === 'split') {
    const [hMin, hMax] = halfBoundsForSlot(slot);
    let dy = 0;
    while (!wouldCollideInHalf(board, { ...piece, y: piece.y + dy + 1 }, hMin, hMax)) dy++;
    return pieceCells({ ...piece, y: piece.y + dy });
  }
  return ghostCells(board, piece);
}

function render() {
  if (!state) return;
  const board = state.board;
  const ctx = ctx1;
  const c = canvas1;

  updateModeBanner();

  ctx.fillStyle = '#05080f';
  ctx.fillRect(0, 0, c.width, c.height);

  if (state.mode === 'architect' && state.silhouette) {
    for (const [x, y] of state.silhouette) {
      if (y < 0 || y >= ROWS || x < 0 || x >= COLS) continue;
      const filled = board?.[y]?.[x];
      drawSilhouetteCell(ctx, x, y, BLOCK, filled);
    }
  }

  if (board) {
    for (let r = 0; r < ROWS; r++) {
      for (let col = 0; col < COLS; col++) {
        const v = board[r][col];
        if (v) drawBlock(ctx, col * BLOCK, r * BLOCK, BLOCK, lockedCellColor(v), 'rgba(0,0,0,0.35)');
        else if (state.mode !== 'architect' || !isSilhouetteCell(col, r)) drawGridCell(ctx, col, r, BLOCK);
      }
    }
  }

  let pieces;
  if (state.mode === 'duo' || state.mode === 'relay') {
    const active = state.players.find(p => p.piece);
    // Duo: the one piece belongs to both players.
    pieces = active ? [{ piece: active.piece, slot: active.slot, isMe: state.mode === 'duo' || active.id === myId }] : [];
  } else {
    pieces = state.players.map(p => ({
      piece: p.piece, slot: p.slot, isMe: p.id === myId,
    }));
  }

  if (board) {
    // Local co-op: both pieces belong to this screen, so both are drawn bright
    // and straight from the game state.
    const local = !!state.local;
    for (const p of pieces) {
      const effective = (p.isMe && !local) ? myPredicted : p.piece;
      if (!effective) continue;
      const color = playerColor(p.slot);
      for (const [x, y] of ghostCellsClamped(board, effective, p.slot)) {
        if (y < 0) continue;
        drawGhost(ctx, x, y, color, BLOCK, !(p.isMe || local));
      }
    }

    for (const p of pieces) {
      const effective = (p.isMe && !local) ? myPredicted : p.piece;
      if (!effective) continue;
      const color = playerColor(p.slot);
      const isMe = p.isMe || local;
      const fill = isMe ? color : hexToRgba(color, 0.55);
      const stroke = isMe ? '#fff' : hexToRgba(color, 0.35);
      for (const [x, y] of pieceCells(effective)) {
        if (y < 0) continue;
        drawBlock(ctx, x * BLOCK, y * BLOCK, BLOCK, fill, stroke);
      }
    }
  }

  if (state.mode === 'split') drawDivider(ctx, c);

  if (performance.now() < flashUntil) {
    const alpha = (flashUntil - performance.now()) / 220;
    ctx.fillStyle = `rgba(255,255,255,${alpha * 0.35})`;
    ctx.fillRect(0, 0, c.width, c.height);
    scheduleRender();
  }

  if (performance.now() < architectCelebrateUntil) {
    drawArchitectCelebration(ctx, c, state.architectLevel);
    scheduleRender();
  }
  else if (state.mode === 'architect' && performance.now() < architectResetUntil) {
    overlayOn(ctx, c, 'BOARD FULL', 'Wiped clean. Try this shape again!');
    scheduleRender();
  }

  const friendAway = state.players.some(p => p.away && p.id !== myId);
  if (offline && !state.local) {
    overlayOn(ctx, c, 'CONNECTION LOST', gaveUp ? 'Refresh the page to play again' : 'Reconnecting…');
  }
  else if (state.paused) {
    overlayOn(ctx, c, 'PAUSED', 'Your friend lost connection. Waiting for them…');
  }
  else if (state.gameOver) {
    overlayOn(ctx, c, 'GAME OVER', isTouchDevice ? 'Tap to restart'
      : canShareResult() ? 'R to restart  ·  S to share the result' : 'Press R or Enter to restart', newBestLine());
  }
  else if (!state.running && friendAway) {
    overlayOn(ctx, c, 'ALMOST THERE', 'Waiting for your friend to reconnect…');
  }
  else if (!state.running && state.playerCount < 2) {
    // On phones the board starts low on the first screen, so the waiting text
    // and PLAY WITH A BOT sit at its top there (style.css: .touch .board-cta).
    overlayOn(ctx, c, 'Waiting for player 2', 'Invite a friend, or play with a bot', null, isTouchDevice ? WAIT_TOP_TOUCH : 0.5);
  }

  if (state.mode === 'architect' && state.running && state.silhouette) {
    scheduleRender();
  }

  for (let slot = 0; slot < 2; slot++) {
    const pl = state.players[state.mode === 'duo' ? 0 : slot];
    const prefix = `p${slot + 1}`;
    drawPreview(`${prefix}Hold`, pl?.hold, playerColor(slot), holdHint(slot));
    for (let i = 0; i < 3; i++) {
      drawPreview(`${prefix}Next${i}`, pl?.next?.[i], playerColor(slot));
    }
  }
}

function drawDivider(ctx, canvas) {
  const x = SPLIT_DIVIDER_COL * BLOCK;
  ctx.save();
  ctx.strokeStyle = 'rgba(255,255,255,0.12)';
  ctx.lineWidth = 2;
  ctx.setLineDash([6, 4]);
  ctx.beginPath();
  ctx.moveTo(x, 0);
  ctx.lineTo(x, canvas.height);
  ctx.stroke();
  ctx.restore();

  ctx.save();
  const grad = ctx.createLinearGradient(x - 3, 0, x + 3, 0);
  grad.addColorStop(0, 'rgba(76,207,255,0.0)');
  grad.addColorStop(0.5, 'rgba(255,255,255,0.5)');
  grad.addColorStop(1, 'rgba(255,77,109,0.0)');
  ctx.fillStyle = grad;
  ctx.fillRect(x - 3, 0, 6, canvas.height);
  ctx.restore();
}

function isSilhouetteCell(x, y) {
  if (!state?.silhouette) return false;
  return state.silhouette.some(([sx, sy]) => sx === x && sy === y);
}

function lockedCellColor(v) {
  if (v >= 100) return playerColor(v - 100);
  return LOCKED_COLORS[v] || '#888';
}

function drawSilhouetteCell(g, x, y, block, satisfied) {
  const px = x * block, py = y * block;
  const baseColor = satisfied ? '#ffd93d' : '#7fdaff';
  const pulse = 0.55 + 0.45 * Math.sin(performance.now() / 380);

  g.save();
  g.shadowColor = baseColor;
  g.shadowBlur = satisfied ? 18 : 14;

  g.fillStyle = satisfied
    ? `rgba(255,217,61,${0.22 + 0.18 * pulse})`
    : `rgba(127,218,255,${0.16 + 0.18 * pulse})`;
  g.fillRect(px + 2, py + 2, block - 4, block - 4);

  g.shadowBlur = satisfied ? 12 : 10;
  g.strokeStyle = baseColor;
  g.globalAlpha = 0.85;
  g.lineWidth = 2;
  g.setLineDash(satisfied ? [] : [4, 3]);
  g.strokeRect(px + 2.5, py + 2.5, block - 5, block - 5);
  g.setLineDash([]);

  g.shadowBlur = 0;
  g.globalAlpha = 1;
  g.fillStyle = `rgba(255,255,255,${0.10 + 0.10 * pulse})`;
  g.fillRect(px + 4, py + 4, block - 8, 2);

  g.restore();
}

let bannerTickHandle = null;
function updateModeBanner() {
  if (!state) { modeBannerEl.hidden = true; return; }
  let text = '';
  let kind = '';
  if (state.mode === 'garbage' && state.running && state.nextGarbageAt) {
    const ms = Math.max(0, state.nextGarbageAt - Date.now());
    const s = Math.ceil(ms / 1000);
    text = `NEXT GARBAGE IN ${s}s`;
    kind = 'garbage';
  } else if (state.mode === 'relay' && state.running && typeof state.activeSlot === 'number') {
    if (state.local) {
      text = `PLAYER ${state.activeSlot + 1}'S TURN`;
      kind = state.activeSlot === 0 ? 'relay-p1' : 'relay-p2';
    } else if (state.activeSlot === mySlot) {
      text = 'YOUR TURN';
      kind = mySlot === 0 ? 'relay-p1' : 'relay-p2';
    } else {
      text = `PLAYER ${state.activeSlot + 1}'S TURN`;
      kind = 'relay-wait';
    }
  } else if (state.mode === 'architect' && state.silhouetteProgress) {
    const { filled, total, name } = state.silhouetteProgress;
    const lvl = state.architectLevel || 1;
    text = `LEVEL ${lvl} — ${name?.toUpperCase() ?? ''} — ${filled} / ${total}`;
    kind = 'architect';
  } else if (state.mode === 'duo' && state.running) {
    text = state.local ? 'P1: MOVE + HARD DROP · P2: ROTATE + HOLD'
      : mySlot === 0
      ? 'YOU: MOVE + HARD DROP  (P2: rotate + hold)'
      : mySlot === 1
      ? 'YOU: ROTATE + HOLD  (P1: move + hard drop)'
      : 'Duo Controls';
    kind = 'duo';
  } else if (state.mode === 'split' && state.running) {
    text = state.local ? 'P1: LEFT HALF · P2: RIGHT HALF' : mySlot === 0 ? 'YOU: LEFT HALF' : mySlot === 1 ? 'YOU: RIGHT HALF' : 'Split';
    kind = mySlot === 0 ? 'relay-p1' : 'relay-p2';
  }
  // Modes with a banner keep its space between rounds too (invisible), so the
  // board keeps one size instead of shrinking when the round starts.
  const keepSlot = !text && ['split', 'garbage', 'relay', 'architect', 'duo'].includes(state.mode);
  modeBannerEl.textContent = text || (keepSlot ? '\u00a0' : '');
  modeBannerEl.className = 'mode-banner' + (kind ? ` ${kind}` : '');
  modeBannerEl.style.visibility = keepSlot ? 'hidden' : '';
  modeBannerEl.hidden = !text && !keepSlot;

  if (state.mode === 'garbage' && state.running) {
    if (!bannerTickHandle) {
      bannerTickHandle = setInterval(() => {
        if (state?.mode === 'garbage' && state?.running) updateModeBanner();
        else { clearInterval(bannerTickHandle); bannerTickHandle = null; }
      }, 250);
    }
  } else if (bannerTickHandle) {
    clearInterval(bannerTickHandle);
    bannerTickHandle = null;
  }
}

function drawBlock(g, px, py, size, fill, stroke) {
  g.fillStyle = fill;
  g.fillRect(px, py, size, size);
  g.strokeStyle = stroke;
  g.lineWidth = 2;
  g.strokeRect(px + 1, py + 1, size - 2, size - 2);
  g.fillStyle = 'rgba(255,255,255,0.18)';
  g.fillRect(px + 2, py + 2, size - 4, Math.max(3, Math.floor(size * 0.15)));
}

function drawGhost(g, x, y, color, block, dim = false) {
  const px = x * block, py = y * block;
  const fillA = dim ? 0.04 : 0.10;
  const strokeA = dim ? 0.25 : 0.55;
  g.fillStyle = hexToRgba(color, fillA);
  g.fillRect(px, py, block, block);
  g.strokeStyle = hexToRgba(color, strokeA);
  g.lineWidth = dim ? 1 : 2;
  g.setLineDash([4, 3]);
  g.strokeRect(px + 2, py + 2, block - 4, block - 4);
  g.setLineDash([]);
}

function hexToRgba(hex, a) {
  const n = parseInt(hex.slice(1), 16);
  const r = (n >> 16) & 255, g = (n >> 8) & 255, b = n & 255;
  return `rgba(${r},${g},${b},${a})`;
}

function drawGridCell(g, x, y, block) {
  g.strokeStyle = '#0f1830';
  g.lineWidth = 1;
  g.strokeRect(x * block, y * block, block, block);
}

// A faint "which key holds" line in an empty HOLD box, for the players at
// this screen only (not a friend online, not the bot). Gone after the first hold.
function holdHint(slot) {
  if (!state) return '';
  const local = !!localGame && !bot; // two people on this keyboard
  if (state.mode === 'duo' && slot !== 1) return ''; // in Duo the second player holds
  if (local) return slot === 0 && state.mode !== 'duo' ? 'Press C to hold' : 'Right Shift to hold';
  const mine = bot ? 0 : mySlot;
  if (slot !== mine && !(state.mode === 'duo' && !bot && mySlot === 1)) return '';
  if (state.mode === 'duo' && bot) return '';
  return isTouchDevice ? 'Tap HOLD' : 'Press C to hold';
}

function drawPreview(canvasId, type, accent, hint) {
  const c = document.getElementById(canvasId);
  if (!c) return;
  const g = c.getContext('2d');
  g.fillStyle = '#05080f';
  g.fillRect(0, 0, c.width, c.height);
  if (!type) {
    if (hint) {
      g.fillStyle = 'rgba(122, 136, 181, 0.55)';
      g.font = '600 11px system-ui, "Segoe UI", sans-serif';
      g.textAlign = 'center';
      g.textBaseline = 'middle';
      g.fillText(hint, c.width / 2, c.height / 2);
    }
    return;
  }
  const shape = SHAPES_PREVIEW[type];
  const h = shape.length, w = shape[0].length;
  const cell = Math.floor(Math.min((c.width - 12) / w, (c.height - 12) / h));
  const ox = Math.floor((c.width - cell * w) / 2);
  const oy = Math.floor((c.height - cell * h) / 2);
  const fill = accent;
  for (let r = 0; r < h; r++) {
    for (let col = 0; col < w; col++) {
      if (!shape[r][col]) continue;
      drawBlock(g, ox + col * cell, oy + r * cell, cell, fill, 'rgba(0,0,0,0.35)');
    }
  }
}

function drawArchitectCelebration(g, c, level) {
  const remaining = architectCelebrateUntil - performance.now();
  const total = 1800;
  const t = 1 - remaining / total;
  const alpha = remaining > total - 250
    ? (total - remaining) / 250
    : remaining < 400 ? remaining / 400 : 1;

  g.save();
  g.globalAlpha = alpha;
  g.fillStyle = 'rgba(255,217,61,0.18)';
  g.fillRect(0, 0, c.width, c.height);

  g.textAlign = 'center';
  g.fillStyle = '#ffd93d';
  g.font = 'bold 38px ui-sans-serif, system-ui, sans-serif';
  g.fillText(`LEVEL ${(level || 1) - 1} COMPLETE!`, c.width / 2, c.height / 2 - 12);
  g.fillStyle = '#ffffff';
  g.font = 'bold 18px ui-sans-serif, system-ui, sans-serif';
  g.fillText(`Now: Level ${level || 1}`, c.width / 2, c.height / 2 + 22);

  for (let i = 0; i < 24; i++) {
    const seed = (i * 9301 + 49297) % 233280;
    const cx = (seed / 233280) * c.width;
    const cy = ((t * 1.3 + i * 0.15) % 1) * c.height;
    g.fillStyle = ['#ffd93d', '#4ccfff', '#ff4d6d', '#7ae582', '#c77dff'][i % 5];
    g.fillRect(cx, cy, 6, 6);
  }
  g.restore();
}

// Where the waiting text sits on phones, as a share of the board's height (from the top).
const WAIT_TOP_TOUCH = 0.1;
// at: the text's height on the board, as a share from the top (0.5 = the middle).
function overlayOn(g, c, title, subtitle, accent = null, at = 0.5) {
  const y = c.height * at;
  g.fillStyle = 'rgba(0,0,0,0.7)';
  g.fillRect(0, 0, c.width, c.height);
  g.fillStyle = '#fff';
  g.textAlign = 'center';
  g.font = 'bold 22px ui-sans-serif, system-ui, sans-serif';
  g.fillText(title, c.width / 2, y - 8);
  g.font = '14px ui-sans-serif, system-ui, sans-serif';
  g.fillStyle = '#cfd4e6';
  g.fillText(subtitle, c.width / 2, y + 16);
  if (accent) {
    // a new record: the same gold as the best-score box
    g.font = 'bold 16px ui-sans-serif, system-ui, sans-serif';
    g.fillStyle = '#ffd93d';
    g.fillText(accent, c.width / 2, y + 46);
  }
}

function updateHUD() {
  updateBotButton();
  updateShareButton();
  updateColorUi();
  document.getElementById('teamScore').textContent = state?.score ?? 0;
  document.getElementById('lines').textContent = state?.lines ?? 0;
  document.getElementById('level').textContent = state?.level ?? 1;
  const mode = MODE_LABELS[state?.mode] ? state.mode : 'shared';
  if (mode !== bestTableMode) { bestTableMode = mode; renderBests(); } // gold row follows the mode
  const bestLabelEl = document.getElementById('highScoreLabel');
  if (mode === 'architect') {
    if (bestLabelEl) bestLabelEl.textContent = 'BEST LEVEL';
    document.getElementById('highScore').textContent = Math.max(1, bestLevel());
  } else {
    if (bestLabelEl) bestLabelEl.textContent = `BEST · ${MODE_LABELS[mode].toUpperCase()}`;
    document.getElementById('highScore').textContent = bestScore(mode);
  }
  for (const slot of [0, 1]) {
    const el = document.querySelector(`#p${slot + 1}Panel .player-name`);
    if (el) el.textContent = playerLabel(slot);
  }
  document.getElementById('p1Score').textContent = state?.players?.[0]?.score ?? 0;
  document.getElementById('p2Score').textContent = state?.players?.[state?.mode === 'duo' ? 0 : 1]?.score ?? 0;

  const parts = [];
  if (state?.local && bot) {
    parts.push('Playing with a bot.');
    parts.push(state.gameOver ? (isTouchDevice ? 'Game over — tap the board to restart.' : 'Game over — press R or Enter to restart.')
      : state.mode === 'duo' ? 'You move and drop the piece; the bot turns it and holds.'
      : state.mode === 'relay' ? 'You take turns: one piece each.'
      : isTouchDevice ? 'Use the buttons under the board.' : 'Arrow keys or W A S D to move, Space or Enter to drop.');
    setStatus(parts.join(' '));
    return;
  }
  if (state?.local) {
    parts.push('Two players on this keyboard.');
    parts.push(state.gameOver ? 'Game over — press R or Enter to restart.' : LOCAL_HINTS[state.mode] || LOCAL_HINTS.shared);
    setStatus(parts.join(' '));
    return;
  }
  if (mySlot === 0 || mySlot === 1) {
    const colorName = (COLOR_NAMES[playerColor(mySlot).toLowerCase()] || '').toLowerCase();
    parts.push(`You are Player ${mySlot + 1}${colorName ? ` (${colorName})` : ''}.`);
  }
  if (offline) parts.push(gaveUp ? 'Disconnected. Refresh to reconnect.' : 'Connection lost. Reconnecting…');
  else if (state?.paused) parts.push('Paused: your friend lost connection. Waiting for them to come back.');
  else if (state?.playerCount === 1) parts.push(`Share code ${myCode} to start.`);
  else if (state?.playerCount === 2 && state?.running) parts.push('Playing.');
  else if (state?.gameOver) {
    parts.push(isTouchDevice ? 'Game over — tap the board to restart.' : 'Game over — press R or Enter to restart.');
  }
  setStatus(parts.join(' '));
}

function setStatus(text) {
  document.getElementById('statusLine').textContent = text;
}

// The notice floats over the page, so it always clears itself: info after a
// few seconds, errors a bit later (long enough to read or copy a link).
let roomMsgTimer = 0;
function setRoomMsg(text, kind, ms) {
  clearTimeout(roomMsgTimer);
  roomMsgEl.textContent = text;
  roomMsgEl.className = 'room-msg' + (kind === 'info' ? ' info' : '');
  if (text) roomMsgTimer = setTimeout(() => setRoomMsg(''), ms ?? (kind === 'info' ? 4000 : 10000));
}

// ---- result card: a picture of the finished round to post or send ----
const shareResultBtn = document.getElementById('shareResult');

function canShareResult() {
  return !!(state?.gameOver && state.score > 0 && state.mode !== 'architect');
}

function updateShareButton() {
  if (!shareResultBtn) return;
  shareResultBtn.hidden = !canShareResult();
}

// Everything the card needs about the round that just ended. Players are in
// board order (Player 1 first). A name is only known for this browser's own
// player (names never leave the device), so the other one is "Player N".
// A player's name if they gave one: from the server for online games (each
// browser sends its own), and this browser's own name as a fallback.
function playerName_(slot) {
  if (state?.local) return bot ? (slot === 1 ? 'Bot' : 'You') : null;
  const p = state?.players?.find((q) => q.slot === slot);
  const own = slot === mySlot ? (playerName || '').trim().slice(0, 20) : '';
  return p?.name || own || null;
}
function playerLabel(slot) { return playerName_(slot) || `Player ${slot + 1}`; }

function resultData() {
  const players = [0, 1].map((slot) => {
    const p = state.players?.find((q) => q.slot === slot) || {};
    // In a bot game the page calls its own player "You"; the picture goes to
    // someone else, so there it is the player's name, or "Me".
    const name = state.local && bot && slot === 0 ? (playerName || '').trim().slice(0, 20) || 'Me' : playerName_(slot);
    return { name, color: playerColor(slot), score: p.score || 0 };
  });
  return {
    board: state.board || [],
    cellColor: lockedCellColor,
    mode: state.mode,
    modeLabel: MODE_LABELS[state.mode] || state.mode,
    score: state.score,
    lines: state.lines || 0,
    level: state.level || 1,
    quads: state.quads || 0,
    rank: typeof state.result?.rank === 'number' ? state.result.rank : null,
    newBest: roundIsNewBest && roundBestBefore > 0 && state.mode !== 'architect',
    timeMs: roundStartAt && gameOverAt > roundStartAt ? gameOverAt - roundStartAt : 0,
    players,
  };
}

async function shareResult() {
  if (!state?.gameOver) return;
  const d = resultData();
  const c = drawResultCard(d);
  const blob = await new Promise((r) => c.toBlob(r, 'image/png'));
  const text = `${location.origin}/r`; // only the link: the picture says the rest
  const file = blob ? new File([blob], 'two-player-tetris-result.png', { type: 'image/png' }) : null;
  try {
    if (file && navigator.canShare?.({ files: [file] })) {
      health.shareSheet++;
      await navigator.share({ files: [file], text });
      return;
    }
  } catch (err) {
    if (err?.name === 'AbortError') return;
  }
  // No share sheet with pictures (most computers): save the picture and copy the text.
  if (blob) {
    const a = document.createElement('a');
    a.href = URL.createObjectURL(blob);
    a.download = 'two-player-tetris-result.png';
    health.shareDownload++;
    document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(a.href), 5000);
  }
  if (await copyText(text)) setStatus('Picture saved, and the link is copied. Paste it with the picture.');
  else setStatus('Picture saved. Add the link twoplayertetris.com when you post it.');
}

shareResultBtn?.addEventListener('click', shareResult);
// On phones the info panel is far below the board: put the button right under the board.
if (isTouchDevice && shareResultBtn) document.getElementById('touchControls')?.before(shareResultBtn);

function saveScoreEntry() {
  if (!state || state.score <= 0) return;
  const key = `${state.code || 'no-code'}|${state.score}|${state.lines}|${state.mode}`;
  if (key === lastSavedKey) return;
  lastSavedKey = key;
  const name = (playerName || '').trim() || 'Anonymous';
  const entry = {
    name: name.slice(0, 20),
    score: state.score,
    lines: state.lines || 0,
    mode: state.mode,
    ts: Date.now(),
  };
  const list = readLeaderboard();
  list.push(entry);
  list.sort((a, b) => b.score - a.score);
  const trimmed = list.slice(0, MAX_LEADERBOARD);
  try { localStorage.setItem(LEADERBOARD_KEY, JSON.stringify(trimmed)); } catch {}
  renderBests();
}

function readLeaderboard() {
  try { return JSON.parse(localStorage.getItem(LEADERBOARD_KEY) || '[]'); }
  catch { return []; }
}

// "Your best in each mode": one row per mode, the current mode in gold.
function renderBests() {
  if (!leaderboardBody) return;
  leaderboardBody.innerHTML = '';
  for (const mode of MODE_ORDER) {
    const b = bests[mode];
    const row = document.createElement('tr');
    if (mode === (state?.mode || 'shared')) row.className = 'current';
    const best = mode === 'architect' ? (b?.level ? `Level ${b.level}` : '—') : (b?.score ? b.score.toLocaleString('en-US') : '—');
    const cells = [
      ['', MODE_LABELS[mode]],
      ['num', best],
      ['num', mode === 'architect' || !b?.score ? '' : (b.lines || 0)],
      ['when', b?.ts ? formatRelative(b.ts) : ''],
    ];
    for (const [cls, val] of cells) {
      const td = document.createElement('td');
      if (cls) td.className = cls;
      td.textContent = String(val);
      row.appendChild(td);
    }
    leaderboardBody.appendChild(row);
  }
}

function formatRelative(ts) {
  const diff = Date.now() - ts;
  const s = Math.floor(diff / 1000);
  if (s < 30) return 'just now';
  if (s < 60) return `${s}s ago`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ago`;
  const h = Math.floor(m / 60);
  if (h < 24) return `${h}h ago`;
  const d = Math.floor(h / 24);
  if (d < 7) return `${d}d ago`;
  const date = new Date(ts);
  return date.toLocaleDateString(undefined, { month: 'short', day: 'numeric', year: 'numeric' });
}

connect();
