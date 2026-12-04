# IPL Strategy Arena

Two-player IPL fantasy game, against another player found online ("Find an opponent"), a friend, or the computer. Players auction real IPL teams with virtual credits (no real money), then earn points from real match results: win +2, draw/no-result +1 each, loss 0.

- Live frontend: https://abhilashstack-00.github.io/Ipl_game/ (GitHub Pages, HashRouter)
- Backend: Render web service (`backend/`), free tier
- Owner works on Windows.

## Stack
- **Frontend** (`frontend/`): React 18, Vite 5, React Router 6 (HashRouter), Tailwind 3, axios, socket.io-client, lucide-react (icons, pinned)
- **Backend** (`backend/`): Node + Express 4, libsql (SQLite with a better-sqlite3-style sync API; local file or Turso), JWT (jsonwebtoken + bcryptjs), Socket.IO 4
- Plain JavaScript, no TypeScript. CommonJS in the backend, ES modules in the frontend.

## Run locally
```bash
npm run install:all                          # root, backend, frontend
cp backend/.env.example backend/.env         # then set JWT_SECRET (required, see below)
node setup.js                                # demo users Player1 / Player2
npm run dev:open                             # backend :3002 + Vite :5173, opens browser
node setup.js --admin <username>             # make a user an admin (or set ADMIN_USERNAMES, see Deploy)
```
Generate a secret: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`.
The backend refuses to start without a real `JWT_SECRET`. That is intentional; do not add a fallback.
Vite proxies `/api` and `/socket.io` to `localhost:3002`.

## Key files
- `backend/src/routes/game.js`: all game logic and routes. Top of file holds helpers: `allowFields`, `requireSessionMember`, `broadcast`, `getTrustedSchedule`, validators.
- `backend/src/middleware/auth.js`: `authMiddleware`, `requireAdmin`, `verifyTokenAndLoadUser`
- `backend/src/server.js`: CORS allowlist, Socket.IO auth middleware, `join-session` only
- `backend/src/services/liveScores.js`: CricAPI client, the trusted result source. Refreshes on a call budget (free plan: 100 calls/day): every 20 min while a match is due today (09:00-20:00 UTC), every 6 h otherwise, hard cap `CRICAPI_DAILY_LIMIT` (90) per UTC day, series ID cached a day, concurrent requests share one refresh, 15 min back-off after an error.
- `backend/src/middleware/rateLimit.js`: in-memory rate limiter used by `routes/auth.js`. Failed logins: 10 per 15 min per IP+username, 50 per 15 min per IP. Registrations: 20 accounts per hour per IP. Keyed on `req.ip`, so `trust proxy` in `server.js` must match the proxy hops (1 on Render via `RENDER=true`, override with `TRUST_PROXY_HOPS`). The Admin page's "Server checks" shows the IP the server sees.
- `backend/src/services/adminBootstrap.js`: `ADMIN_USERNAMES` env var, applied at startup and at registration
- `backend/src/services/computerPlayer.js`: the computer opponent's decisions as pure functions (`decideBid`, `pickHomeTeam`, `pickSide`), unit tested. The computer is a per-game `users` row with `role = 'bot'`, password hash `'!'`; login, `verifyTokenAndLoadUser` (HTTP and sockets), `ADMIN_USERNAMES` and `setup.js` all refuse or skip bots. Its opening bid is written inside the transaction that opens each round (`openRound`), and its answers inside the player's bid transaction (`computerResponds`). Its side choice, and a departed player's, is filled in by `fillAutomaticSideChoices` on `GET /matches`.
- `backend/src/services/matchmaking.js`: the "Find an opponent" waiting list.
- `backend/src/services/guests.js`: "Try as guest". `POST /api/auth/guest` (no body fields, 10 guests per hour per IP) creates a `users` row with `role = 'guest'`, a random `guest_xxxxxx` name, password hash `'!'` and `users.expires_at` 24 h ahead; its token expires at the same time. Login refuses guests, `verifyTokenAndLoadUser` refuses an expired guest whatever the token says, and nobody can register a `guest_` or `cpu_` name. A cleanup (startup, then every 10 min) takes expired guests out of unfinished games through the same `leaveSessionTx` as "Leave game" and deletes expired guests that never played. Guests can't become admins (`promoteConfiguredAdmins` only promotes `player`). Logging out of a guest account on the site also leaves its game.
  - It lives in memory, not the database, so a restart empties it (searching screens re-join) and it causes no Turso writes.
  - First come, first served. Searchers check in every 2 s (`GET /matchmaking/status`) and are dropped after 10 s without one.
  - Pairing calls `createMatchedSessionTx` (in `game.js`), which creates one `auction` game with both players in a single transaction. It returns `busyUserId` if either player is already in a game, and that player is skipped.
  - The waiting player is told via `match-found` on the private socket room `user:<id>`. `server.js` joins every socket to its own room from the verified JWT; clients can't join rooms.
  - When idle, the status route returns `searchingNow`, a count only.
  - Starting any other game removes you from the list.
  - Rate limited per account: 30 searches per 10 min, 120 check-ins per min.
- `backend/src/db/database.js`: opens the database, then schema and in-place migrations (`ALTER TABLE` guarded by `PRAGMA table_info`). The game **always runs on a local SQLite file**; no request waits on the network.
  - No `TURSO_DATABASE_URL`: `backend/data/ipl_game.db` (local play and all tests).
  - With `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` (Render), Turso is a backup:
    - At startup, `restoreFromTurso.js` runs as a separate short process. It copies the whole Turso database into a fresh `data/turso-primary.db`. If that fails, the server refuses to start rather than starting empty.
    - After that, every committed write is queued and sent to Turso in the background by `tursoBackup.js` (`@libsql/client`), in order; a transaction's writes go as one all-or-nothing batch.
    - On SIGTERM/SIGINT, `server.js` waits up to 20 s for the queue to empty. A crash can lose the last unsent writes (normally under a second of play).
    - The Admin page shows "Backup to Turso".
  - **Do not go back to "embedded replica" mode** (reading and writing through Turso). It was tried on 30 Nov 2026: every write and every read inside a transaction waited on the network, the sync driver blocked the whole server, and the live site froze. Even `/health` timed out.
  - Write capture: statement `run()` calls, plus `exec()` scripts that start with CREATE/ALTER/DROP/INSERT/UPDATE/DELETE/REPLACE. libsql's `transaction()` calls `exec('BEGIN'/'COMMIT')` internally, and those must never be forwarded. Statements must be deterministic so Turso ends up identical. Values computed in JS (ids, times) are fine. SQL `strftime('now')` defaults only differ by a moment.
  - It patches two libsql differences: `get()` rows lose libsql's `_metadata` field, and a nested `db.transaction()` joins the outer one (libsql refuses nesting).
  - Only `run`/`get`/`all` are available on statements. Use `db.exec('PRAGMA ...')`, not `db.pragma()`.
  - `setup.js` refuses to run when Turso is configured; use `ADMIN_USERNAMES`.
- `backend/src/server.js` also logs `[slow] METHOD /path status ms (db: calls, ms, writes waiting for Turso)` for requests over `SLOW_REQUEST_MS` (500), with ids stripped.
- `backend/src/db/iplData.js`: teams and the static IPL 2026 schedule
- `backend/src/services/scoring.js` (Phase 5): points rules shared by games and season picks, pure and unit tested. Stage points (league 2/1, playoffs 4/2, final 6/3 for win/no result), home team +1 per win and +3 once for reaching the playoffs (in Qualifier 1 or the Eliminator), toss +1. The stage comes from the feed's match name (`stageFromName`), else an admin (`official_match_info`), else `league`; the toss from the feed's status (`tossWinnerNameFromStatus`) or an admin, saved once in `match_tosses` by `getTrustedSchedule`.
  - `game_sessions.rules_version`: games created before Phase 5 are 1 (always 2/1, no bonuses) so old scores never change; new games get `RULES_VERSION` (2).
  - Bonuses live in `session_bonuses` (PK session, kind, ref: `home-win`/`toss` per match, `home-playoffs` per team), paid by `payBonus` inside the result transaction or `applyGameBonuses`, so each is paid once. `GET /matches/:id` returns each match's `points` per player plus `bonuses`.
  - Toss points only count with `TOSS_POINTS=true` (off by default until real data confirms the feed). The Admin page's "Server checks" shows how many current matches report a toss (`getLiveDiagnostics().tossCheck`).
  - `POST /api/game/admin/match-info` (admin): a missing stage (only if neither the schedule nor the feed names one, and before a result) or a toss (on or after match day). Never overwrites (409).
- `backend/src/services/seasonRules.js`, `seasonScoring.js`, `routes/season.js` (Phase 5): season picks. Rules are pure and unit tested (4 teams, 60 credits, captain x2, underdog +1 under 20% of at least 10 ranked entries, one swap a Monday-Sunday UTC week counted against the squad at the week's start, free before the first match day). Squads are versions in `season_pick_versions` (PK user, season, `effective_from` = the day after saving); a match is scored with the squad in force on its date, once per match and kind (`season_scored_matches`, kinds `result` and `toss`), into `season_match_points`. Scoring runs lazily on `GET /season/me` and `/leaderboard`. The season is the year of the schedule's last match; after its last match day picks are closed. Leaderboard: `users.display_name` (unique, NOCASE, can't equal any username) and `show_on_leaderboard`; only `role = 'player'` is listed, by name only. Expired guests' picks are deleted by the guest cleanup. `POST /season/debug/today` (test helper only) moves "today" and clears season scoring.
- `backend/src/services/predictionRules.js` (Phase 7): matchday predictions, pure and unit tested. A pick (`predictions` table, PK user + match) is open until 00:00 UTC on match day (`isOpen`). `scorePredictions` gives +1 per right pick and +2 more on every 5th in a row, in match order (date, then id), so totals are worked out from all of a player's picks rather than stored match by match (results can arrive out of order). `routes/season.js` caches every player's total and recomputes only when the set of trusted results changes (`predictionTotals`); a new pick can only be for an unplayed match, so it never changes a total. Routes: `GET/POST /api/season/predictions`; `GET /api/season/leaderboard?by=total|picks|predictions`.
- Seasons (Phase 6): `game_sessions.season` (existing games backfilled to '2026'). New games get `CURRENT_SEASON` (the latest year in `iplData.js`'s static schedule). `getSessionSchedule(sessionId)` limits `/matches`, `/match-choice` and `/process-match` to that season, so an old game never scores next season's matches; admin routes still see everything. Static match ids must be unique across seasons (`test/iplData.test.js`): give 2027's fixtures ids like `2027-m01`. The live feed follows the newest IPL series that has started or starts within 7 days (`pickSeries` in `liveScores.js`), so last season's results stay until the next one begins.
- `backend/src/db/testFixtures.js`: four playoff matches (`test_q1`, `test_el`, `test_q2`, `test_final`, May 2026) added to the schedule only with `ALLOW_TEST_HELPER=true` and `TEST_PLAYOFFS=true`, so the harness can check stage, home-team, toss and season points out of season.
- `frontend/src/context/GameContext.jsx`: API calls and socket listeners (incl. `chooseSide` for matches where one player owns both teams)
- `frontend/src/index.css` + `tailwind.config.js`: the two themes and the glass look (Phase 4).
  - Light = "scorebook": cream, deep red `138 44 31`, serif headings. Dark = "floodlight": near-black, yellow `242 179 61` with a gold shine (`--primary-sheen`, `.shine-text`), condensed headings.
  - Colours are CSS variables (`--c-*`) exposed as Tailwind colours (`bg-surface`, `text-ink`, `text-muted`, `bg-primary`, `text-accent`, `text-win/loss/draw`). Fonts via the `display`/`score` classes.
  - Glass variables: `--glass`, `--glass-strong`, `--glass-solid`, `--glass-edge`, `--glass-hi`, `--glass-shadow`, `--field`. The page's faint ambient light is `--ambient`.
  - Classes: `.card` and `.glass` are frosted panels; `.card-solid` is near-opaque, for dialogs and toasts.
  - Corners: `--radius` 12px (controls), `--radius-card` 18px (cards); tags use `rounded-lg`, team chips 8–10px.
  - Fallback: solid surfaces without `backdrop-filter`, or with `prefers-reduced-transparency`.
  - `ThemeContext.jsx` toggles `data-theme`; `index.html` sets it before React loads.
- `frontend/src/components/Header.jsx`: the app shell. `useNavItems()` gives the destinations for the current state (Play, or Auction, or Dashboard/Fixtures/Head-to-head, plus Admin). They're shown by `SideRail` (desktop, md+, fixed icon sidebar), `TabBar` (phones, hidden with fewer than 2 items) and the glass top bar `Header`. Season is always listed; add later sections (Predictions, Leagues) to `useNavItems`.
- `frontend/src/components/UI.jsx`: shared UI (`TeamChip`, `ScoreStrip` = the "Your game" hero card, `Modal` via portal, `Alert`, toasts). `MatchBits.jsx`: `MatchRow`, `SidePicker`, `PointsTag`.
- `ROADMAP.md`: every phase's tasks with checkboxes. Keep it ticked as work lands.
- `frontend/src/utils/matches.js`: reads match data (`sideOwners`, `pointsForMatch`, `sessionScore`). The in-game score is summed from this game's processed matches, not from `users.points`.
- `frontend/src/components/ServerGate.jsx`: waits for `/api/health` and shows "Waking up the game server" during Render cold starts.
- Pages: Lobby, Auction, Dashboard, Fixtures (`MatchesPage.jsx`, `#/game/matches`), Head-to-head (`#/game/h2h`), Season (`#/season`), Admin (`#/admin`, backed by `GET /api/game/admin/matches`).
- `SECURITY_AUDIT.md`: findings, fixes and the remaining assumptions

## Security rules (do not regress)
These were added after an audit. Several were exploitable before. Keep them true in every change:
1. **The client never decides match results.** Outcomes come only from `getTrustedSchedule()`: the static schedule, the CricAPI feed, or `official_results` set by an admin. `/process-match` accepts only `{ sessionId, matchId }`.
2. **Every route that takes a `sessionId` uses `requireSessionMember`** (403 for non-members) and checks the session `status` allowed for that action.
3. **Identity comes only from the JWT,** re-loaded from the DB. Never read `userId`, `username` or `role` from a body, query, URL or socket payload. Bodies use `allowFields([...])`.
4. **Sockets are authenticated in the handshake** (`auth: { token }`). Clients may only `join-session` (membership checked) and `leave-session`. Every game event is emitted by the server via `broadcast(req, ...)` after the DB write commits. Never add client-to-server game events.
5. **Multi-step writes go inside `db.transaction()`.** Broadcast after the transaction returns, never inside it.
6. **Admin = `users.role = 'admin'` in the DB,** checked by `requireAdmin`. The role is set only by `setup.js` or the server's `ADMIN_USERNAMES` env var, never from a request. Official results cannot be overwritten through the API.
7. `ALLOW_TEST_HELPER` must stay false in production.

## Testing
`security-tests/attack.js` runs about 135 attack and functional checks against a local server. See `security-tests/README.md`. Run it after any backend change; every line should say `SECURE`. The rate-limit checks run last because they lock the test IP out of logins.
Unit tests use Node's built-in `node:test` (no extra dependency): `cd backend && npm test` runs `backend/test/*.test.js`. They fake `fetch` and the clock, so they need no server or network.
GitHub Actions (`.github/workflows/ci.yml`) runs on every push: the unit tests, a frontend build, and the harness against a fresh server (random `JWT_SECRET`, `TEST_ROUND_SECONDS=2`, `TEST_GUEST_SECONDS=4`, `TEST_PLAYOFFS=true`, `TOSS_POINTS=true`, `ADMIN_USERNAMES=Env_Admin1`, `SETUP_JS`). The harness exits 1 if any check is vulnerable, so a failure shows as a red cross.
Use a throwaway database: keep the Turso lines in `backend/.env` commented out, `rm -rf backend/data` first, and start the server with `PORT=3101 ALLOW_TEST_HELPER=true TEST_ROUND_SECONDS=2 TEST_GUEST_SECONDS=4 TEST_PLAYOFFS=true TOSS_POINTS=true`. `TEST_PLAYOFFS` adds the test playoff fixtures and, like the season "today" switch, only works with `ALLOW_TEST_HELPER=true`. Pass the same `ADMIN_USERNAMES` to the server and the harness to include the admin-bootstrap checks. `TEST_ROUND_SECONDS` (1-20) shortens auction rounds and is ignored unless `ALLOW_TEST_HELPER=true`; so is `TEST_GUEST_SECONDS` (1-600), which shortens the guest lifetime so the expiry checks can run.

## Auction rules (server-side, `routes/game.js`)
- Each player picks one free home team, first come first served (a taken team is refused; there is no home-team bidding war any more). Against the computer, it picks straight after the player.
- Then the other teams are auctioned in `IPL_TEAMS` order with **open bidding** (changed 30 Nov 2026; it was sealed before). Everyone sees `auction.highBid` and `auction.passed`. A bid (`POST /bid`, 1-100) must beat the highest bid; the highest bidder can't bid again or pass. Each bid leaves at least `BID_EXTENSION_SECONDS` (10) on the clock (`extendRound`); a team opens with `AUCTION_OPEN_SECONDS` (15). A pass (`POST /pass`, stored as a 0 bid that never wins) drops you out of that team for good. The round ends when the clock runs out or when everyone but the highest bidder has passed (`roundSettled`). `TEST_ROUND_SECONDS` replaces both timings in tests.
- The computer decides once, secretly, the most it will pay (`auction_state.bot_max`, never sent to clients), opens at about 60% of base price (`openingBid`) or passes, and answers every raise in the same transaction (`computerResponds` → `counterBid`: +1 on Hard, +1-3 otherwise) until the price passes its limit, then drops out.
- Pass 2 (`auction_state.pass`): if the first pass ends with unsold teams and both squads have room, the unsold teams come up once more. Whatever is still unsold after that stays unsold.
- `concludeAuctionIfSquadFull`: as soon as one player has 5 teams, every unsold team (including skipped ones) goes to the other player at base price, credits floored at 0, marked `team_ownerships.auto_assigned = 1`, and the auction is `completed`. 10 teams minus 5 always equals the other player's open slots.
- Scores live per game on `session_players` (points, wins, losses, draws, matches_played). `users.points` etc. are no longer updated.
- Leaving: during a season with another human still playing, only the leaver leaves (`session_players.left_at`; they lose access, their teams stay in play, their side choices are made automatically). Otherwise (waiting, auction, computer game, or the last human) the game ends for everyone.

## Deploy
- **Backend (Render):** root `backend`, build `npm install`, start `npm start`. Env: `JWT_SECRET`, `FRONTEND_URLS` (origins only, e.g. `https://abhilashstack-00.github.io`), `ADMIN_USERNAMES` (the owner's username; free tier has no shell for `setup.js`), `TURSO_DATABASE_URL` + `TURSO_AUTH_TOKEN` (the Turso backup, ideally in AWS us-west-2 next to Render Oregon; without them the DB is wiped on every restart), optional `LIVE_MATCH_PROVIDER=cricapi` + `CRICAPI_KEY`, optional `TOSS_POINTS=true` (only once the feed is seen reporting tosses). Optional tuning (defaults fit the free tier): `CRICAPI_DAILY_LIMIT`, `LIVE_ACTIVE_REFRESH_MIN`, `LIVE_IDLE_REFRESH_HOURS`, `TRUST_PROXY_HOPS`. `LIVE_CACHE_MS` is no longer used.
- **Frontend:** GitHub Actions builds the site with `VITE_API_URL`/`VITE_SOCKET_URL` set to the Render URL (in the workflow) and deploys it to Pages after the tests pass, on pushes to `main`. Settings → Pages → Source is "GitHub Actions". Nothing built is committed (the old root `index.html` + `assets/` were removed).
- Deploy backend and frontend together. The old frontend sends winners, which the new backend rejects.

## Status (as of 4 Dec 2026)
- The security upgrade is **live** (pushed 21 Nov 2026; history was rewritten that day to drop AI co-author lines, so older hashes no longer exist). Render runs it with `JWT_SECRET`, `ADMIN_USERNAMES`, `FRONTEND_URLS` and `ALLOW_TEST_HELPER=false`; GitHub Pages serves the rebuilt frontend.
- The admin page (`#/admin`) was added afterwards. Until Render has the Turso settings, the owner registers their admin account after every Render restart (the DB is wiped).
- Redesign (21 Nov 2026): light and dark themes, new layout for every page, "pick your side" UI, server wake-up screen. Removed: the global leaderboard page and `GET /api/game/leaderboard` (it listed every account), the old Squads page (merged into Head-to-head), admin buttons and "Apply result" on the fixtures page.
- The static schedule in `iplData.js` only covers 30 matches up to 20 Apr 2026; later fixtures come only from the live feed.
- Build plan: **`ROADMAP.md` is the source of truth.** Phases are numbered in build order (renumbered 1 Dec 2026): 1 quick fixes, 2 play the computer, 3 Turso, 4 glass redesign + polish for reviewers, 5 season picks + global rank + scoring upgrades (live), **6 2027 season prep (parts that don't need fixtures done 4 Dec 2026)**, **7 matchday predictions (built 4 Dec 2026, not pushed)**, 6 2027 season prep, 7 matchday predictions, 8 friend leagues, 9 player auction. Commit `5420032` calls Phase 4 "Phase 5" (old numbering). Notes on the finished phases:
  1. **Quick fixes (done 29 Nov 2026):** login/register rate limits, live feed call budget, `npm audit fix` + express 4.22.3. Remaining advisories are moderate and unused at runtime: minimatch (nodemon, dev only) and uuid (the bug is in v3/v5/v6 with a buffer; we only call v4).
  2. **Play the computer + head-to-head fixes (done 29 Nov 2026; open bidding added 30 Nov 2026):** computer opponent (Easy/Normal/Hard), pass button, rounds end once both have decided, last-chance pass for unsold teams, per-game scores, leaving ends the game only for the leaver, the unreachable home-team bidding war removed. See "Auction rules".
  3. **Turso (30 Nov 2026):** libsql driver, local file always, Turso as a background backup with a full copy back at startup (see `database.js` above).
     - The first version (`2295c36`, embedded replica) froze the live site: from India, 120 ms per remote statement and 30-50 statements per bid, pass or `GET /matches`.
     - The backup design: 72/72 checks locally; 68/68 with the Turso backup on (the 4 skipped need `setup.js`), with no request over 200 ms. A comparison afterwards found Turso identical to the server, row for row, apart from `*_at` timestamps.
     - Turso's region now only affects how fast the backup catches up, not gameplay; us-west-2 next to Render is still best.
     - The `season` column was deferred until the 2027 schedule is loaded.
  4. **Glass redesign + polish (in progress):** glass look and sidebar/tab-bar navigation live as `5420032`; the same look with the earlier top-header navigation is kept on branch `glass-classic-nav`. Done since: GitHub Actions tests and Pages deploy, slower auction polling, "Try as guest" instead of a shared demo account. Removed the committed root build files; README has screenshots (`docs/screenshots/`), an architecture diagram and "How security works". Phase 4 is complete.
  5. **Season picks + scoring upgrades (live 3 Dec 2026, `802ca18`):** stage points, home-team bonuses and toss points for new games (`rules_version` 2), and season picks with a leaderboard. See `scoring.js` and `seasonRules.js` above. After deploying, watch the Admin page's toss check during real matches before setting `TOSS_POINTS=true` on Render.
- Also open: an accessibility pass with a screen reader (labels and focus are in place; not tested with real assistive tech).

## Conventions
- Commits and PRs carry no AI attribution (no `Co-Authored-By: Claude` or session links). The owner is the only author.
- Keep diffs focused. Don't rewrite unrelated code or add dependencies without a reason.
- Match the existing style: 2-space indent, single quotes. No semicolons in the frontend; semicolons in the backend.
- Frontend design rules (2 Dec 2026, see `ROADMAP.md` "Design rules"): colours "Floodlit day" (light) and "Night blue" (dark), Barlow Condensed + IBM Plex Sans, as chosen by the owner; scoreboard plates (`Plates`) only for the bid, clock and score; one animation (a changed plate drops in); sentence case; no eyebrow labels, "·" strings, "→" or monospace; cards only for each page's main item, lists as `.rows`.
- Frontend design: use the theme tokens, never raw hex. The exceptions are team colours in `iplData.js` and the glass and shine values defined in `index.css`.
  - Glass panels (`.card`/`.glass`) with soft corners.
  - Gradients and glows are allowed only as the faint page light (`--ambient`), the dark theme's gold shine on primary buttons and the logo, and soft shadows. The owner rejected stronger background colour, and turning yellow into gold.
  - No emoji; icons come from `lucide-react`. Sentence case, not ALL CAPS (the dark theme's `display` font uppercases itself).
  - No betting language or visuals, no IPL, team or player logos or photos.
  - Check both themes and a 375px-wide phone.
- Explain changes in plain language. The owner is learning and wants to understand the reasoning.
