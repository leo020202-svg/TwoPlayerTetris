// The picture a team can post or send after a round. The message that goes
// with it is only the link: everything else is in the picture.
//
// One size everywhere, 1080x1350 (4:5): it shows whole in chats and feeds.
// Top: the brag, "WE SCORED 1,200!". Middle: the board, one player on each
// side of it, Player 1 on the left like in the game. Bottom: the challenge
// and where to play. Colour is used only for the two players; everything else
// is white or grey.
//
// Pure functions: everything they need comes in as `d`:
//   { board, cellColor(v), mode, modeLabel, score, lines, timeMs, quads,
//     rank: share of teams in this mode that scored less (0..1) or null,
//     players: [ { name, color, score }, { name, color, score } ] }

const W = 1080, H = 1350, PAD = 64;
const COLS = 10, ROWS = 20;
const BG = '#0b1020', WELL = '#060a16', GRID = '#1a2444', FRAME = '#2b3a68', LABEL = '#9aa5c8', WHITE = '#ffffff';
const SITE = 'twoplayertetris.com';
const FACTS = 'Co-op for two · free in the browser · no sign-up';
const CAP = 0.726; // height of a digit or a capital as a share of the font size
const CHALLENGE = 'Can you beat us?';

const font = (weight, px) => `${weight} ${px}px ui-sans-serif, system-ui, -apple-system, "Segoe UI", Roboto, sans-serif`;
const num = (v) => Number(v || 0).toLocaleString('en-US');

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

  // top: the brag, "WE SCORED" over the team score
  g.textAlign = 'center'; g.fillStyle = WHITE;
  const headBase = 60 + Math.round(52 * CAP);
  spacedCentered(g, 'WE SCORED', cx, headBase, 900, 52, 6, maxW);
  const scoreText = `${num(d.score)}!`;
  const s = fitText(g, scoreText, 900, 168, 900, 80);
  const scoreBase = headBase + 30 + Math.round(s * CAP);
  g.fillText(scoreText, cx, scoreBase);

  // the brag, only when it is one: small outlined tags under the score.
  // Gold for a new record (the same gold as the best-score box in the game).
  const rank = rankText(d);
  const tags = [];
  if (d.newBest) tags.push({ text: 'NEW BEST', color: '#ffd93d' });
  if (rank) tags.push({ text: rank.replace(/ teams$/, '').toUpperCase(), color: WHITE }); // "TOP 38% OF SHARED"
  let below = scoreBase;
  if (tags.length) {
    g.font = font(800, 24);
    const widthOf = (t) => [...t].reduce((a, ch) => a + g.measureText(ch).width + 2, -2) + 36;
    const gapX = 14, total = tags.reduce((a, t) => a + widthOf(t.text), 0) + gapX * (tags.length - 1);
    let x = cx - total / 2;
    const ty = below + 28;
    for (const t of tags) {
      const tw = widthOf(t.text);
      g.strokeStyle = t.color === WHITE ? LABEL : t.color; g.lineWidth = 2;
      g.beginPath(); g.roundRect(x, ty, tw, 42, 21); g.stroke();
      g.fillStyle = t.color;
      spacedCentered(g, t.text, x + tw / 2, ty + 29, 800, 24, 2, tw);
      x += tw + gapX;
    }
    below = ty + 42;
  }

  // bottom: the challenge, then where to play
  const smallBase = H - 56, urlBase = smallBase - 50, challengeBase = urlBase - Math.round(44 * CAP) - 30;
  g.textAlign = 'center';
  g.fillStyle = WHITE; fitText(g, CHALLENGE, 900, 60, maxW, 30);
  g.fillText(CHALLENGE, cx, challengeBase);
  g.fillStyle = WHITE; g.font = font(700, 44);
  g.fillText(SITE, cx, urlBase);
  g.fillStyle = LABEL; fitText(g, FACTS, 600, 28, maxW, 20);
  g.fillText(FACTS, cx, smallBase);

  // under the board: lines and time, quiet
  const statsBase = challengeBase - Math.round(60 * CAP) - 50;
  const parts = [[num(d.lines), WHITE], [d.lines === 1 ? ' line' : ' lines', LABEL]];
  if (d.timeMs > 0) parts.push(['   ', LABEL], [fmtTime(d.timeMs), WHITE]);
  if (d.quads > 0) parts.push(['   ', LABEL], [num(d.quads), WHITE], [' × 4-line clear', LABEL]);
  parts.push(['   ', LABEL], [String(d.modeLabel || d.mode), LABEL]);

  // the board is the picture: as big as the space allows
  const boardTop = Math.max(below + 34, 290), boardBottom = statsBase - Math.round(34 * CAP) - 30;
  const cell = Math.max(28, Math.min(44, Math.floor((boardBottom - boardTop) / ROWS)));
  const bw = COLS * cell, bh = ROWS * cell, bx = Math.round(cx - bw / 2), by = boardTop + Math.floor((boardBottom - boardTop - bh) / 2);
  drawBoard(g, d, bx, by, cell);
  mixedCentered(g, parts, cx, by + bh + 30 + Math.round(34 * CAP), 700, 34, maxW);

  // one player on each side, both set at the same size so neither looks bigger
  const gap = 30, colW = bx - gap - PAD + 24, mid = by + bh / 2;
  const namePx = Math.min(fitText(g, t.p1.label, 800, 40, colW, 18), fitText(g, t.p2.label, 800, 40, colW, 18));
  const values = t.duo ? ['moved', 'rotated'] : [num(t.p1.score), num(t.p2.score)];
  const valPx = Math.min(...values.map((v) => fitText(g, v, 900, t.duo ? 60 : 104, colW, 30)));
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

export function drawResultCard(d) {
  const c = document.createElement('canvas');
  c.width = W; c.height = H;
  const g = c.getContext('2d');
  g.fillStyle = BG;
  g.fillRect(0, 0, c.width, c.height);
  g.textBaseline = 'alphabetic';
  drawCard(g, d);
  return c;
}
