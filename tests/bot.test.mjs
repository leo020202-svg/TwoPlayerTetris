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
console.log(fails ? `\n${fails} FAILED` : '\nall passed');
process.exit(fails ? 1 : 0);
