// The bot partner: does it play sensibly in every mode? node tests/bot.test.mjs
// Two bots play each other at 20x speed (one as player 1, one as player 2).
import { createLocalGame } from '../public/local.js';
import { createBot } from '../public/bot.js';
let fails = 0;
const ok = (cond, name, extra = '') => { console.log(`${cond ? 'PASS' : 'FAIL'} ${name} ${extra}`); if (!cond) fails++; };
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function run(mode, ms) {
  let errors = 0;
  const g = createLocalGame();
  g.start(mode);
  // the game itself also runs faster: shorten its gravity by reaching in through the timer
  const bots = mode === 'duo' ? [createBot(g, { slot: 1, speed: 0.05 })] : [createBot(g, { slot: 0, speed: 0.05 }), createBot(g, { slot: 1, speed: 0.05 })];
  let games = 0, best = { lines: 0, level: 1, arch: 1, score: 0 };
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    await sleep(50);
    try {
      const s = g.state();
      best.lines = Math.max(best.lines, s.lines); best.score = Math.max(best.score, s.score);
      if (s.architectLevel) best.arch = Math.max(best.arch, s.architectLevel);
      if (mode === 'duo' && s.players[0].piece && Math.random() < 0.15) g.act(0, 'drop'); // the "person" just drops wherever it is
      if (s.gameOver) { games++; g.start(mode); }
    } catch (e) { errors++; }
  }
  bots.forEach((b) => b.stop()); g.stop();
  return { games, ...best, errors };
}

for (const mode of ['shared', 'split', 'garbage', 'relay', 'architect']) {
  const r = await run(mode, 12000);
  const good = mode === 'architect' ? r.arch >= 2 : r.lines >= 4;
  ok(good && !r.errors, `${mode}: two bots play and score`, JSON.stringify(r));
}
// Duo: the bot only turns the piece, never moves or drops it
{
  const g = createLocalGame(); g.start('duo');
  const b = createBot(g, { slot: 1, speed: 0.05 });
  const x0 = g.state().players[0].piece.x, pid0 = g.state().players[0].pid;
  await sleep(1500);
  const s = g.state();
  ok(s.players[0].piece.x === x0 || s.players[0].pid !== pid0, 'duo: the bot never moves the shared piece sideways');
  b.stop(); g.stop();
}
// the bot stops when told to
{
  const g = createLocalGame(); g.start('shared');
  const b = createBot(g, { slot: 1, speed: 0.05 });
  await sleep(600); b.stop();
  const pid = g.state().players[1].pid, piece = JSON.stringify(g.state().players[1].piece);
  g.pause();
  await sleep(600);
  ok(g.state().players[1].pid === pid && JSON.stringify(g.state().players[1].piece) === piece, 'stop(): the bot presses nothing afterwards');
  g.stop();
}

// ---- how it behaves next to a person: a pretend clock, the bot at its real speed ----
function clock() {
  let t = 1e6, id = 1; const ev = new Map();
  return {
    now: () => t,
    setTimeout: (fn, ms = 0) => { ev.set(id, { at: t + Math.max(0, ms), fn }); return id++; },
    clearTimeout: (i) => { ev.delete(i); },
    setInterval: (fn, ms) => { ev.set(id, { at: t + ms, fn, every: ms }); return id++; },
    clearInterval: (i) => { ev.delete(i); },
    run(ms) {
      const until = t + ms;
      for (;;) {
        let bi = null, b = null;
        for (const [i, e] of ev) if (!b || e.at < b.at) { b = e; bi = i; }
        if (!b || b.at > until) { t = until; return; }
        t = b.at;
        if (b.every) b.at += b.every; else ev.delete(bi);
        b.fn();
      }
    },
  };
}
function seeded(seed) { let a = seed; return () => { a = (a * 1664525 + 1013904223) >>> 0; return a / 4294967296; }; }
function table(mode, seed = 7) {
  const c = clock();
  const g = createLocalGame({ timers: c, now: c.now, random: seeded(seed) });
  g.start(mode);
  const b = createBot(g, { slot: 1, timers: c, now: c.now, random: seeded(seed + 1) });
  return { c, g, b };
}
const cells = (board, v, x0 = 0, x1 = 9) => board.reduce((n, row) => n + row.filter((c, x) => c === v && x >= x0 && x <= x1).length, 0);

// A person who presses nothing for 20 s does not come back to a board the bot filled alone
for (const mode of ['shared', 'garbage', 'architect']) {
  const { c, g, b } = table(mode);
  const p0 = g.state().players.map((p) => p.pid);
  c.run(20000);
  const [theirs, mine] = g.state().players.map((p, k) => p.pid - p0[k]); // pieces each has landed
  ok(mine >= 2 && mine <= theirs + 4, `${mode}: the bot does not run ahead of a person who is not playing`, `bot ${mine} pieces, person ${theirs} after 20 s`);
  b.stop(); g.stop();
}
// ... and it plays at its own speed again as soon as the person does
{
  const { c, g, b } = table('shared');
  c.run(8000);
  const before = g.state().players[1].pid;
  for (let i = 0; i < 6; i++) { g.act(0, 'drop'); c.run(1500); }
  const after = g.state().players[1].pid;
  ok(after - before >= 5, 'shared: when the person drops pieces, the bot keeps up', `${after - before} bot pieces for 6 of the person's`);
  b.stop(); g.stop();
}
// Split: its half does not tower over the half of a person who is not playing
{
  const { c, g, b } = table('split');
  c.run(20000);
  const s = g.state(), mine = cells(s.board, 101), theirs = cells(s.board, 100);
  ok(!s.gameOver && mine <= theirs + 16, 'split: the bot waits for the other half', `bot ${mine} blocks, person ${theirs} after 20 s`);
  ok(cells(s.board, 101, 0, 4) <= 2, 'split: the bot keeps its blocks out of the person\'s half', `${cells(s.board, 101, 0, 4)} of its blocks left of the middle`);
  b.stop(); g.stop();
}
// Duo: it turns the piece early, and leaves it alone while the person is steering
{
  let earlyTurns = 0, pieces = 0, turnsWhileSteering = 0;
  for (let seed = 1; seed <= 12; seed++) {
    const { c, g, b } = table('duo', seed * 31);
    for (let n = 0; n < 4 && !g.state().gameOver; n++) {
      const rot0 = g.state().players[0].piece.rot;
      c.run(900); // the person looks at the piece; the bot shows the rotation it likes
      pieces++; if (g.state().players[0].piece.rot !== rot0) earlyTurns++;
      const dir = n % 2 ? 'left' : 'right';
      let rot = g.state().players[0].piece.rot;
      for (let k = 0; k < 3; k++) { g.act(0, dir); c.run(250); const r = g.state().players[0].piece.rot; if (r !== rot) turnsWhileSteering++; rot = r; }
      c.run(1200); // parked: now it may turn it for this column
      g.act(0, 'drop'); c.run(200);
    }
    b.stop(); g.stop();
  }
  ok(earlyTurns >= pieces / 4, 'duo: the bot turns a new piece before the person has to decide', `${earlyTurns} of ${pieces} pieces turned in the first 0.9 s`);
  ok(turnsWhileSteering === 0, 'duo: the bot does not turn the piece while the person is steering it', `${turnsWhileSteering} turns during steering`);
}
// Hold: over a long Relay game with itself the bot swaps a piece now and then
{
  const c = clock();
  const g = createLocalGame({ timers: c, now: c.now, random: seeded(5) });
  g.start('relay');
  const bots = [0, 1].map((slot) => createBot(g, { slot, timers: c, now: c.now, random: seeded(9 + slot) }));
  let holds = 0; const last = [null, null];
  for (let i = 0; i < 600 && !g.state().gameOver; i++) { c.run(200); g.state().players.forEach((p, k) => { if (p.hold !== last[k]) { holds++; last[k] = p.hold; } }); }
  ok(holds >= 2 && g.state().lines >= 10, 'relay: two bots use hold and clear lines at real speed', `${holds} holds, ${g.state().lines} lines in 2 minutes`);
  bots.forEach((b) => b.stop()); g.stop();
}
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
