// Internal visitor stats for twoplayertetris.com. Only the owner sees them.
//
// The report is served at /stats, and only with the right STATS_KEY (a Fly
// secret). Without the key the URL is an ordinary 404, so visitors never see it.
//
// What counts as a visit: the page's own script (public/page.js) reporting
// that it ran in a browser. Many bots download the HTML with a browser-like
// user agent but never run JavaScript, so raw page requests are only kept as a
// separate "requests" figure.
//
// Privacy: no IP addresses or browser strings are stored. Unique visitors are
// counted with a salted hash, and the salt is replaced every day, so nobody can
// be followed from one day to the next.
//
// Players (since 15 Dec 2026): the game keeps a random ID in the browser's
// local storage. The server stores only a hash of it, with the first and last
// day it played a round, so returning players can be told from new ones. It is
// never linked to an IP address, a name or anything else.

import fs from 'fs';
import path from 'path';
import crypto from 'crypto';

const VERSION = 2;
const NUM_FIELDS = ['visitors', 'pageViews', 'gameLoads', 'friendsJoined', 'rounds', 'mobile', 'bots', 'requests',
  'roundsFinished', 'playMs', 'players', 'newPlayers'];
const MAX_ROUND_MS = 2 * 3_600_000; // a round longer than this is someone who walked away
const MAX_KEYS = 60; // distinct pages/sources kept per day, so junk referrers can't bloat the file
const DAY_MS = 86_400_000;

// Real browsers start with "Mozilla/5.0" and don't name themselves as tools.
const BOT_UA = /bot|crawl|spider|slurp|lighthouse|headless|preview|scan|monitor|uptime|pingdom|statuscake|gtmetrix|pagespeed|curl|wget|python|httpclient|okhttp|java\/|go-http|node|axios|undici|facebookexternalhit|embedly|whatsapp|telegram|discord|skype|vkshare|pinterest|yandex|baidu|ahrefs|semrush|mj12|petal|gpt|claude|anthropic|perplexity|bytespider|ccbot|dataforseo|screaming|inspectiontool|googleother|feedfetcher|validator/i;
const MOBILE_UA = /Mobi|Android|iPhone|iPad|iPod/i;

const KNOWN_SOURCES = [
  [/(^|\.)google\.[a-z.]+$/, 'google'],
  [/(^|\.)bing\.com$/, 'bing'],
  [/(^|\.)duckduckgo\.com$/, 'duckduckgo'],
  [/(^|\.)yahoo\.[a-z.]+$/, 'yahoo'],
  [/(^|\.)facebook\.com$/, 'facebook'],
  [/(^|\.)instagram\.com$/, 'instagram'],
  [/(^|\.)reddit\.com$/, 'reddit'],
  [/^(t\.co|x\.com|twitter\.com)$/, 'x/twitter'],
  [/(^|\.)youtube\.com$/, 'youtube'],
  [/(^|\.)tiktok\.com$/, 'tiktok'],
  [/(^|\.)discord(app)?\.com$/, 'discord'],
  [/^com\.google\.android\.gm$/, 'gmail app'],
];

const today = () => new Date().toISOString().slice(0, 10);
const daysBack = (n) => Array.from({ length: n }, (_, i) => new Date(Date.now() - i * DAY_MS).toISOString().slice(0, 10));
const emptyDay = () => ({
  visitors: 0, pageViews: 0, gameLoads: 0, friendsJoined: 0, rounds: 0, mobile: 0, bots: 0, requests: 0,
  roundsFinished: 0, playMs: 0, players: 0, newPlayers: 0,
  pages: {}, sources: {}, gameSources: {}, joinSources: {},
  modes: {}, // mode -> { picked, rounds, finished, playMs } (since 16 Dec 2026)
  health: {}, // 'phone' | 'computer' -> emptyHealth() (since 16 Dec 2026)
  bot: null, // games with the computer partner: emptyBot() once there is one (since 17 Dec 2026)
  play: null, // how people play: lone waits, rounds per pair, round endings, levels, hours, invites, shares, screens (since 17 Dec 2026)
});

const MODE_FIELDS = ['picked', 'rounds', 'finished', 'playMs'];
// ---- how people play (all counts; nothing per person) ----
const bucket = (v, edges) => { for (const [max, label] of edges) if (v < max) return label; return edges.at(-1)[1]; };
// Alone in a room, counted this way since 19 Dec 2026: up to the page being closed, finer at the start.
// (Before that, lone_* was timed to the room closing 10 minutes later and counted the joining friend too.)
const ALONE_BUCKETS = [[5_000, '<5 s'], [15_000, '5-15 s'], [60_000, '15-60 s'], [300_000, '1-5 min'], [Infinity, '5 min+']];
// What someone alone pressed first, and how long after the page opened (since 19 Dec 2026).
const FIRST_WHATS = ['invite', 'join', 'bot', 'keyboard', 'mode', 'game buttons', 'board', 'key', 'typing', 'name', 'colour', 'link', 'scroll', 'other'];
const FIRST_AFTER_BUCKETS = [[2_000, '<2 s'], [5_000, '2-5 s'], [15_000, '5-15 s'], [60_000, '15-60 s'], [Infinity, '1 min+']];
const PAIR_BUCKETS = [[2, '1'], [3, '2'], [6, '3-5'], [11, '6-10'], [Infinity, '11+']];
const LEVEL_BUCKETS = [[2, '1'], [3, '2'], [4, '3'], [5, '4'], [7, '5-6'], [10, '7-9'], [Infinity, '10+']];
const FIRST_MOVE_BUCKETS = [[2000, '<2 s'], [5000, '2-5 s'], [10_000, '5-10 s'], [30_000, '10-30 s'], [Infinity, '30 s+']];
const SCREEN_BUCKETS = ['<400', '400-767', '768-1279', '1280-1599', '1600+'];
// Adds every number in b into t, at any depth.
function addDeep(t, b) {
  for (const [k, v] of Object.entries(b || {})) {
    if (typeof v === 'number') t[k] = (t[k] || 0) + v;
    else if (v && typeof v === 'object') addDeep((t[k] ??= {}), v);
  }
  return t;
}
const bump2 = (obj, a, b, n = 1) => { const o = (obj[a] ??= {}); o[b] = (o[b] || 0) + n; };

const BOT_ENDS = ['gameover', 'stop', 'friend', 'keyboard', 'restart', 'mode', 'left'];
const emptyBot = () => ({ clicks: 0, invites: 0, games: 0, moved: 0, playMs: 0, score: 0, lines: 0, mine: 0, bots: 0, ends: {} });
function addBot(t, b) {
  for (const f of ['clicks', 'invites', 'games', 'moved', 'playMs', 'score', 'lines', 'mine', 'bots']) t[f] = (t[f] || 0) + (b[f] || 0);
  for (const [k, n] of Object.entries(b.ends || {})) t.ends[k] = (t.ends[k] || 0) + n;
}
const LOCAL_ROUND_MODES = ['shared', 'split', 'garbage', 'relay', 'duo', 'architect']; // local co-op, counted as local<mode>

// How the game runs on players' devices (since 16 Dec 2026), split phone / computer.
const HEALTH_FIELDS = ['reports', 'errors', 'corrections', 'moves', 'reconnects', 'longTasks', 'pings', 'pingMsSum'];
const PING_BUCKETS = [[50, '<50'], [100, '50-100'], [200, '100-200'], [400, '200-400'], [Infinity, '400+']];
const emptyHealth = () => ({ reports: 0, errors: 0, corrections: 0, moves: 0, reconnects: 0, longTasks: 0, pings: 0, pingMsSum: 0, pingBuckets: {}, errorMsgs: {} });
const count = (v, max) => (Number.isFinite(v) && v > 0 ? Math.min(max, Math.floor(v)) : 0);
function addHealth(t, h) {
  for (const f of HEALTH_FIELDS) t[f] = (t[f] || 0) + (h[f] || 0);
  for (const [k, n] of Object.entries(h.pingBuckets || {})) t.pingBuckets[k] = (t.pingBuckets[k] || 0) + n;
  for (const [k, n] of Object.entries(h.errorMsgs || {})) t.errorMsgs[k] = (t.errorMsgs[k] || 0) + n;
}
function modeCounts(day, mode) {
  day.modes ??= {};
  return (day.modes[mode] ??= { picked: 0, rounds: 0, finished: 0, playMs: 0 });
}
const okMode = (mode) => typeof mode === 'string' && /^[a-z]{2,20}$/.test(mode);

const add = (obj, field, n = 1) => { obj[field] = (obj[field] || 0) + n; };

function isHuman(ua) {
  return typeof ua === 'string' && ua.startsWith('Mozilla/5.0') && !BOT_UA.test(ua);
}

function isInternal(req) {
  return /(?:^|;\s*)tpt_internal=1(?:;|$)/.test(req.headers.cookie || '');
}

function bump(counts, key) {
  if (!(key in counts) && Object.keys(counts).length >= MAX_KEYS) key = '(other)';
  counts[key] = (counts[key] || 0) + 1;
}

// Where a visit came from: utm_source if the link had one, else the referring
// site. Returns null for clicks between our own pages (not a new arrival).
function sourceOf(referrer, query, ownHosts) {
  const utm = (query.get('utm_source') || '').toLowerCase().replace(/[^a-z0-9._-]/g, '').slice(0, 40);
  if (utm) return `utm:${utm}`;
  if (query.has('room')) return 'invite link';
  if (!referrer) {
    if (query.has('fbclid')) return 'facebook';
    if (query.has('gclid')) return 'google ads';
    return '(direct)';
  }
  let host;
  try { host = new URL(referrer).hostname.toLowerCase(); } catch { return '(direct)'; }
  host = host.replace(/^(www|m|l|lm|out|old)\./, '');
  if (!host) return '(direct)';
  if (ownHosts.has(host)) return null;
  for (const [re, name] of KNOWN_SOURCES) if (re.test(host)) return name;
  return host.slice(0, 60);
}

export function createStats({ file, ownHosts, saveMs = 30_000, keepDays = 400, logErr = console.error }) {
  let dirty = false;
  const state = load() || { version: VERSION, since: new Date().toISOString(), days: {}, current: null };
  state.best ??= {};    // mode -> { score, lines, level, date }
  state.players ??= {}; // hash of the browser's random player ID -> { first, last } day
  state.endScores ??= {}; // mode -> team scores of recent rounds that ended in game over (for "Top X% of teams")
  state.feedback ??= [];  // messages from the feedback form, newest last (shown on the report)
  let visitorHashes = new Set(state.current?.date === today() ? state.current.hashes || [] : []);
  rollover();
  setInterval(save, saveMs).unref();

  function load() {
    try {
      const saved = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (saved?.version === VERSION && saved.days && typeof saved.since === 'string') return saved;
      // Older counting method (raw page requests): start over rather than mix the two.
      logErr(`stats: ${file} is format v${saved?.version}; starting fresh, old file kept as .v${saved?.version}`);
      try { fs.renameSync(file, `${file}.v${saved?.version}-${Date.now()}`); } catch {}
      return null;
    } catch (err) {
      if (err.code === 'ENOENT') return null;
      logErr(`stats: could not read ${file} (${err.message}); starting fresh, old file kept as .bad`);
      try { fs.renameSync(file, `${file}.bad-${Date.now()}`); } catch {}
      return null;
    }
  }

  function save() {
    if (!dirty) return;
    try {
      state.current.hashes = [...visitorHashes];
      fs.mkdirSync(path.dirname(file), { recursive: true });
      const tmp = `${file}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify(state));
      fs.renameSync(tmp, file);
      dirty = false;
    } catch (err) {
      logErr(`stats: save failed: ${err.message}`);
    }
  }

  // New UTC day: fresh salt, forget yesterday's visitor hashes, drop old days.
  function rollover() {
    const day = today();
    if (state.current?.date === day) return;
    state.current = { date: day, salt: crypto.randomBytes(16).toString('hex'), hashes: [] };
    visitorHashes = new Set();
    const cutoff = new Date(Date.now() - keepDays * DAY_MS).toISOString().slice(0, 10);
    for (const key of Object.keys(state.days)) if (key < cutoff) delete state.days[key];
    dirty = true;
  }

  function currentDay() {
    rollover();
    return (state.days[state.current.date] ??= emptyDay());
  }

  function countVisitor(day, ip, ua) {
    const hash = crypto.createHash('sha256').update(`${state.current.salt}|${ip}|${ua}`).digest('hex').slice(0, 16);
    if (visitorHashes.has(hash)) return;
    visitorHashes.add(hash);
    day.visitors = visitorHashes.size;
  }

  return {
    isInternal,
    isHumanReq: (req) => isHuman(req?.headers?.['user-agent'] || ''),

    // The server sent an HTML page (200, or 304 when the browser had it cached).
    // Only a raw "requests" figure: bots often fetch pages without running them.
    htmlRequest(req, status) {
      if (req.method !== 'GET' || (status !== 200 && status !== 304)) return;
      if (/prefetch|prerender/i.test(req.headers['sec-purpose'] || req.headers.purpose || '')) return;
      if (isInternal(req)) return;
      const day = currentDay();
      day.requests++;
      if (!isHuman(req.headers['user-agent'] || '')) day.bots++;
      dirty = true;
    },

    // A page's script ran in a browser (public/page.js): this is a page view.
    // `path` is an existing page, already checked by the server.
    pageBeacon(req, ip, { path: page, referrer, query }) {
      if (isInternal(req)) return;
      const ua = req.headers['user-agent'] || '';
      const day = currentDay();
      dirty = true;
      if (!isHuman(ua)) { day.bots++; return; } // headless tools that do run JavaScript
      day.pageViews++;
      if (MOBILE_UA.test(ua)) day.mobile++;
      bump(day.pages, page);
      const source = sourceOf(referrer, query, ownHosts);
      if (source) bump(day.sources, source);
      countVisitor(day, ip, ua);
    },

    // The game page opened its connection to the server.
    gameLoad(req, ip, internal, source) {
      if (internal) return;
      const ua = req.headers['user-agent'] || '';
      const day = currentDay();
      dirty = true;
      if (!isHuman(ua)) { day.bots++; return; }
      day.gameLoads++;
      if (source) { day.gameSources ??= {}; bump(day.gameSources, source); }
      countVisitor(day, ip, ua);
    },

    // Where a game page came from, sent by the page on its WebSocket URL.
    sourceFor(query) {
      const ref = query.get('r') || '';
      let inner;
      try { inner = new URLSearchParams(query.get('s') || ''); } catch { inner = new URLSearchParams(); }
      return sourceOf(ref, inner, ownHosts) || '(own pages)';
    },

    friendJoined(source) {
      const day = currentDay();
      add(day, 'friendsJoined');
      day.joinSources ??= {};
      if (source) bump(day.joinSources, source);
      dirty = true;
    },

    // Someone pressed a mode button (every room starts in Shared, so this shows
    // which modes people choose on purpose).
    modePicked(mode) {
      if (!okMode(mode)) return;
      add(modeCounts(currentDay(), mode), 'picked');
      dirty = true;
    },

    // playerIds: the random IDs the players' browsers sent (may be empty).
    roundStarted(playerIds = [], mode) {
      const day = currentDay();
      add(day, 'rounds');
      bump2((day.play ??= {}), 'hours', String(new Date().getUTCHours())); // when people play (UTC)
      if (okMode(mode)) add(modeCounts(day, mode), 'rounds');
      for (const id of playerIds) {
        if (typeof id !== 'string' || !/^[a-f0-9]{16,64}$/.test(id)) continue;
        const hash = crypto.createHash('sha256').update(`tpt-player|${id}`).digest('hex').slice(0, 16);
        const seen = state.players[hash];
        if (!seen) { state.players[hash] = { first: state.current.date, last: state.current.date }; add(day, 'players'); add(day, 'newPlayers'); }
        else if (seen.last !== state.current.date) { seen.last = state.current.date; add(day, 'players'); }
      }
      dirty = true;
    },

    // How a team score compares with recent rounds in the same mode that also
    // ended in game over: the share of them that scored less. Null until
    // there are enough rounds to say anything.
    rank(mode, score) {
      const list = state.endScores[mode];
      const min = Number(process.env.RANK_MIN_ROUNDS ?? 30);
      if (!Array.isArray(list) || list.length === 0 || list.length < min || typeof score !== 'number') return null;
      let below = 0;
      for (const s of list) if (s < score) below++;
      return { share: below / list.length, rounds: list.length };
    },

    roundFinished({ mode, score, lines, level, ms, gameOver = false, reason = 'restart' }) {
      if (okMode(mode)) {
        const play = (currentDay().play ??= {});
        bump2((play.ends ??= {}), mode, ['gameover', 'mode', 'left', 'restart'].includes(reason) ? reason : 'restart');
        if (gameOver && Number.isFinite(level)) bump2((play.levels ??= {}), mode, bucket(level, LEVEL_BUCKETS)); // where teams lose
      }
      // keep the last 3000 game-over scores per mode for the ranking
      if (gameOver && okMode(mode) && mode !== 'architect' && Number.isFinite(score) && score >= 0) {
        const list = (state.endScores[mode] ??= []);
        list.push(score);
        if (list.length > 3000) list.splice(0, list.length - 3000);
      }
      const day = currentDay();
      add(day, 'roundsFinished');
      const played = Math.max(0, Math.min(MAX_ROUND_MS, Math.round(ms) || 0));
      add(day, 'playMs', played);
      if (okMode(mode)) { const m = modeCounts(day, mode); add(m, 'finished'); add(m, 'playMs', played); }
      if (typeof mode === 'string' && score > 0) {
        const best = state.best[mode];
        if (!best || score > best.score) state.best[mode] = { score, lines, level, date: state.current.date };
      }
      dirty = true;
    },

    // Local co-op rounds (one keyboard, no server game), reported by the page.
    // Counted under their own mode names; never in the best scores.
    // kind 'bot': one person playing with the computer partner (counted as bot<mode>).
    localRound(what, mode, ms, kind, extra = {}) {
      if (!LOCAL_ROUND_MODES.includes(mode)) return;
      const day = currentDay();
      const m = modeCounts(day, `${kind === 'bot' ? 'bot' : 'local'}${mode}`);
      const played = Math.max(0, Math.min(MAX_ROUND_MS, Math.round(ms) || 0));
      if (what === 'start') add(m, 'rounds');
      else if (what === 'end') { add(m, 'finished'); add(m, 'playMs', played); }
      else return;
      if (kind === 'bot' && what === 'end') {
        // How the game with the bot went: how it ended, the score, and who placed the pieces.
        const b = (day.bot ??= emptyBot());
        b.games++; b.playMs += played;
        b.score += count(extra.score, 10_000_000); b.lines += count(extra.lines, 100_000);
        b.mine += count(extra.mine, 10_000); b.bots += count(extra.bots, 10_000);
        const end = BOT_ENDS.includes(extra.reason) ? extra.reason : 'restart';
        b.ends[end] = (b.ends[end] || 0) + 1;
      }
      dirty = true;
    },

    // A visitor's time alone in a room ended: a partner arrived ('paired') or they left ('left').
    // Someone who opened the game on their own (not by a friend's link): a
    // partner arrived after ms, or they closed the page after ms without one.
    // Split by what they did: played the bot, did something (key, tap, click,
    // scroll), or nothing at all. Robots that run the page are only counted.
    lone(how, ms, { playedBot = false, touched = false, human = true, phone = false } = {}) {
      if (how !== 'paired' && how !== 'left') return;
      const play = (currentDay().play ??= {});
      dirty = true;
      if (!human) { if (how === 'left') play.alone_robots = (play.alone_robots || 0) + 1; return; }
      const key = how === 'paired' ? 'paired' : playedBot ? 'leftAfterBot' : touched ? 'left' : 'leftUntouched';
      const b = bucket(Math.max(0, ms), ALONE_BUCKETS);
      bump2(play, `alone_${key}`, b); // everyone
      if (phone) bump2(play, `alone_phone_${key}`, b); // phones also apart (computers = everyone minus phones)
    },

    // Someone alone pressed something for the first time: what, how soon, on what device.
    firstAction(what, ms, phone) {
      const play = (currentDay().play ??= {});
      const dev = phone ? 'phone' : 'computer';
      bump2(play, `first_${dev}`, FIRST_WHATS.includes(what) ? what : 'other');
      if (Number.isFinite(ms)) bump2(play, `firstAfter_${dev}`, bucket(Math.max(0, ms), FIRST_AFTER_BUCKETS));
      dirty = true;
    },

    // Two players stopped playing together: how many rounds did they play?
    pairEnded(rounds, ms) {
      const play = (currentDay().play ??= {});
      bump2(play, 'pairRounds', bucket(Math.max(1, rounds | 0), PAIR_BUCKETS));
      play.pairs = (play.pairs || 0) + 1;
      play.pairMs = (play.pairMs || 0) + Math.max(0, Math.min(MAX_ROUND_MS, Math.round(ms) || 0));
      dirty = true;
    },

    // Someone opened the short link from a shared result card (people only).
    cardVisit(req) {
      if (isInternal(req) || !isHuman(req.headers['user-agent'] || '')) return;
      const play = (currentDay().play ??= {});
      play.cardVisits = (play.cardVisits || 0) + 1;
      dirty = true;
    },

    botEvent(what) {
      const field = { click: 'clicks', invite: 'invites', move: 'moved' }[what];
      if (!field) return;
      const b = (currentDay().bot ??= emptyBot());
      b[field] = (b[field] || 0) + 1;
      dirty = true;
    },

    // A game page's minute report: errors, piece corrections, reconnects, freezes, pings.
    health(msg, phone) {
      const day = currentDay();
      day.health ??= {};
      const h = (day.health[phone ? 'phone' : 'computer'] ??= emptyHealth());
      h.reports++;
      h.errors += count(msg.errors, 100);
      h.corrections += count(msg.corrections, 1000);
      h.moves += count(msg.moves, 20000);
      h.reconnects += count(msg.reconnects, 50);
      h.longTasks += count(msg.longTasks, 500);
      for (const p of Array.isArray(msg.pings) ? msg.pings.slice(0, 20) : []) {
        if (!Number.isFinite(p) || p < 0 || p > 30_000) continue;
        h.pings++; h.pingMsSum += Math.round(p);
        const label = PING_BUCKETS.find(([max]) => p < max)[1];
        h.pingBuckets[label] = (h.pingBuckets[label] || 0) + 1;
      }
      // How people play, from the same report: invites, result shares, keyboard or touch, screen, first move.
      const play = (day.play ??= {});
      const n = (k, max) => { const v = count(msg[k], max); if (v) play[k] = (play[k] || 0) + v; };
      n('invites', 50); n('inviteShare', 50); n('shareSheet', 50); n('shareDownload', 50); n('keysMoves', 20000); n('touchMoves', 20000);
      if (SCREEN_BUCKETS.includes(msg.screen)) bump2(play, 'screens', `${phone ? 'phone' : 'computer'} ${msg.screen}`);
      for (const ms of Array.isArray(msg.firstMoves) ? msg.firstMoves.slice(0, 5) : []) if (Number.isFinite(ms) && ms >= 0 && ms < 600_000) bump2(play, 'firstMove', bucket(ms, FIRST_MOVE_BUCKETS));
      for (const m of Array.isArray(msg.errorMsgs) ? msg.errorMsgs.slice(0, 3) : []) {
        if (typeof m !== 'string') continue;
        const key = m.replace(/[^\x20-\x7e]/g, '?').slice(0, 120);
        if (key in h.errorMsgs || Object.keys(h.errorMsgs).length < 20) h.errorMsgs[key] = (h.errorMsgs[key] || 0) + 1;
      }
      dirty = true;
    },

    keyOk(given) {
      const key = process.env.STATS_KEY;
      if (!key || typeof given !== 'string' || !given) return false;
      const a = crypto.createHash('sha256').update(given).digest();
      const b = crypto.createHash('sha256').update(key).digest();
      return crypto.timingSafeEqual(a, b);
    },

    flush: save,

    // A message from the feedback form, kept so it's never lost (the server
    // log doesn't last). Saved right away rather than on the next timer.
    addFeedback({ name, email, message, ua }) {
      state.feedback.push({ at: new Date().toISOString(), name, email, message, ua });
      if (state.feedback.length > 500) state.feedback.splice(0, state.feedback.length - 500);
      dirty = true;
      save();
    },

    report(format) {
      rollover();
      if (format === 'json') {
        const body = JSON.stringify({
          since: state.since, generatedAt: new Date().toISOString(),
          best: state.best, uniquePlayers: playerSummary(state), days: state.days, feedback: state.feedback,
        }, null, 2);
        return { type: 'application/json; charset=utf-8', body };
      }
      return { type: 'text/html; charset=utf-8', body: renderHtml(state) };
    },
  };
}

// ---- Report page --------------------------------------------------------------

const esc = (s) => String(s).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c]));
const num = (n) => (n || 0).toLocaleString('en-US');
const dayLabel = (key) => new Date(`${key}T00:00:00Z`).toLocaleDateString('en-GB', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });

function feedbackSection(list) {
  if (!list?.length) return '<h2>Feedback</h2><p class="muted">No messages yet.</p>';
  const rows = list.slice().reverse().map((f) => `<tr><td style="white-space:nowrap">${esc(f.at.slice(0, 16).replace('T', ' '))}</td><td>${esc(f.name || '')}${f.email ? `<br><span class="muted">${esc(f.email)}</span>` : ''}</td><td style="white-space:pre-wrap">${esc(f.message)}</td></tr>`).join('');
  return `<h2>Feedback (${num(list.length)})</h2>
<div class="scroll"><table><tr><th>Sent (UTC)</th><th>From</th><th>Message</th></tr>${rows}</table></div>`;
}

function sumDays(days, keys) {
  const total = emptyDay();
  for (const key of keys) {
    const day = days[key];
    if (!day) continue;
    for (const f of NUM_FIELDS) total[f] += day[f] || 0;
    for (const [k, n] of Object.entries(day.pages || {})) total.pages[k] = (total.pages[k] || 0) + n;
    for (const [k, n] of Object.entries(day.sources || {})) total.sources[k] = (total.sources[k] || 0) + n;
    for (const [k, n] of Object.entries(day.gameSources || {})) total.gameSources[k] = (total.gameSources[k] || 0) + n;
    for (const [k, n] of Object.entries(day.joinSources || {})) total.joinSources[k] = (total.joinSources[k] || 0) + n;
    for (const [kind, h] of Object.entries(day.health || {})) addHealth((total.health[kind] ??= emptyHealth()), h);
    if (day.bot) addBot((total.bot ??= emptyBot()), day.bot);
    if (day.play) addDeep((total.play ??= {}), day.play);
    for (const [mode, c] of Object.entries(day.modes || {})) {
      const t = (total.modes[mode] ??= { picked: 0, rounds: 0, finished: 0, playMs: 0 });
      for (const f of MODE_FIELDS) t[f] += c[f] || 0;
    }
  }
  return total;
}

// True unique players (not added up day by day), from the stored player hashes.
function playerSummary(state) {
  const all = Object.values(state.players || {});
  const week = daysBack(7).at(-1);
  return {
    allTime: all.length,
    returning: all.filter((p) => p.first !== p.last).length,
    last7Days: all.filter((p) => p.last >= week).length,
  };
}

const hours = (ms) => (ms / 3_600_000).toLocaleString('en-US', { maximumFractionDigits: 1 });
const MODE_NAMES = { shared: 'Shared', split: 'Split', garbage: 'Garbage', relay: 'Relay', duo: 'Duo Controls', architect: 'Architect', localshared: 'Local co-op: Shared', localsplit: 'Local co-op: Split', localgarbage: 'Local co-op: Garbage', localrelay: 'Local co-op: Relay', localduo: 'Local co-op: Duo Controls', localarchitect: 'Local co-op: Architect', botshared: 'With a bot: Shared', botsplit: 'With a bot: Split', botgarbage: 'With a bot: Garbage', botrelay: 'With a bot: Relay', botduo: 'With a bot: Duo Controls', botarchitect: 'With a bot: Architect' };

const sorted = (counts) => Object.entries(counts).sort((a, b) => b[1] - a[1]);

function topSource(day) {
  const best = sorted(day.sources || {}).find(([s]) => s !== '(direct)');
  if (best) return `${best[0]} (${best[1]})`;
  return day.sources?.['(direct)'] ? 'direct' : '';
}

const CSS = `
:root{color-scheme:dark}
*{box-sizing:border-box}
body{margin:0;background:#0e1014;color:#e7e9ee;font:14px/1.45 system-ui,-apple-system,"Segoe UI",Roboto,sans-serif}
main{max-width:1000px;margin:0 auto;padding:24px 16px 48px}
h1{font-size:20px;margin:0 0 4px}
h2{font-size:13px;margin:28px 0 8px;color:#aab0bb;font-weight:600}
p{margin:0 0 12px}
.muted{color:#8b919c}
.scroll{overflow-x:auto}
table{width:100%;border-collapse:collapse;font-variant-numeric:tabular-nums}
th,td{padding:6px 10px;border-bottom:1px solid #1f232b;text-align:right;white-space:nowrap}
th:first-child,td:first-child{text-align:left}
th{color:#8b919c;font-weight:500;font-size:12px;white-space:normal;vertical-align:bottom}
td.src{text-align:left;color:#aab0bb}
tr.zero td{color:#4f5560}
.cols{display:grid;grid-template-columns:1fr 1fr;gap:24px}
@media (max-width:640px){
  body{font-size:13px}
  th,td{padding:6px 5px}
  th{font-size:11px}
  .cols{grid-template-columns:1fr;gap:0}
}
`;

function renderHtml(state) {
  const days = state.days;
  const sinceKey = state.since.slice(0, 10);
  const last30 = daysBack(30).filter((k) => k >= sinceKey);
  const month = sumDays(days, last30);

  const periods = [
    ['Today', daysBack(1)],
    ['Last 7 days', daysBack(7)],
    ['Last 30 days', daysBack(30)],
    ['All time', Object.keys(days)],
  ].map(([label, keys]) => [label, sumDays(days, keys)]);

  const summaryRows = periods.map(([label, t]) => `<tr><td>${label}</td><td>${num(t.visitors)}</td><td>${num(t.pageViews)}</td><td>${num(t.gameLoads)}</td><td>${num(t.friendsJoined)}</td><td>${num(t.rounds)}</td></tr>`).join('');

  const dailyRows = last30.map((key) => {
    const d = days[key] || emptyDay();
    const zero = !d.pageViews && !d.gameLoads;
    const mobile = d.pageViews ? `${Math.round((100 * d.mobile) / d.pageViews)}%` : '';
    return `<tr${zero ? ' class="zero"' : ''}><td>${dayLabel(key)}</td><td>${num(d.visitors)}</td><td>${num(d.pageViews)}</td><td>${num(d.gameLoads)}</td><td>${num(d.friendsJoined)}</td><td>${num(d.rounds)}</td><td>${mobile}</td><td class="src">${esc(topSource(d))}</td></tr>`;
  }).join('');

  const listRows = (counts) => sorted(counts).slice(0, 15).map(([k, n]) => `<tr><td>${esc(k)}</td><td>${num(n)}</td></tr>`).join('')
    || '<tr><td class="muted">Nothing yet</td><td></td></tr>';

  const players = playerSummary(state);
  const trackedKeys = Object.keys(days).filter((k) => days[k].roundsFinished);
  const tracked = sumDays(days, trackedKeys);
  const avgMin = tracked.roundsFinished ? tracked.playMs / tracked.roundsFinished / 60_000 : 0;
  const bestRows = Object.entries(state.best || {}).sort((a, b) => b[1].score - a[1].score)
    .map(([mode, b]) => `<tr><td>${esc(MODE_NAMES[mode] || mode)}</td><td>${num(b.score)}</td><td>${num(b.lines)}</td><td>${num(b.level)}</td><td>${esc(dayLabel(b.date))}</td></tr>`).join('')
    || '<tr><td class="muted">No finished rounds yet</td><td></td><td></td><td></td><td></td></tr>';

  // Modes: all days that have per-mode counts, plus the last 7 days
  const modeKeys = Object.keys(days).filter((k) => days[k].modes && Object.keys(days[k].modes).length);
  const modeAll = sumDays(days, modeKeys).modes;
  const modeWeek = sumDays(days, daysBack(7)).modes;
  const totalHours = Object.values(modeAll).reduce((a, m) => a + m.playMs, 0);
  const modeRows = Object.keys(MODE_NAMES)
    .map((mode) => [mode, modeAll[mode] || { picked: 0, rounds: 0, finished: 0, playMs: 0 }])
    .sort((a, b) => b[1].playMs - a[1].playMs || b[1].rounds - a[1].rounds)
    .map(([mode, m]) => {
      const avg = m.finished ? `${(m.playMs / m.finished / 60_000).toFixed(1)} min` : '';
      const share = totalHours ? `${Math.round((100 * m.playMs) / totalHours)}%` : '';
      return `<tr${m.rounds ? '' : ' class="zero"'}><td>${esc(MODE_NAMES[mode])}</td><td>${num(m.picked)}</td><td>${num(modeWeek[mode]?.rounds)}</td><td>${num(m.rounds)}</td><td>${hours(m.playMs)}</td><td>${share}</td><td>${avg}</td></tr>`;
    }).join('');
  const modeSince = modeKeys.length ? dayLabel(modeKeys.sort()[0]) : 'now';

  // Device health: last 7 days, phones and computers apart
  const healthKeys = Object.keys(days).filter((k) => days[k].health && Object.keys(days[k].health).length).sort();
  const healthSince = healthKeys.length ? dayLabel(healthKeys[0]) : 'now';
  const hw = sumDays(days, daysBack(7)).health;
  const pingMid = (h) => {
    if (!h.pings) return '';
    let seen = 0;
    for (const [, label] of PING_BUCKETS) { seen += h.pingBuckets[label] || 0; if (seen * 2 >= h.pings) return `${label} ms`; }
    return '';
  };
  const per1k = (n, moves) => (moves ? ` <span class="muted">(${((1000 * n) / moves).toFixed(1)} per 1,000 moves)</span>` : '');
  const healthRows = ['phone', 'computer'].map((kind) => {
    const h = hw[kind] || emptyHealth();
    const slow = (h.pingBuckets['200-400'] || 0) + (h.pingBuckets['400+'] || 0);
    return `<tr${h.reports ? '' : ' class="zero"'}><td>${kind === 'phone' ? 'Phones, 7 days' : 'Computers, 7 days'}</td><td>${num(h.reports)}</td><td>${num(h.moves)}</td><td>${num(h.errors)}</td><td>${num(h.corrections)}${per1k(h.corrections, h.moves)}</td><td>${num(h.reconnects)}</td><td>${num(h.longTasks)}</td><td>${esc(pingMid(h))}</td><td>${h.pings ? `${Math.round((100 * slow) / h.pings)}%` : ''}</td></tr>`;
  }).join('');
  const errs = {};
  for (const h of Object.values(hw)) for (const [m, n] of Object.entries(h.errorMsgs || {})) errs[m] = (errs[m] || 0) + n;
  const errorList = Object.keys(errs).length
    ? `<p class="muted">Page errors seen (7 days):</p><div class="scroll"><table>${sorted(errs).slice(0, 10).map(([m, n]) => `<tr><td>${esc(m)}</td><td>${num(n)}</td></tr>`).join('')}</table></div>`
    : '';

  // How people play: last 7 days
  const playKeys = Object.keys(days).filter((k) => days[k].play).sort();
  const playSince = playKeys.length ? dayLabel(playKeys[0]) : 'now';
  const pw = sumDays(days, daysBack(7)).play || {};
  const dist = (obj, order) => { const t = Object.values(obj || {}).reduce((a, b) => a + b, 0); return t ? order.filter((k) => obj[k]).map((k) => `${esc(k)}: ${num(obj[k])} (${Math.round((100 * obj[k]) / t)}%)`).join(' · ') : '<span class="muted">nothing yet</span>'; };
  const waits = ALONE_BUCKETS.map((b) => b[1]);
  const sumOf = (o) => Object.values(o || {}).reduce((a, b) => a + b, 0);
  const oldLone = sumOf(pw.lone_paired) + sumOf(pw.lone_left) + sumOf(pw.lone_leftAfterBot);
  // Computers = everyone minus phones (phones are kept apart since 19 Dec 2026).
  const minus = (a, b) => { const o = { ...(a || {}) }; for (const [k, n] of Object.entries(b || {})) o[k] = (o[k] || 0) - n; for (const k of Object.keys(o)) if (o[k] <= 0) delete o[k]; return o; };
  const byDevice = (all, phone, order) => `Computers (${num(sumOf(minus(all, phone)))}): ${dist(minus(all, phone), order)}<br>Phones (${num(sumOf(phone))}): ${dist(phone, order)}`;
  const aloneRow = (label, key) => `<tr><td>${label}</td><td>${byDevice(pw[`alone_${key}`], pw[`alone_phone_${key}`], waits)}</td></tr>`;
  const firstAfter = FIRST_AFTER_BUCKETS.map((b) => b[1]);
  const perMode = (obj, order) => Object.keys(MODE_NAMES).filter((m) => obj?.[m]).map((m) => `<tr><td>${esc(MODE_NAMES[m])}</td><td>${dist(obj[m], order)}</td></tr>`).join('') || '<tr><td class="muted">Nothing yet</td><td></td></tr>';
  const hourCounts = Array.from({ length: 24 }, (_, h) => pw.hours?.[h] || 0), maxH = Math.max(1, ...hourCounts);
  const inviteJoins = sumDays(days, daysBack(7)).joinSources?.['invite link'] || 0;
  const playHtml = `<div class="scroll"><table>
<tr><th>Opened the game alone</th><th></th></tr>
${aloneRow('A friend arrived after', 'paired')}
${aloneRow('Left without a partner, having played with the bot', 'leftAfterBot')}
${aloneRow('Left without a partner, did something else (key, tap, click, scroll)', 'left')}
${aloneRow('Left without a partner, did nothing at all', 'leftUntouched')}
<tr><td>Robots that ran the game page</td><td>${num(pw.alone_robots)}</td></tr>
<tr><th>First thing pressed by someone alone</th><th></th></tr>
<tr><td>What</td><td>Computers (${num(sumOf(pw.first_computer))}): ${dist(pw.first_computer, FIRST_WHATS)}<br>Phones (${num(sumOf(pw.first_phone))}): ${dist(pw.first_phone, FIRST_WHATS)}</td></tr>
<tr><td>How soon after the page opened</td><td>Computers: ${dist(pw.firstAfter_computer, firstAfter)}<br>Phones: ${dist(pw.firstAfter_phone, firstAfter)}</td></tr>
${oldLone ? `<tr><td class="muted">Old count, until 19 Dec (timed to the room closing, joining friends counted too)</td><td class="muted">partner arrived ${num(sumOf(pw.lone_paired))} · left alone ${num(sumOf(pw.lone_left))} · left after the bot ${num(sumOf(pw.lone_leftAfterBot))}</td></tr>` : ''}
<tr><th>Pairs</th><th></th></tr>
<tr><td>Rounds a pair played together</td><td>${dist(pw.pairRounds, PAIR_BUCKETS.map((b) => b[1]))}</td></tr>
<tr><td>Time a pair stayed together</td><td>${pw.pairs ? `${(pw.pairMs / pw.pairs / 60_000).toFixed(1)} min on average (${num(pw.pairs)} pairs)` : ''}</td></tr>
<tr><td>Time from the round starting to the first move</td><td>${dist(pw.firstMove, FIRST_MOVE_BUCKETS.map((b) => b[1]))}</td></tr>
<tr><th>Invites and shares</th><th></th></tr>
<tr><td>INVITE A FRIEND pressed</td><td>${num(pw.invites)} (${num(pw.inviteShare)} through the phone's share sheet) · friends who came by an invite link: ${num(inviteJoins)}${pw.invites ? ` (${Math.round((100 * inviteJoins) / pw.invites)}%)` : ''}</td></tr>
<tr><td>Result shared</td><td>${num(pw.shareSheet)} through the share sheet, ${num(pw.shareDownload)} saved as a picture · visits through a card's link: ${num(pw.cardVisits)}</td></tr>
<tr><th>Devices</th><th></th></tr>
<tr><td>Screens (width in px)</td><td>${dist(pw.screens, Object.keys(pw.screens || {}).sort())}</td></tr>
<tr><td>Moves made with</td><td>${pw.keysMoves || pw.touchMoves ? `keyboard ${Math.round((100 * (pw.keysMoves || 0)) / ((pw.keysMoves || 0) + (pw.touchMoves || 0)))}% · on-screen buttons ${Math.round((100 * (pw.touchMoves || 0)) / ((pw.keysMoves || 0) + (pw.touchMoves || 0)))}%` : ''}</td></tr>
</table></div>
<p class="muted">How online rounds ended, per mode:</p>
<div class="scroll"><table>${perMode(pw.ends, ['gameover', 'mode', 'left', 'restart'])}</table></div>
<p class="muted">Level reached at game over, per mode:</p>
<div class="scroll"><table>${perMode(pw.levels, LEVEL_BUCKETS.map((b) => b[1]))}</table></div>
<p class="muted">Rounds started by hour (UTC):</p>
<div class="scroll"><table><tr>${hourCounts.map((n, h) => `<td style="text-align:center;padding:4px 3px"><div style="height:${Math.round((40 * n) / maxH)}px;width:14px;margin:0 auto;background:#4ccfff"></div><div class="muted">${h}</div></td>`).join('')}</tr></table></div>
<p class="muted">Opened the game alone: someone who came without a friend's link, from opening the game until a friend arrives or the page is closed (a reload is not leaving). The friend who joins is not counted here. First thing pressed: invite = the invite link or code, join = the join box, bot / keyboard = PLAY WITH A BOT / PLAY ON THIS KEYBOARD, mode = a mode button, game buttons = the on-screen buttons, board = the board itself, key = a game key with no game on, typing = in a text box, link = How to play, Feedback or another page, scroll = scrolled before pressing anything. People who pressed nothing are the "did nothing at all" row. Rounds a pair played: counted when the pair splits up. First move: the first key or tap after a round with a friend starts.</p>`;

  // Games with the bot: today, last 7 days, all
  const botKeys = Object.keys(days).filter((k) => days[k].bot).sort();
  const botSince = botKeys.length ? dayLabel(botKeys[0]) : 'now';
  const botRow = (label, t) => {
    const b = t.bot || emptyBot();
    const avg = (n) => (b.games ? Math.round(n / b.games) : 0);
    const share = b.mine + b.bots ? `${Math.round((100 * b.mine) / (b.mine + b.bots))}%` : '';
    return `<tr${b.clicks || b.games ? '' : ' class="zero"'}><td>${label}</td><td>${num(b.clicks)}</td><td>${num(b.games)}</td><td>${num(b.moved)}</td><td>${b.games ? `${(b.playMs / b.games / 60_000).toFixed(1)} min` : ''}</td><td>${b.games ? num(avg(b.score)) : ''}</td><td>${b.games ? num(avg(b.lines)) : ''}</td><td>${share}</td><td>${num(b.invites)}</td></tr>`;
  };
  const botWeek = sumDays(days, daysBack(7)).bot || emptyBot();
  const botRows = [['Today', sumDays(days, daysBack(1))], ['Last 7 days', sumDays(days, daysBack(7))], ['All', sumDays(days, botKeys)]].map(([l, t]) => botRow(l, t)).join('');
  const END_NAMES = { gameover: 'Game over', stop: 'Pressed Stop', friend: 'A friend joined', keyboard: 'Switched to keyboard co-op', restart: 'Restarted', mode: 'Changed mode', left: 'Closed the page' };
  const botEnds = botWeek.games
    ? `<p class="muted">How bot games ended, last 7 days: ${sorted(botWeek.ends).map(([k, n]) => `${esc(END_NAMES[k] || k)} ${num(n)}`).join(' · ')}</p>`
    : '';

  const sinceLabel = new Date(state.since).toLocaleString('en-GB', { day: 'numeric', month: 'short', year: 'numeric', hour: '2-digit', minute: '2-digit', timeZone: 'UTC' });
  const asOf = new Date().toISOString().slice(11, 16);

  return `<!doctype html>
<html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow"><title>Visitor stats · Two Player Tetris</title><style>${CSS}</style></head>
<body><main>
<h1>Two Player Tetris visitors</h1>
<p class="muted">Internal page. Counting since ${sinceLabel} UTC. As of ${asOf} UTC. People only: bots and this browser are left out.</p>
<div class="scroll"><table>
<tr><th></th><th>Visitors</th><th>Page views</th><th>Game opened</th><th>Friend joined</th><th>Rounds</th></tr>
${summaryRows}
</table></div>
${feedbackSection(state.feedback)}
<h2>Last 30 days</h2>
<div class="scroll"><table>
<tr><th>Day (UTC)</th><th>Visitors</th><th>Page views</th><th>Game opened</th><th>Friend joined</th><th>Rounds</th><th>Mobile</th><th>Top source</th></tr>
${dailyRows}
</table></div>
<h2>Players and play time (counting since 15 Dec 2026)</h2>
<div class="scroll"><table>
<tr><th></th><th>Different players</th><th>Came back another day</th><th>Hours played</th><th>Rounds finished</th><th>Average round</th></tr>
<tr><td>All time</td><td>${num(players.allTime)}</td><td>${num(players.returning)}</td><td>${hours(tracked.playMs)}</td><td>${num(tracked.roundsFinished)}</td><td>${avgMin.toFixed(1)} min</td></tr>
<tr><td>Last 7 days</td><td>${num(players.last7Days)}</td><td></td><td>${hours(sumDays(days, daysBack(7)).playMs)}</td><td>${num(sumDays(days, daysBack(7)).roundsFinished)}</td><td></td></tr>
</table></div>
<h2>How people play (last 7 days, counting since ${esc(playSince)})</h2>
${playHtml}
<h2>Games with the bot (counting since ${esc(botSince)})</h2>
<div class="scroll"><table>
<tr><th></th><th>Pressed PLAY WITH A BOT</th><th>Games</th><th>Games where the person moved</th><th>Average game</th><th>Average score</th><th>Average lines</th><th>Pieces placed by the person</th><th>Invited a friend after</th></tr>
${botRows}
</table></div>
${botEnds}
<p class="muted">Pieces placed by the person: their share of all pieces in bot games (the bot should not play the game alone). Invited a friend after: INVITE A FRIEND pressed in a page that had played with the bot. A game counts once it ends, including when the page is closed mid-game.</p>
<h2>Modes (counting since ${esc(modeSince)})</h2>
<div class="scroll"><table>
<tr><th>Mode</th><th>Picked</th><th>Rounds, 7 days</th><th>Rounds, all</th><th>Hours played</th><th>Share of play time</th><th>Average round</th></tr>
${modeRows}
</table></div>
<p class="muted">Every room starts in Shared, so "Picked" (a player pressed that mode's button) shows what people choose on purpose; Shared's rounds include everyone who never switched.</p>
<h2>How the game runs on players' devices (counting since ${esc(healthSince)})</h2>
<div class="scroll"><table>
<tr><th></th><th>Minutes reported</th><th>Moves</th><th>Page errors</th><th>Piece corrected</th><th>Reconnects</th><th>Freezes 200 ms+</th><th>Median-ish ping</th><th>Pings over 200 ms</th></tr>
${healthRows}
</table></div>
${errorList}
<p class="muted">Each open game reports once a minute. Piece corrected: the page drew a piece somewhere the server didn't accept and moved it back (more often with a slow connection). Freezes are only reported by Chrome-based browsers, not Safari. Ping: time for a message to reach the server and come back, measured every 10 s during play.</p>
<h2>Best scores by mode</h2>
<div class="scroll"><table>
<tr><th>Mode</th><th>Score</th><th>Lines</th><th>Level</th><th>Day</th></tr>
${bestRows}
</table></div>
<div class="cols">
<section><h2>Game opened, by source (30 days)</h2><table>${listRows(month.gameSources)}</table></section>
<section><h2>Friend joined, by source (30 days)</h2><table>${listRows(month.joinSources)}</table></section>
</div>
<div class="cols">
<section><h2>Where visits came from (30 days)</h2><table>${listRows(month.sources)}</table></section>
<section><h2>Pages (30 days)</h2><table>${listRows(month.pages)}</table></section>
</div>
<h2>What the columns mean</h2>
<p class="muted">Visitors: different people per day; the multi-day rows add the days up. Page views: pages that actually ran in a browser. Game opened: the game connected to the server. Friend joined: a second player came into a room, so two people played together. Rounds: games started with two players, restarts included.</p>
<p class="muted">Different players: browsers that played at least one round, each counted once however often it comes back (a new phone or cleared browser counts again). Hours played: from round start to its end or to the last move, whichever is sooner; rounds over 2 hours are cut to 2. Best scores are the server's own count, but in four modes the players' browsers place the pieces, so a cheater could inflate one. "invite link" = arrived through a friend's room link.</p>
<p class="muted">Bot check, last 30 days: the server sent ${num(month.requests)} pages, but only ${num(month.pageViews)} ran in a real browser. The rest were crawlers, scanners and link checkers (${num(month.bots)} named themselves as bots).</p>
<p class="muted">Opening this page marks this browser as yours, so your own visits stop counting. Raw numbers: add &amp;format=json to this page's address.</p>
</main></body></html>`;
}
