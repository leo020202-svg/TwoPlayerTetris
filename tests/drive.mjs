// Scripted hands for a tester: opens the local game in a real (headless) browser,
// presses real keys from a steps file, and reports what is on the screen.
//   node tests/drive.mjs steps.json [outDir]
// Steps (JSON array), run in order:
//   {"click":"#localBtn"}            click an element
//   {"tap":"KeyA"}                   press and release a key (optional "ms": hold time, "times": repeat)
//   {"down":"KeyA"} / {"up":"KeyA"}  press / release separately (to hold several keys at once)
//   {"wait":300}                     wait milliseconds
//   {"look":"label"}                 report falling pieces per player, locked cells, texts
//   {"shot":"name"}                  save a screenshot name.png in outDir
//   {"text":"#statusLine"}           report an element's text
//   {"eval":"document.title"}        run JavaScript in the page and report the result
//   {"join":true}                    a second "friend" joins this page's online room by code (the friend never moves)
//   {"touch":"[data-action=left]"}   finger tap on an element (phone sizes; optional "ms": hold time, "times")
// Screen size: set SCREEN before the command, e.g. SCREEN=1920x1080, SCREEN=1366x768, SCREEN=768x1024t (tablet, touch),
// SCREEN=390x844m (phone, touch). Default 1100x950. "m"/"t" make it a touch device, as the page sees a phone.
// Key codes: KeyA KeyD KeyS KeyW Space KeyC ShiftLeft (player 1); ArrowLeft ArrowRight ArrowDown ArrowUp Enter ShiftRight (player 2); KeyR.
// Only one of these runs at a time on this PC (a lock makes the others wait).
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
import { WebSocket as WS } from 'ws';

const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const steps = JSON.parse(fs.readFileSync(process.argv[2], 'utf8'));
const outDir = process.argv[3] || path.dirname(path.resolve(process.argv[2]));
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const lock = path.join(os.tmpdir(), 'tpt-drive.lock');
for (;;) {
  try { fs.mkdirSync(lock); break; } catch {
    try { if (Date.now() - fs.statSync(lock).mtimeMs > 180_000) fs.rmdirSync(lock); } catch {}
    await sleep(500 + Math.random() * 500);
  }
}
const cleanup = []; let cleaned = false;
const finish = async (code) => { if (cleaned) return; cleaned = true; for (const f of cleanup.reverse()) { try { await f(); } catch {} } try { fs.rmdirSync(lock); } catch {} process.exit(code); };
process.on('SIGINT', () => finish(1)); process.on('uncaughtException', (e) => { console.log(JSON.stringify({ error: String(e?.stack || e) })); finish(1); });
setTimeout(() => { console.log(JSON.stringify({ error: 'run took over 150 s, stopped' })); finish(1); }, 150_000);

const PORT = 3970, CDP = 9370;
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-drive-'));
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: String(PORT), STATS_FILE: path.join(tmp, 'stats.json'), STATS_KEY: 'drive' }, stdio: ['ignore', 'pipe', 'pipe'] });
let serverLog = ''; srv.stdout.on('data', (d) => { serverLog += d; }); srv.stderr.on('data', (d) => { serverLog += d; });
cleanup.push(() => srv.kill(), () => fs.rmSync(tmp, { recursive: true, force: true }));
await sleep(1200);
const edge = ['C:/Program Files (x86)/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Microsoft/Edge/Application/msedge.exe', 'C:/Program Files/Google/Chrome/Application/chrome.exe'].find((p) => fs.existsSync(p));
const proc = spawn(edge, ['--headless=new', `--remote-debugging-port=${CDP}`, `--user-data-dir=${path.join(tmp, 'profile')}`, '--no-first-run', '--no-default-browser-check', '--disable-extensions',
  '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows', '--disable-accelerated-2d-canvas', '--window-size=1100,950', 'about:blank'], { stdio: 'ignore' });
cleanup.push(() => proc.kill());
let wsUrl = null;
for (let i = 0; i < 60 && !wsUrl; i++) { await sleep(200); try { wsUrl = (await (await fetch(`http://127.0.0.1:${CDP}/json/version`)).json()).webSocketDebuggerUrl; } catch {} }
const sock = new WS(wsUrl, { perMessageDeflate: false });
await new Promise((r) => sock.on('open', r));
let nextId = 1, sid = null; const waiting = new Map(); const pageErrors = [], dialogs = [];
const call = (method, params = {}, sessionId) => new Promise((resolve, reject) => { const id = nextId++; waiting.set(id, { resolve, reject }); sock.send(JSON.stringify({ id, method, params, sessionId })); });
sock.on('message', (d) => {
  const m = JSON.parse(d);
  if (m.id) { const w = waiting.get(m.id); waiting.delete(m.id); if (w) (m.error ? w.reject(new Error(m.error.message)) : w.resolve(m.result)); return; }
  if (m.method === 'Runtime.exceptionThrown') pageErrors.push(m.params.exceptionDetails?.exception?.description || m.params.exceptionDetails?.text);
  if (m.method === 'Page.javascriptDialogOpening') { dialogs.push(m.params.message); call('Page.handleJavaScriptDialog', { accept: true }, sid).catch(() => {}); }
});
cleanup.push(async () => { try { await call('Browser.close'); } catch {} await sleep(200); });
const { targetInfos } = await call('Target.getTargets');
sid = (await call('Target.attachToTarget', { targetId: targetInfos.find((t) => t.type === 'page').targetId, flatten: true })).sessionId;
for (const d of ['Page', 'Runtime']) await call(`${d}.enable`, {}, sid);
await call('Emulation.setFocusEmulationEnabled', { enabled: true }, sid);
const scr = /^(\d+)x(\d+)([mt]?)$/.exec(process.env.SCREEN || '1100x950');
const SW = +scr[1], SH = +scr[2], TOUCH = !!scr[3];
await call('Emulation.setDeviceMetricsOverride', { width: SW, height: SH, deviceScaleFactor: 1, mobile: scr[3] === 'm' }, sid);
if (TOUCH) {
  await call('Emulation.setTouchEmulationEnabled', { enabled: true, maxTouchPoints: 5 }, sid);
  await call('Emulation.setEmitTouchEventsForMouse', { enabled: true, configuration: 'mobile' }, sid).catch(() => {});
  await call('Emulation.setUserAgentOverride', { userAgent: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36' }, sid);
}
await call('Page.navigate', { url: `http://localhost:${PORT}/` }, sid);
await sleep(1500);
const front = setInterval(() => call('Page.bringToFront', {}, sid).catch(() => {}), 800);
cleanup.push(() => clearInterval(front));
const ev = async (expression) => { const r = await call('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true }, sid); if (r.exceptionDetails) return `ERROR: ${r.exceptionDetails.exception?.description || r.exceptionDetails.text}`; return r.result.value; };
const VK = { KeyA: 65, KeyD: 68, KeyS: 83, KeyW: 87, Space: 32, KeyC: 67, KeyR: 82, KeyQ: 81, Enter: 13, NumpadEnter: 13, ArrowLeft: 37, ArrowRight: 39, ArrowUp: 38, ArrowDown: 40, ShiftRight: 16, ShiftLeft: 16, Escape: 27, Tab: 9 };
const KEYNAME = { Space: ' ', ShiftRight: 'Shift', ShiftLeft: 'Shift', NumpadEnter: 'Enter' };
const keyName = (code) => KEYNAME[code] || (code.startsWith('Key') ? code.slice(3).toLowerCase() : code);
const key = (code, type) => call('Input.dispatchKeyEvent', { type, code, key: keyName(code), windowsVirtualKeyCode: VK[code] || 0, nativeVirtualKeyCode: VK[code] || 0 }, sid);

// Falling pieces have a white outline (player 1 = slot 0, bluish; player 2 = slot 1, reddish, with default colours).
await ev(`window.__look = () => {
  const c = document.getElementById('board'), W = c.width, B = W / 10, d = c.getContext('2d').getImageData(0, 0, W, c.height).data;
  const px = (x, y) => { const i = (Math.round(y) * W + Math.round(x)) * 4; return [d[i], d[i + 1], d[i + 2]]; };
  const out = { p1Falling: [], p2Falling: [], lockedCount: 0, lockedRows: [] };
  for (let r = 0; r < 20; r++) { let row = ''; for (let x = 0; x < 10; x++) {
    const [er, eg, eb] = px(x * B + B / 2, r * B + 1), [fr, fg, fb] = px(x * B + B / 2, r * B + B / 2);
    const filled = fr + fg + fb > 200, white = er > 235 && eg > 235 && eb > 235;
    if (white) (fr > fb ? out.p2Falling : out.p1Falling).push([x, r]);
    else if (filled) out.lockedCount++;
    row += white ? (fr > fb ? 'b' : 'a') : filled ? (fr > fb ? '2' : '1') : '.';
  } out.lockedRows.push(row); }
  const t = (id) => document.getElementById(id)?.textContent?.trim();
  return { ...out, note: 'cells are [column 0-9, row 0-19 from the top]; in lockedRows a/b = falling piece of P1/P2 (where they overlap only one shows), 1/2 = locked block of P1/P2',
    status: t('statusLine'), roomMsg: t('roomMsg'), banner: document.getElementById('modeBanner')?.hidden ? '' : t('modeBanner'), score: t('teamScore'), lines: t('lines'), level: t('level'),
    sameKeyboardButton: document.getElementById('localBtn').hidden ? '(hidden)' : t('localBtn'), touchDevice: matchMedia('(pointer: coarse)').matches,
    screen: innerWidth + 'x' + innerHeight, pageWiderThanScreen: document.documentElement.scrollWidth > innerWidth + 1, activeMode: document.querySelector('.mode-btn.active')?.textContent, shareButtonShown: !document.getElementById('shareResult').hidden };
}`);

let friend = null;
const log = [];
for (const [i, s] of steps.entries()) {
  const rec = { step: i, ...s };
  try {
    if (s.click) rec.result = await ev(`(() => { const e = document.querySelector(${JSON.stringify(s.click)}); if (!e) return 'no such element'; e.click(); return 'clicked'; })()`);
    else if (s.tap) { for (let n = 0; n < (s.times || 1); n++) { await key(s.tap, 'rawKeyDown'); await sleep(s.ms ?? 40); await key(s.tap, 'keyUp'); await sleep(s.gap ?? 30); } }
    else if (s.touch) {
      const box = await ev(`(() => { const e = document.querySelector(${JSON.stringify(s.touch)}); if (!e) return null; e.scrollIntoView({ block: 'center' }); const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2, w: r.width, h: r.height }; })()`);
      if (!box || !box.w) rec.result = 'no such visible element';
      else { for (let n = 0; n < (s.times || 1); n++) { await call('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: box.x, y: box.y }] }, sid); await sleep(s.ms ?? 50); await call('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }, sid); await sleep(s.gap ?? 40); } rec.result = `tapped at ${Math.round(box.x)},${Math.round(box.y)} (element ${Math.round(box.w)}x${Math.round(box.h)} px)`; }
    }
    else if (s.down) await key(s.down, 'rawKeyDown');
    else if (s.up) await key(s.up, 'keyUp');
    else if (s.wait != null) await sleep(Math.min(20_000, s.wait));
    else if (s.look != null) rec.result = await ev('window.__look()');
    else if (s.text) rec.result = await ev(`document.querySelector(${JSON.stringify(s.text)})?.textContent?.trim() ?? 'no such element'`);
    else if (s.eval) rec.result = await ev(s.eval);
    else if (s.shot) { const file = path.join(outDir, `${s.shot}.png`); fs.writeFileSync(file, Buffer.from((await call('Page.captureScreenshot', { format: 'png' }, sid)).data, 'base64')); rec.result = file; }
    else if (s.join) {
      const code = await ev(`document.getElementById('roomCode').textContent`);
      friend = new WS(`ws://localhost:${PORT}/`);
      await new Promise((r) => friend.on('open', r));
      friend.send(JSON.stringify({ type: 'join', code }));
      rec.result = `friend joined room ${code}`;
    }
    else rec.result = 'unknown step';
  } catch (err) { rec.error = err.message; }
  if (rec.result !== undefined || rec.error) log.push(rec);
}
try { friend?.close(); } catch {}
const serverErrors = serverLog.split(String.fromCharCode(10)).filter((l) => / ERR |uncaughtException|TypeError|RangeError/.test(l)).slice(0, 5);
console.log(JSON.stringify({ log, pageErrors, dialogsShown: dialogs, serverErrors }, null, 1));
await finish(0);
