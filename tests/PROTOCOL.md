# Testing protocol

Rule (Leó, 15 Dec 2026): test the way people play. Real browsers, real key presses and finger taps, and
measure what is on the screen. Messages in and out of the server are only a supplement.

## Before every deploy

    node tests/run-all.mjs            # everything, about 25 minutes
    node tests/run-all.mjs --quick    # small change: skips the long ping matrix, about 8 minutes

Deploy only if every part passes, and only when the live server log shows no open rooms.
The result of the last run is kept in the temp folder as `tpt-last-test-run.txt`.

| Part | File | What it proves |
|---|---|---|
| Local co-op rules | `local.test.mjs` | Line clears, scoring, levels, hold, game over, Split halves, 120,000 random moves with nothing illegal |
| Server: stats | `server-stats.test.mjs` | Rounds, play time, players, sources, modes, local rounds, device health and its limits, report page |
| Server: reconnect | `server-reconnect.test.mjs` | A dropped connection keeps its seat, the game pauses and resumes, abandoned rooms close |
| Server: time alone | `server-alone.test.mjs` | Someone alone is timed to the page closing (not the room closing), a reload is one visit |
| Server: modes | `server-rest.test.mjs` | Instant hard drop, Architect rules, spawn positions, bad messages |
| Local co-op, real browser | `local-browser.mjs` | Both key sets, key-to-screen time, hold, game over and restart, Split, focused buttons, hidden-tab pause, friend joining, share picture, stats |
| Screen sizes | `screens.mjs` | 1920x1080, 1536x864, 1366x768, 1280x720, 1024x768: whole board on screen, no sideways scroll, keys work. Phones 390x844, 360x640, 414x896 and tablet 768x1024: board and all buttons on one screen, taps work |
| Online game, real browsers | `real.mjs` | Two browsers per room through a lag proxy at 0 / 150 / 300 / 600 / mixed ms ping, all six modes: key-to-screen time, pieces landing where drawn, frame rate, a cut connection reconnecting, join and reconnect messages, health report |

Limits used by `run-all.mjs`: median key-to-screen 60 ms or less, 50 fps or more, no piece landing elsewhere
than drawn at 150 ms ping or below outside Duo, no page or server errors. At 300 ms and above a few wrong
landings are reported but only fail the run above 5%. Duo landings can differ when the partner rotates
as you drop; they are reported, not failed.

## After every deploy

    LIVE=https://twoplayertetris.com MODES=shared,duo ROOMS='[[0,0]]' node tests/real.mjs 30

Plays on the live site with two real browsers (marked internal, so the stats don't count them). Then
check the server log for errors.

## New feature or bigger change: exploratory testers

`drive.mjs` is a pair of scripted hands: a steps file of key presses, taps, looks and screenshots, at any
screen size. Give several cheap testers (Haiku) one area each: each player's keys, both at once, game
flows, desktop sizes, phone sizes, plus one that only reads the code against the server's rules. Check
every finding yourself before fixing: about half are artefacts of the tool.

## Known gaps

- A phone held sideways (844x390): board and buttons don't fit on one screen.
- No automated test on a real phone, and none of two people sharing one real keyboard.
- Safari / iPhone is not covered: the tests run Chromium (Edge).
