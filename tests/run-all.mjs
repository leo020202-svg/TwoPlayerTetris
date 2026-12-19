// The whole testing protocol in one command (see tests/PROTOCOL.md):
//   node tests/run-all.mjs           everything, about 25 minutes
//   node tests/run-all.mjs --quick   skips the long ping matrix, about 8 minutes
// One browser test runs at a time. Exit code 1 if anything failed.
import { spawnSync } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
const here = path.dirname(fileURLToPath(import.meta.url));
const quick = process.argv.includes('--quick');
const rows = [];
const run = (file, env = {}, args = []) => spawnSync(process.execPath, [path.join(here, file), ...args], { cwd: path.join(here, '..'), env: { ...process.env, ...env }, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024, timeout: 30 * 60_000 });

// Tests that print PASS / FAIL lines
function passFail(name, file, env) {
  const t0 = Date.now();
  const r = run(file, env);
  const out = (r.stdout || '') + (r.stderr || '');
  const pass = (out.match(/^PASS/gm) || []).length, failed = out.split('\n').filter((l) => /^FAIL/.test(l));
  const serverErr = /server errors: (?!none)/.test(out);
  const okRun = pass > 0 && !failed.length && !serverErr && r.status === 0;
  rows.push({ name, ok: okRun, detail: `${pass} checks passed${failed.length ? `, ${failed.length} FAILED` : ''}${r.status ? `, exit ${r.status}` : ''}`, notes: failed.slice(0, 5), secs: Math.round((Date.now() - t0) / 1000) });
}

// The online game in real browsers at several pings (tests/real.mjs prints JSON)
function online(name, env, secs) {
  const t0 = Date.now();
  const r = run('real.mjs', env, [String(secs)]);
  let d; try { d = JSON.parse(r.stdout); } catch { rows.push({ name, ok: false, detail: 'no result (crashed or timed out)', notes: [(r.stderr || '').slice(-300)], secs: Math.round((Date.now() - t0) / 1000) }); return; }
  const notes = []; let bad = false, drops = 0, wrong = 0, duoWrong = 0, duoDrops = 0, worstKey = 0, minFps = 99, probes = 0, unanswered = 0;
  for (const room of d.results) for (const [mode, v] of Object.entries(room.modes)) {
    const lowPing = /^(0|30|60|150) ms$/.test(room.ping);
    if (mode === 'duo') { duoDrops += v.drops.landedAsDrawn + v.drops.landedElsewhere; duoWrong += v.drops.landedElsewhere; }
    else { drops += v.drops.landedAsDrawn + v.drops.landedElsewhere; wrong += v.drops.landedElsewhere; if (lowPing && v.drops.landedElsewhere) { bad = true; notes.push(`${room.ping} ${mode}: ${v.drops.landedElsewhere} pieces landed elsewhere than drawn`); } }
    if (v.keyToScreenMs) worstKey = Math.max(worstKey, v.keyToScreenMs.median);
    // A tap the piece did not answer within 150 ms (against a wall, or waiting for the next piece) is
    // normal now and then; if most taps go unanswered, the page has stopped showing keys at once.
    const answered = v.keyToScreenMs?.samples || 0, silent = v.keyNoResponse || 0;
    probes += answered + silent; unanswered += silent;
    if (answered + silent >= 8 && answered / (answered + silent) < 0.3) { bad = true; notes.push(`${room.ping} ${mode}: only ${answered} of ${answered + silent} timed key presses moved the piece within 150 ms`); }
    minFps = Math.min(minFps, v.fps);
    if (v.drops.neverConfirmed) { bad = true; notes.push(`${room.ping} ${mode}: ${v.drops.neverConfirmed} drops never confirmed`); }
  }
  for (const [kind, p] of Object.entries(d.problems)) {
    if (/landed in other columns/.test(kind)) continue; // counted above; at high ping and in Duo a few are expected
    bad = true; notes.push(`${kind} (${p.count}): ${p.samples[0]}`);
  }
  if (worstKey > 60) { bad = true; notes.push(`slowest median key-to-screen ${worstKey} ms (limit 60)`); }
  if (minFps < 50) { bad = true; notes.push(`lowest frame rate ${minFps} (limit 50)`); }
  if (drops && wrong / drops > 0.05) { bad = true; notes.push(`more than 5% of drops landed elsewhere outside Duo`); }
  rows.push({ name, ok: !bad, detail: `${d.results.length} rooms; outside Duo ${wrong} of ${drops} drops landed elsewhere, Duo ${duoWrong} of ${duoDrops}; slowest median key-to-screen ${worstKey} ms (${probes - unanswered} of ${probes} timed presses answered within 150 ms); lowest ${minFps} fps`, notes, secs: Math.round((Date.now() - t0) / 1000) });
}

passFail('Local co-op rules (node)', 'local.test.mjs');
passFail('Server: stats, health, local rounds', 'server-stats.test.mjs');
passFail('Server: reconnect and seats', 'server-reconnect.test.mjs');
passFail('Server: time alone in a room, reloads', 'server-alone.test.mjs');
passFail('Server: modes, Architect, bad messages', 'server-rest.test.mjs');
passFail('Local co-op in a real browser', 'local-browser.mjs');
passFail('Bot partner rules (node)', 'bot.test.mjs');
passFail('Play with a bot, real browser', 'bot-browser.mjs');
passFail('Screen sizes, desktop to phone', 'screens.mjs');
if (quick) online('Online game, real browsers, 0 and 300 ms ping', { ROOMS: '[[0,0],[300,300]]', MODES: 'shared,split,duo,relay' }, 25);
else online('Online game, real browsers, all modes, 0 / 150 / 300 / 600 / mixed ping', { ROOMS: '[[0,0],[150,150],[300,300],[600,600],[30,300]]' }, 25);

const report = rows.map((r) => `${r.ok ? 'PASS' : 'FAIL'}  ${r.name}  (${r.secs} s)\n      ${r.detail}${r.notes.map((n) => `\n      - ${n}`).join('')}`).join('\n');
console.log(report);
const failed = rows.filter((r) => !r.ok).length;
console.log(failed ? `\n${failed} of ${rows.length} parts FAILED` : `\nall ${rows.length} parts passed`);
fs.writeFileSync(path.join(os.tmpdir(), 'tpt-last-test-run.txt'), `${new Date().toISOString()}\n${report}\n`);
process.exit(failed ? 1 : 0);
