// The stats the server keeps: rounds, play time, players, sources, modes,
// local rounds, device health and its limits. node tests/server-stats.test.mjs
import { spawn } from 'child_process';
import fs from 'fs'; import os from 'os'; import path from 'path';
import { fileURLToPath } from 'url';
import WS from 'ws';
const repo = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'tpt-stats-'));
const PORT = 3996;
const srv = spawn(process.execPath, ['server.js'], { cwd: repo, env: { ...process.env, PORT: String(PORT), STATS_FILE: path.join(dir, 'stats.json'), STATS_SAVE_MS: '500', STATS_KEY: 'testkey' }, stdio: ['ignore', 'pipe', 'pipe'] });
let log = ''; srv.stdout.on('data', (d) => { log += d; }); srv.stderr.on('data', (d) => { log += d; });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
let fails = 0;
const say = (name, cond, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
await sleep(1200);
const UA = { headers: { 'User-Agent': 'Mozilla/5.0 (Windows NT 10.0) Chrome/120' } };
const PHONE = { headers: { 'User-Agent': 'Mozilla/5.0 (Linux; Android 14) Chrome/120 Mobile' } };
function client(q, opts = UA) {
  const ws = new WS(`ws://localhost:${PORT}/?${new URLSearchParams(q)}`, opts);
  ws.msgs = []; ws.on('message', (m) => ws.msgs.push(JSON.parse(m)));
  return new Promise((r) => ws.on('open', () => r(ws)));
}
const A = await client({ p: 'a'.repeat(32), s: '?utm_source=x', r: '' });
await sleep(300);
const code = A.msgs.find((m) => m.type === 'welcome').code;
const B = await client({ p: 'b'.repeat(32), s: `?room=${code}`, r: '' }, PHONE);
await sleep(200);
B.send(JSON.stringify({ type: 'join', code }));
await sleep(300);
for (let i = 0; i < 12; i++) { A.send(JSON.stringify({ type: 'drop', seq: i + 1 })); B.send(JSON.stringify({ type: 'drop', seq: i + 1 })); await sleep(100); }
A.send(JSON.stringify({ type: 'gameOver' })); await sleep(300);
A.send(JSON.stringify({ type: 'restart' })); await sleep(300);
A.send(JSON.stringify({ type: 'setMode', mode: 'split' })); await sleep(300);

// pings are answered, at most one per 5 s
A.send(JSON.stringify({ type: 'rtt', t: 123 })); A.send(JSON.stringify({ type: 'rtt', t: 124 })); await sleep(200);
say('ping is answered once, a second one right after is ignored', A.msgs.filter((m) => m.type === 'rtt').length === 1 && A.msgs.find((m) => m.type === 'rtt').t === 123);
// health: one report per 30 s per connection, numbers capped, split phone / computer
for (let i = 0; i < 50; i++) A.send(JSON.stringify({ type: 'health', errors: 1e9, moves: 1e9, corrections: 2, reconnects: 1, longTasks: 1, pings: [40, 250, 'x', -1], errorMsgs: ['boom <b>'] }));
B.send(JSON.stringify({ type: 'health', moves: 10, pings: [600] }));
// local rounds
A.send(JSON.stringify({ type: 'localRound', what: 'start', mode: 'shared' }));
A.send(JSON.stringify({ type: 'localRound', what: 'end', mode: 'shared', ms: 5000 }));
A.send(JSON.stringify({ type: 'localRound', what: 'start', mode: 'tennis' })); // not a mode
// bot games: button presses, how they ended, score, pieces, invites after
A.send(JSON.stringify({ type: 'botEvent', what: 'click' })); A.send(JSON.stringify({ type: 'botEvent', what: 'nonsense' }));
A.send(JSON.stringify({ type: 'localRound', what: 'start', mode: 'duo', kind: 'bot' }));
A.send(JSON.stringify({ type: 'localRound', what: 'end', mode: 'duo', kind: 'bot', ms: 60000, reason: 'gameover', score: 1200, lines: 9, mine: 20, bots: 22 }));
A.send(JSON.stringify({ type: 'localRound', what: 'start', mode: 'shared', kind: 'bot' }));
A.send(JSON.stringify({ type: 'localRound', what: 'end', mode: 'shared', kind: 'bot', ms: 30000, reason: 'whatever', score: -5, lines: 'x', mine: 4, bots: 6 }));
A.send(JSON.stringify({ type: 'botEvent', what: 'invite' }));
await sleep(300);
B.close(); await sleep(1500);

// how people play: someone alone who leaves, a card-link visit (person and bot), health extras
const L = await client({ p: 'c'.repeat(32) }); await sleep(200); L.close(); await sleep(300);
// alone and tried something (a key or tap), then left; a robot that ran the page; a first move in a bot round
const T = await client({ p: 'e'.repeat(32) }); await sleep(100); T.send(JSON.stringify({ type: 'touched' })); T.send(JSON.stringify({ type: 'botEvent', what: 'move' })); await sleep(200); T.close(); await sleep(300);
const R = await client({ p: 'f'.repeat(32) }, { headers: { 'User-Agent': 'Mozilla/5.0 (compatible; Googlebot/2.1; +http://www.google.com/bot.html)' } }); await sleep(200); R.close(); await sleep(300);
// first press: a phone that scrolled first (sent twice: only the first counts), a computer that pressed invite, a made-up word
const P1 = await client({ p: 'g'.repeat(32) }, PHONE); await sleep(100); P1.send(JSON.stringify({ type: 'touched' })); P1.send(JSON.stringify({ type: 'first', what: 'scroll', ms: 3200 })); P1.send(JSON.stringify({ type: 'first', what: 'bot', ms: 9000 })); await sleep(200); P1.close(); await sleep(300);
const C1 = await client({ p: 'h'.repeat(32) }); await sleep(100); C1.send(JSON.stringify({ type: 'touched' })); C1.send(JSON.stringify({ type: 'first', what: 'invite', ms: 1500 })); await sleep(200); C1.close(); await sleep(300);
const C2 = await client({ p: 'i'.repeat(32) }); await sleep(100); C2.send(JSON.stringify({ type: 'touched' })); C2.send(JSON.stringify({ type: 'first', what: '<b>hack</b>', ms: 'soon' })); await sleep(200); C2.close(); await sleep(300);
await fetch(`http://localhost:${PORT}/r`, { ...UA, redirect: 'manual' });
await fetch(`http://localhost:${PORT}/r`, { headers: { 'User-Agent': 'facebookexternalhit/1.1' }, redirect: 'manual' });
const H = await client({ p: 'd'.repeat(32) }); await sleep(200);
H.send(JSON.stringify({ type: 'health', moves: 3, invites: 2, inviteShare: 1, shareSheet: 1, shareDownload: 1, keysMoves: 40, touchMoves: 10, screen: '1280-1599', firstMoves: [1500, 7000, 'x'] }));
await sleep(200); H.close(); await sleep(300);
const json = await (await fetch(`http://localhost:${PORT}/stats?key=testkey&format=json`, UA)).json();
const html = await (await fetch(`http://localhost:${PORT}/stats?key=testkey`, UA)).text();
const d = Object.values(json.days).at(-1);
say('report needs the key', (await fetch(`http://localhost:${PORT}/stats`, UA)).status === 404 && (await fetch(`http://localhost:${PORT}/stats?key=wrong`, UA)).status === 404);
say('rounds, finished rounds and play time', d.rounds >= 3 && d.roundsFinished >= 3 && d.playMs > 0, JSON.stringify({ rounds: d.rounds, finished: d.roundsFinished, playMs: d.playMs }));
say('two different players, one friend joined', d.players === 2 && d.newPlayers === 2 && d.friendsJoined === 1 && json.uniquePlayers.allTime === 2);
say('sources: campaign tag and invite link', d.gameSources['utm:x'] === 1 && d.gameSources['invite link'] === 1 && d.joinSources['invite link'] === 1, JSON.stringify(d.gameSources));
say('modes: split picked once, rounds per mode', d.modes.split?.picked === 1 && d.modes.split?.rounds === 1 && d.modes.shared?.rounds >= 2, JSON.stringify(d.modes));
say('local rounds under their own name, wrong mode refused, not in best scores', d.modes.localshared?.rounds === 1 && d.modes.localshared?.finished === 1 && d.modes.localshared?.playMs === 5000 && !d.modes.localtennis && !json.best.localshared, JSON.stringify(d.modes.localshared));
const hc = d.health?.computer, hp = d.health?.phone;
say('health: 50 reports in a row count as one, numbers capped', hc?.reports === 2 && hc.errors === 100 && hc.moves === 20003 /* + the later 'how people play' report */ && hc.corrections === 2 && hc.pings === 2, JSON.stringify(hc));
say('health: phone kept apart, slow ping in its bucket', hp?.reports === 1 && hp.moves === 10 && hp.pingBuckets['400+'] === 1, JSON.stringify(hp));
say('report page: all sections, no NaN / undefined, error text escaped', ['Players and play time', 'Best scores by mode', 'Friend joined, by source', 'Modes (counting', "How the game runs on players' devices", 'Local co-op: Shared'].every((t) => html.includes(t)) && !/NaN|undefined/.test(html) && html.includes('boom &lt;b&gt;') && !html.includes('boom <b>'));
await sleep(700);
const b = d.bot;
say('bot games: presses, games, how they ended, score and pieces', b && b.clicks === 1 && b.invites === 1 && b.games === 2 && b.playMs === 90000 && b.score === 1200 && b.lines === 9 && b.mine === 24 && b.bots === 28 && b.ends.gameover === 1 && b.ends.restart === 1 && d.modes.botduo?.rounds === 1, JSON.stringify(b));
say('report page shows the bot table', html.includes('Games with the bot') && html.includes('Game over 1') && html.includes('46%'));
say('report page shows the new alone counts', html.includes('Opened the game alone') && html.includes('did nothing at all') && html.includes('Robots that ran the game page') && html.includes('Games where the person moved'));
const pl = d.play || {};
const sum = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
say('alone: the host who waited found a partner (the joining friend is not counted)', sum(pl.alone_paired) === 1 && !pl.lone_paired, JSON.stringify(pl.alone_paired));
say('alone: left after doing nothing, after trying something, robots apart, timed to the page closing', sum(pl.alone_leftUntouched) === 2 && pl.alone_leftUntouched['<5 s'] === 2 && sum(pl.alone_left) === 4 && pl.alone_robots === 1 && !pl.alone_leftAfterBot, JSON.stringify({ untouched: pl.alone_leftUntouched, left: pl.alone_left, robots: pl.alone_robots }));
say('bot rounds where the person moved', d.bot?.moved === 1, JSON.stringify(d.bot));
say('first press: what and how soon, phones and computers apart, once per visit, unknown words = other', pl.first_phone?.scroll === 1 && !pl.first_phone?.bot && pl.first_computer?.invite === 1 && pl.first_computer?.other === 1 && pl.firstAfter_phone?.['2-5 s'] === 1 && pl.firstAfter_computer?.['<2 s'] === 1 && !Object.keys(pl.first_computer).some((k) => k.includes('<')), JSON.stringify({ c: pl.first_computer, p: pl.first_phone, ac: pl.firstAfter_computer, ap: pl.firstAfter_phone }));
say('alone, phones apart: the phone that left after trying something', sum(pl.alone_phone_left) === 1 && !pl.alone_phone_leftUntouched && !pl.alone_phone_paired, JSON.stringify({ pl: pl.alone_phone_left, pu: pl.alone_phone_leftUntouched }));
say('report page shows the first-press table and the phone rows', html.includes('First thing pressed by someone alone') && html.includes('Phones (') && html.includes('Computers ('));
say('a pair split up after its rounds', pl.pairs === 1 && sum(pl.pairRounds) === 1, JSON.stringify({ pairs: pl.pairs, rounds: pl.pairRounds }));
say('online round endings and game-over levels per mode', pl.ends?.shared?.gameover >= 1 && pl.ends?.shared?.mode === 1 && pl.ends?.split?.left === 1 && sum(pl.levels?.shared) >= 1, JSON.stringify({ ends: pl.ends, levels: pl.levels }));
say('rounds by hour', sum(pl.hours) === d.rounds, JSON.stringify(pl.hours));
say('card link visits: people only', pl.cardVisits === 1);
say('invites, shares, keys and taps, screens, first moves', pl.invites === 2 && pl.inviteShare === 1 && pl.shareSheet === 1 && pl.shareDownload === 1 && pl.keysMoves === 40 && pl.touchMoves === 10 && pl.screens?.['computer 1280-1599'] === 1 && pl.firstMove?.['<2 s'] === 1 && pl.firstMove?.['5-10 s'] === 1, JSON.stringify(pl));
say('report page shows how people play', html.includes('How people play') && html.includes('Rounds a pair played') && html.includes('Level reached at game over') && !/NaN|undefined/.test(html));
say('saved to disk', fs.existsSync(path.join(dir, 'stats.json')) && JSON.parse(fs.readFileSync(path.join(dir, 'stats.json'), 'utf8')).version === 2);
A.close(); srv.kill();
const errs = log.split('\n').filter((l) => / ERR |uncaught|stats: /i.test(l));
say('no server errors', errs.length === 0, errs[0] || '');
try { fs.rmSync(dir, { recursive: true, force: true }); } catch {}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
