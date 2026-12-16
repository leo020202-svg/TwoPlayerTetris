// The picture and the text a team can post after a round.
//
// Laid out like the game screen: team score on top, the board in the middle
// and one player on each side of it, Player 1 on the left like in the game.
// Plain facts, no slogans. Colour is used only for the two players;
// everything else is white or grey. Judged twice by a panel of 11 reviewers
// (launch/Share card judges 2026-12-16.md).
//
// Pure functions: everything they need comes in as `d`:
//   { board, cellColor(v), mode, modeLabel, score, lines, timeMs, quads,
//     rank: share of teams in this mode that scored less (0..1) or null,
//     players: [ { name, color, score }, { name, color, score } ] }

const W = 1080, H = 1350, TALL_H = 1920, PAD = 64;
const COLS = 10, ROWS = 20;
const BG = '#0b1020', WELL = '#060a16', GRID = '#1a2444', FRAME = '#2b3a68', LABEL = '#9aa5c8', WHITE = '#ffffff';
const SITE = 'twoplayertetris.com';
const HEAD = 'CO-OP · TWO PLAYERS, ONE BOARD';
const FACTS = 'Free in the browser · no sign-up';
const CAP = 0.726; // height of a digit as a share of the font size

const font = (weight, px) => `${weight} ${px}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const num = (v) => Number(v || 0).toLocaleString('en-US');
const plural = (n, word) => `${num(n)} ${word}${n === 1 ? '' : 's'}`;

function fmtTime(ms) {
  const s = Math.max(0, Math.round(ms / 1000));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

// The two players, labelled by name where they gave one. Duo is one shared
// piece (one moves it, the other rotates it), so it shows roles, not points.
function team(d) {
  const [p1, p2] = d.players.map((p, slot) => ({ ...p, label: (p.name || '').trim() || `Player ${slot + 1}` }));
  return { p1, p2, duo: d.mode === 'duo' };
}

// "Top 38% of Shared teams", only when the team beat at least half of them.
export function rankText(d) {
  if (typeof d.rank !== 'number' || !(d.rank >= 0.5)) return null;
  const top = Math.max(1, Math.round((1 - d.rank) * 100));
  return `Top ${top}% of ${d.modeLabel || d.mode} teams`;
}

// Text that shrinks until it fits the width. Returns the size used.
function fitText(g, text, weight, px, maxWidth, minPx = 18) {
  let size = px;
  g.font = font(weight, size);
  while (size > minPx && g.measureText(text).width > maxWidth) { size -= 2; g.font = font(weight, size); }
  return size;
}

// Letter-spaced capitals, centred, shrunk to fit. Drawn by hand so they look
// the same in every browser.
function spacedCentered(g, text, cx, y, weight, px, spacing, maxWidth) {
  const chars = [...text];
  let size = px, widths, total;
  for (;;) {
    g.font = font(weight, size);
    widths = chars.map((ch) => g.measureText(ch).width);
    total = widths.reduce((a, w) => a + w, 0) + spacing * (chars.length - 1);
    if (total <= maxWidth || size <= 16) break;
    size -= 2;
  }
  const prev = g.textAlign;
  g.textAlign = 'left';
  let x = cx - total / 2;
  chars.forEach((ch, i) => { g.fillText(ch, x, y); x += widths[i] + spacing; });
  g.textAlign = prev;
}

// A centred line made of parts in different colours, e.g. white numbers and
// grey words: [[text, colour], ...].
function mixedCentered(g, parts, cx, y, weight, px, maxWidth) {
  let size = px;
  for (;;) {
    g.font = font(weight, size);
    if (parts.reduce((a, [t]) => a + g.measureText(t).width, 0) <= maxWidth || size <= 18) break;
    size -= 2;
  }
  const total = parts.reduce((a, [t]) => a + g.measureText(t).width, 0);
  const prev = g.textAlign;
  g.textAlign = 'left';
  let x = cx - total / 2;
  for (const [t, colour] of parts) { g.fillStyle = colour; g.fillText(t, x, y); x += g.measureText(t).width; }
  g.textAlign = prev;
}

function block(g, x, y, size, color) {
  g.fillStyle = color;
  g.fillRect(x, y, size, size);
  g.fillStyle = 'rgba(255,255,255,0.20)';
  g.fillRect(x + 3, y + 3, size - 6, Math.max(3, Math.round(size * 0.14)));
  g.strokeStyle = 'rgba(0,0,0,0.38)';
  g.lineWidth = 2;
  g.strokeRect(x + 1, y + 1, size - 2, size - 2);
}

function drawBoard(g, d, bx, by, cell) {
  const bw = COLS * cell, bh = ROWS * cell;
  g.fillStyle = WELL;
  g.fillRect(bx, by, bw, bh);
  g.strokeStyle = GRID; g.lineWidth = 1;
  for (let x = 1; x < COLS; x++) { g.beginPath(); g.moveTo(bx + x * cell + 0.5, by); g.lineTo(bx + x * cell + 0.5, by + bh); g.stroke(); }
  for (let y = 1; y < ROWS; y++) { g.beginPath(); g.moveTo(bx, by + y * cell + 0.5); g.lineTo(bx + bw, by + y * cell + 0.5); g.stroke(); }
  for (let r = 0; r < ROWS; r++) for (let x = 0; x < COLS; x++) {
    const v = d.board?.[r]?.[x];
    if (v) block(g, bx + x * cell, by + r * cell, cell, d.cellColor(v));
  }
  g.strokeStyle = FRAME; g.lineWidth = 3;
  g.strokeRect(bx - 1.5, by - 1.5, bw + 3, bh + 3);
}

function drawCard(g, d) {
  const t = team(d);
  const cx = W / 2, maxW = W - 2 * PAD;

  // what it is, read first
  g.fillStyle = WHITE;
  spacedCentered(g, HEAD, cx, 108, 800, 34, 3, maxW);

  // the team score and its label
  g.textAlign = 'center'; g.fillStyle = WHITE;
  const scoreText = num(d.score);
  const s = fitText(g, scoreText, 900, 128, 820, 72);
  const scoreBase = 148 + Math.round(s * CAP);
  g.fillText(scoreText, cx, scoreBase);
  g.fillStyle = LABEL;
  spacedCentered(g, `TEAM SCORE · ${String(d.modeLabel || d.mode).toUpperCase()} MODE`, cx, scoreBase + 50, 800, 28, 2, maxW);

  // lines, time, 4-line clears: numbers white, words grey
  const parts = [[num(d.lines), WHITE], [d.lines === 1 ? ' line' : ' lines', LABEL]];
  if (d.timeMs > 0) parts.push(['  ·  ', LABEL], [fmtTime(d.timeMs), WHITE]);
  if (d.quads > 0) parts.push(['  ·  ', LABEL], [num(d.quads), WHITE], [d.quads === 1 ? ' four-line clear' : ' four-line clears', LABEL]);
  let y = scoreBase + 104;
  mixedCentered(g, parts, cx, y, 700, 40, maxW);

  // how it compares with other teams, only when that's known and flattering
  const rank = rankText(d);
  if (rank) {
    y += 52;
    g.textAlign = 'center'; g.fillStyle = WHITE;
    fitText(g, rank, 700, 34, maxW, 20);
    g.fillText(rank, cx, y);
  }

  // footer, pinned to the bottom with the same margin as the top
  const factBase = H - 84, urlBase = factBase - 58;
  g.textAlign = 'center';
  g.fillStyle = WHITE; g.font = font(800, 48);
  g.fillText(SITE, cx, urlBase);
  g.fillStyle = LABEL; fitText(g, FACTS, 600, 36, maxW, 20);
  g.fillText(FACTS, cx, factBase);

  // the board fills what is left
  const boardTop = y + 40, boardBottom = urlBase - Math.round(48 * CAP) - 40;
  const cell = Math.max(28, Math.min(42, Math.floor((boardBottom - boardTop) / ROWS)));
  const bw = COLS * cell, bh = ROWS * cell, bx = Math.round(cx - bw / 2), by = boardTop + Math.floor((boardBottom - boardTop - bh) / 2);
  drawBoard(g, d, bx, by, cell);

  // one player on each side, both set at the same size so neither looks bigger
  const gap = 32, colW = bx - gap - PAD, mid = by + bh / 2;
  const namePx = Math.min(fitText(g, t.p1.label, 800, 40, colW, 18), fitText(g, t.p2.label, 800, 40, colW, 18));
  const values = t.duo ? ['moved', 'rotated'] : [num(t.p1.score), num(t.p2.score)];
  const valPx = Math.min(...values.map((v) => fitText(g, v, 900, t.duo ? 60 : 96, colW, 30)));
  const blockH = Math.round(namePx * CAP) + 22 + Math.round(valPx * CAP);
  const nameBase = Math.round(mid - blockH / 2 + namePx * CAP);
  const valBase = nameBase + 22 + Math.round(valPx * CAP);
  [[t.p1, bx - gap, 'right'], [t.p2, bx + bw + gap, 'left']].forEach(([p, x, align], i) => {
    g.textAlign = align;
    g.fillStyle = p.color; g.font = font(800, namePx);
    g.fillText(p.label, x, nameBase);
    g.fillStyle = t.duo ? WHITE : p.color; g.font = font(900, valPx);
    g.fillText(values[i], x, valBase);
  });
  g.textAlign = 'left';
}

// `tall`: 1080x1920 for phones, the same card in the middle of a Story-sized
// picture, so it fills the screen and nothing is cut when it's pinched to fit.
export function drawResultCard(d, { tall = false } = {}) {
  const c = document.createElement('canvas');
  c.width = W; c.height = tall ? TALL_H : H;
  const g = c.getContext('2d');
  g.fillStyle = BG;
  g.fillRect(0, 0, c.width, c.height);
  g.textBaseline = 'alphabetic';
  if (tall) g.translate(0, Math.round((TALL_H - H) / 2));
  drawCard(g, d);
  return c;
}

// The text that goes with the picture. Plain facts, so it also makes sense on
// its own (where the picture doesn't paste) and when a screen reader reads it.
export function resultText(d, url) {
  const t = team(d);
  const first = [`Team score ${num(d.score)}`, `${d.modeLabel || d.mode} mode`, plural(d.lines || 0, 'line')];
  if (d.quads > 0) first.push(plural(d.quads, 'four-line clear'));
  if (d.timeMs > 0) first.push(fmtTime(d.timeMs));
  const rank = rankText(d);
  if (rank) first.push(rank.charAt(0).toLowerCase() + rank.slice(1));
  const second = t.duo
    ? `${t.p1.label} moved, ${t.p2.label} rotated`
    : `${t.p1.label}: ${num(t.p1.score)} · ${t.p2.label}: ${num(t.p2.score)}`;
  return [first.join(' · '), second, `Co-op for two, free in the browser, no sign-up: ${url}`].join('\n');
}
