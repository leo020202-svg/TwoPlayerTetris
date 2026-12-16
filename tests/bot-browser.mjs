// Play with a bot, in a real browser on a laptop and a phone: the button, the
// keys and buttons, the bot's own moves, the modes, and a friend taking over.
// node tests/bot-browser.mjs
import { spawnSync } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-bot-'));
let fails = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
function drive(screen, steps) {
  const file = path.join(tmp, `${screen}.json`);
  fs.writeFileSync(file, JSON.stringify(steps));
  const r = spawnSync(process.execPath, [path.join(here, 'drive.mjs'), file, tmp], { env: { ...process.env, SCREEN: screen }, encoding: 'utf8', maxBuffer: 32 * 1024 * 1024, timeout: 200_000 });
  try { return JSON.parse(r.stdout); } catch { return { log: [], pageErrors: [`drive.mjs gave no result: ${(r.stderr || r.stdout || '').slice(-200)}`], serverErrors: [] }; }
}
const res = (d, label) => d.log.find((x) => x.look === label || x.eval === label)?.result;
const minCol = (cells) => (cells.length ? Math.min(...cells.map((a) => a[0])) : null);
const INFO = `JSON.stringify({ btn: !document.getElementById('botBtn').hidden, p2: document.querySelector('#p2Panel .player-name').textContent, p1: document.querySelector('#p1Panel .player-name').textContent, note: !document.getElementById('botNote').hidden, invite: !document.getElementById('onlineControls').hidden && document.getElementById('localBtn').textContent === 'STOP', msg: document.getElementById('roomMsg').textContent })`;

// ---- laptop ----
{
  const d = drive('1366x768', [{ wait: 400 }, { look: 'alone' }, { eval: INFO }, { click: '#botBtn' }, { wait: 600 }, { look: 'start' },
    { tap: 'ArrowLeft', times: 2 }, { wait: 120 }, { look: 'arrows' }, { tap: 'KeyD' }, { wait: 120 }, { look: 'wasd' },
    { wait: 6000 }, { look: 'later' }, { eval: INFO.replace('JSON.stringify({', 'JSON.stringify({ x: 1,') },
    { click: '#modeRelay' }, { wait: 400 }, { look: 'relay' }, { tap: 'Space' }, { wait: 3500 }, { look: 'relay later' },
    { click: '#modeShared' }, { wait: 300 }, { join: true }, { wait: 1200 }, { look: 'friend' }, { eval: INFO.replace('JSON.stringify({', 'JSON.stringify({ y: 1,') }]);
  const alone = res(d, 'alone'), i0 = JSON.parse(d.log.find((x) => x.eval === INFO)?.result || '{}');
  ok(i0.btn && alone.p1Falling.length === 0, 'laptop: alone in the room, PLAY WITH A BOT shows over the waiting screen');
  const s = res(d, 'start'), a = res(d, 'arrows'), w = res(d, 'wasd'), later = res(d, 'later');
  ok(s && s.p1Falling.length >= 3 && s.p2Falling.length >= 3, 'laptop: the button starts a game with your piece and the bot\'s');
  ok(a && minCol(a.p1Falling) === minCol(s.p1Falling) - 2, 'laptop: arrow keys move your piece', `${minCol(s.p1Falling)} -> ${minCol(a.p1Falling)}`);
  ok(w && minCol(w.p1Falling) === minCol(a.p1Falling) + 1, 'laptop: W A S D move your piece too');
  ok(later && later.lockedCount >= 8, 'laptop: the bot places its own pieces', `locked cells after 6 s: ${later?.lockedCount}`);
  const i1 = JSON.parse(d.log.find((x) => (x.eval || '').includes('x: 1'))?.result || '{}');
  ok(i1.p2 === 'Bot' && i1.p1 === 'You' && i1.invite && !i1.btn, 'laptop: panels say You and Bot, the invite stays visible, the button is gone', JSON.stringify(i1));
  const r0 = res(d, 'relay'), r1 = res(d, 'relay later');
  ok(r0 && r1 && /PLAYER 1'S TURN/.test(r0.banner) && r1.lockedCount >= 8, 'laptop: Relay takes turns with the bot', `${r0?.banner} / locked ${r1?.lockedCount}`);
  const f = res(d, 'friend'), i2 = JSON.parse(d.log.find((x) => (x.eval || '').includes('y: 1'))?.result || '{}');
  ok(f && /Playing/.test(f.status) && /friend joined/i.test(i2.msg), 'laptop: a friend who joins takes over from the bot', f?.status);
  ok(d.pageErrors.length === 0 && d.serverErrors.length === 0, 'laptop: no errors', d.pageErrors[0] || d.serverErrors[0] || '');
}

// ---- what the stats learned from those games ----
{
  const d = drive('1366x768', [{ wait: 400 }, { click: '#botBtn' }, { wait: 600 }, { tap: 'Space' }, { wait: 400 }, { tap: 'Space' }, { wait: 400 }, { tap: 'Enter' }, { wait: 3000 },
    { click: '#localBtn' }, { wait: 400 }, { click: '#copyCode' }, { wait: 300 },
    { click: '#botBtn' }, { wait: 800 }, { join: true }, { wait: 1200 },
    { eval: `fetch('/stats?key=drive&format=json').then((r) => r.json()).then((j) => JSON.stringify(Object.values(j.days).at(-1).bot))` }]);
  let b = {}; try { b = JSON.parse(d.log.find((x) => (x.eval || '').startsWith('fetch'))?.result || '{}') || {}; } catch {}
  ok(b.clicks === 2 && b.games === 2 && b.ends?.stop === 1 && b.ends?.friend === 1, 'stats: two button presses, two games, one stopped and one taken over by a friend', JSON.stringify(b));
  ok(b.mine === 3 && b.bots >= 1 && b.invites === 1, 'stats: pieces counted for both sides, and the invite after playing', `you ${b.mine}, bot ${b.bots}, invites ${b.invites}`);
}

// ---- how people play: an online round with a friend, then the page's report ----
{
  const d = drive('1366x768', [{ wait: 400 }, { click: '#copyCode' }, { join: true }, { wait: 1500 }, { tap: 'ArrowLeft' }, { tap: 'ArrowRight' }, { wait: 300 },
    { eval: `(Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => 'hidden' }), document.dispatchEvent(new Event('visibilitychange')), 1)` }, { wait: 600 },
    { eval: `fetch('/stats?key=drive&format=json').then((r) => r.json()).then((j) => JSON.stringify(Object.values(j.days).at(-1).play))` }]);
  let pl = {}; try { pl = JSON.parse(d.log.find((x) => (x.eval || '').startsWith('fetch'))?.result || '{}') || {}; } catch {}
  ok(pl.invites === 1 && pl.keysMoves >= 2 && pl.screens?.['computer 1280-1599'] === 1 && Object.values(pl.firstMove || {}).reduce((a, b) => a + b, 0) === 1, 'stats: invite press, keyboard moves, screen width and time to first move reach the server', JSON.stringify(pl));
}

// ---- phone ----
{
  const d = drive('390x844m', [{ wait: 400 }, { touch: '#botBtn' }, { wait: 800 }, { look: 'start' }, { touch: '[data-action=left]', times: 2 }, { wait: 150 }, { look: 'moved' },
    { touch: '[data-action=drop]' }, { wait: 300 }, { look: 'dropped' }, { wait: 4000 }, { look: 'later' }]);
  const s = res(d, 'start'), m = res(d, 'moved'), dr = res(d, 'dropped'), later = res(d, 'later');
  // (the bot may already be sliding its piece across yours: where they overlap only one shows)
ok(s && /Playing with a bot/.test(s.status) && s.p1Falling.length + s.p2Falling.length >= 6 && !s.pageWiderThanScreen, 'phone: the button starts a bot game', `${s?.status} cells ${s?.p1Falling.length}+${s?.p2Falling.length}`);
  ok(m && minCol(m.p1Falling) === minCol(s.p1Falling) - 2, 'phone: the on-screen buttons move your piece');
  // more blocks on the board, or a row already cleared (the two first pieces each can fill the bottom row)
  ok(dr && dr.lockedCount >= 4 && (later.lockedCount > dr.lockedCount || Number(later.lines) > Number(dr.lines)), 'phone: drop lands your piece and the bot keeps playing', `${dr?.lockedCount} -> ${later?.lockedCount}, lines ${dr?.lines} -> ${later?.lines}`);
  ok(d.pageErrors.length === 0, 'phone: no errors', d.pageErrors[0] || '');
}
try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
