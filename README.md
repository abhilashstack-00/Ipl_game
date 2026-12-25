# IPL Strategy Arena

[![Tests](https://github.com/abhilashstack-00/Ipl_game/actions/workflows/ci.yml/badge.svg)](https://github.com/abhilashstack-00/Ipl_game/actions/workflows/ci.yml)

A two-player IPL strategy game. Two managers (you and another player found online, a friend, or the computer) auction the ten IPL teams with virtual credits, then score points all season from the real match results. No real money is involved.

Play it at **https://abhilashstack-00.github.io/Ipl_game/**

The site has a light theme ("Floodlit day") and a dark theme ("Night blue"); switch with the sun/moon button in the header. No sign-up needed to look around: **Try as guest** on the login page gives you a temporary account for 24 hours.

### Screenshots

Taken from a local demo game (the 2026 season, results from the built-in schedule).

| Live auction against the computer (dark) | Lobby (light) |
|---|---|
| ![Auction screen: a team on the block, the highest bid, quick-bid buttons, both squads](docs/screenshots/auction-dark.webp) | ![Lobby: find an opponent, play the computer, play a friend, join a game](docs/screenshots/lobby-light.webp) |
| **Dashboard (dark)** | **Head-to-head (light)** |
| ![Dashboard: the score, next contest, record and squad](docs/screenshots/dashboard-dark.webp) | ![Head-to-head: points, wins and both squads side by side](docs/screenshots/h2h-light.webp) |
| **Log in, or try as guest** | **On a phone** |
| ![Login page with the Try as guest button](docs/screenshots/login-dark.webp) | <img src="docs/screenshots/phone-auction-dark.webp" alt="Auction on a phone" width="48%"> <img src="docs/screenshots/phone-dashboard-light.webp" alt="Dashboard on a phone" width="48%"> |

---

## How to play

1. **Start a game.**
   - **Find an opponent:** get paired with another player who is searching at the same time. The lobby shows when someone is already looking. After a minute with nobody around, it suggests playing the computer instead.
   - **Play the computer:** choose Easy, Normal or Hard and start. No opponent needed.
   - **Play a friend:** one player creates a game and sends the 6-character invite code; the other joins with it.
2. **Pick a home team.** Each player takes one team for free. First come, first served: once a team is taken, the other player picks a different one. The computer picks right after you.
3. **Auction.** The remaining teams come up one at a time, and bidding is open: you both see the highest bid. Everyone starts with 100 credits and can own up to 5 teams; only the winner pays.
   - You have 15 seconds to open the bidding. To take the lead, bid more than the highest bid (one tap on +1, +2 or +5, or any amount you type).
   - **Every new bid leaves at least 10 seconds on the clock**, so the other side can answer it.
   - **Pass** to drop out of that team. The highest bidder can't pass or bid against themselves.
   - The round ends when the clock runs out, or straight away once everyone but the highest bidder has passed.
   - The computer has a limit you can't see. It opens low, answers your raises instantly, and drops out once the price passes its limit.
   - A team nobody bids on is skipped, then gets **one last chance** after the other teams.
   - **As soon as one player has 5 teams, bidding ends.** Every unsold team goes to the other player at its guide price. If they can't afford it all, their credits stop at 0.
4. **Start the season.** Click **Start the season** once the auction is complete.
5. **Score.** Whenever one of your teams plays one of your opponent's teams (a *contest*), the real result decides the points. Results come in automatically; nobody enters them by hand except the site admin as a fallback.
6. **Leaving.** Leave a season early and your teams stay in play, so your friend keeps their game and keeps scoring. Leaving before the season starts, or leaving a game against the computer, ends that game.

| Result | League | Playoffs (Qualifier 1, Eliminator, Qualifier 2) | Final |
|---|---|---|---|
| Your team wins | +2 | +4 | +6 |
| Tie or no result | +1 each | +2 each | +3 each |
| Your team loses | 0 | 0 | 0 |

**Choose your home team with care.** Your home team scores +1 more every time it wins, and +3 once when it reaches the playoffs (it plays in Qualifier 1 or the Eliminator).

**Toss:** +1 to whoever plays the team that wins the toss. This is switched off until the live feed is confirmed to report tosses reliably (`TOSS_POINTS=true` on the server).

Games started before these rules keep the old points (2 for a win, 1 each for no result, no bonuses), so a finished game's score never changes.

**When you own both teams in a match:** pick which side you play (the **Play as** buttons on the Dashboard or Fixtures page) before match day. Your opponent gets the other side. If no side is picked by match day, the match doesn't score. The computer, and a player who has left, always pick the stronger team.

**Guide prices**

Each team has a guide price: a rough value, not a minimum bid. Bids can go below or above it. It's what a team costs when it's handed out at the end, and the computer uses it to judge what a team is worth.

| Team | Credits |
|---|---|
| CSK, MI | 18 |
| RCB | 16 |
| KKR | 15 |
| DC, SRH | 14 |
| RR | 13 |
| PBKS, GT | 12 |
| LSG | 11 |

### Season picks

A second way to play, with no opponent to wait for. Pick 4 different teams within 60 credits (their guide prices) and make one of them captain. They score from every real match all season:

- a win or no result scores as in a game (2, 4 in the playoffs, 6 in the final; half that each for no result), and your captain scores double;
- underdog win: +1 when a team in fewer than 20% of squads wins (once there are at least 10 players);
- toss: +1 for each of your teams that wins the toss (while toss points are on).

A change counts from the next day's matches (00:00 UTC), and matches already played keep the squad you had that day. Change as often as you like before the season starts; after that, one team swap a week (Monday to Sunday, UTC). Changing the captain is not a swap. You can join mid-season.

### Matchday predictions

Pick the winner of each match before 00:00 UTC on match day (you can change it until then). A right pick is +1, and every 5 right in a row adds +2 more. A wrong pick ends the streak; a match with no result doesn't. The Predictions tab features today's match, or the next one you can still predict.

### Leaderboard

The leaderboard ranks squad points and prediction points added up, or either one on its own. It lists only players who choose to appear, by a leaderboard name that can't be a login name. Admins, the computer and guests are never listed; guests can try picks and predictions, which are deleted with the guest account. Between seasons the page says picks open when the next fixtures are out.

Each game belongs to one IPL season and only sees that season's matches, so a game left running never picks up the next season's fixtures.

### Pages

- **Try as guest:** play straight away with a temporary account (random name, no password, ends after 24 hours).
- **Lobby:** find an opponent online, play the computer, or create or join a game with a friend; rules and points.
- **Auction:** home team, live bidding with a timer, both squads and the auction log.
- **Dashboard:** score, next contest, your record and squad, recent results.
- **Fixtures:** every match, filtered by contests, your teams or all; upcoming, waiting for a result, and played.
- **Head-to-head:** you against your opponent, both squads and every contest so far.
- **Season:** three tabs: your squad and its points match by match, matchday predictions, and the leaderboard.
- **Admin** (admins only): enter an official result, a match's stage or a toss winner when the live feed has none (none of them can be changed once saved), and check the live feed's daily call count, whether it reports tosses, and the IP address the server sees for you.

---

## Run it locally

You need **Node.js 20 or newer** and npm.

```bash
git clone https://github.com/abhilashstack-00/Ipl_game.git
cd Ipl_game
npm run install:all
```

Create the backend settings file and give it a secret. The backend will not start without `JWT_SECRET`.

```bash
cp backend/.env.example backend/.env
node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"
```

Paste the printed value after `JWT_SECRET=` in `backend/.env`. Then, optionally, create two demo accounts (`Player1` and `Player2`, password `ipl2025`):

```bash
node setup.js
```

Start the backend and frontend together; the browser opens when it's ready:

```bash
npm run dev:open
```

| Service | URL |
|---|---|
| Site | http://localhost:5173 |
| Backend | http://localhost:3002 (health check: `/api/health`) |

The site must run through Vite (`npm run dev:open` or `npm run dev`). Opening `frontend/index.html` directly shows a blank page.

### Admins

An admin can enter official results on the Admin page when the live feed has none. Results can't be changed once saved. Two ways to make someone an admin:

- Set `ADMIN_USERNAMES=name1,name2` in `backend/.env` (or on Render). Exact spelling, capitals count. Listed accounts become admin when the server starts or when they register.
- Or run `node setup.js --admin <username>` (`--revoke-admin` to undo). This needs access to the server's database file.

---

## Deploy

The backend runs on Render and the site on GitHub Pages. Always deploy both together.

### Backend (Render web service)

- Root directory `backend`, build command `npm install`, start command `npm start`.
- Environment variables:

| Variable | Value |
|---|---|
| `JWT_SECRET` | A long random value (see the command above). Required. |
| `FRONTEND_URLS` | `https://abhilashstack-00.github.io` (origin only, no path) |
| `ADMIN_USERNAMES` | Your admin username |
| `ALLOW_TEST_HELPER` | `false`, or leave it out |
| `TURSO_DATABASE_URL`, `TURSO_AUTH_TOKEN` | Your Turso database's URL and a read/write token. Turso keeps the backup; put it near the Render service (Oregon = AWS us-west-2). Without these, everything is wiped on each restart |
| `LIVE_MATCH_PROVIDER`, `CRICAPI_KEY` | `cricapi` and your key, for live results |
| `CRICAPI_DAILY_LIMIT`, `LIVE_ACTIVE_REFRESH_MIN`, `LIVE_IDLE_REFRESH_HOURS` | Optional. The defaults (90 calls a day, every 20 min on match days, every 6 h otherwise) fit CricAPI's free 100 calls a day |
| `TOSS_POINTS` | Optional. `true` turns on toss points. Leave it off until the Admin page's "Server checks" shows the live feed reporting tosses |
| `TRUST_PROXY_HOPS` | Optional. Leave it out on Render. Login rate limits need each player's real IP; check the Admin page's "Server checks" after deploying |

### Site (GitHub Pages)

The site is built and published by GitHub Actions (`.github/workflows/ci.yml`). Every push to `main` runs the tests first, and only if they pass builds the frontend for the Render backend and publishes it to Pages. This needs **Settings → Pages → Source: "GitHub Actions"** in the repository.

The workflow also runs the unit tests, a frontend build and the security harness on every push to any branch, so each commit on GitHub shows a tick or a cross.

Nothing built is committed. To build by hand (for example to test the production build locally), set `VITE_API_URL` and `VITE_SOCKET_URL` in `frontend/.env.production` (copy `frontend/.env.production.example`) and run `npm run build`; the result goes to `frontend/dist/`, which is ignored by git.

### Free-tier notes

- Render's free server sleeps when idle. The first visit shows "Waking up the game server" for up to a minute.
- Render's free disk is wiped on every restart or redeploy. With the Turso settings, the game still runs on a fast local file, but every change is also copied to Turso in the background. When the server starts, it first copies everything back from Turso, so accounts and games survive. Without the settings, everything is lost each time.
- The Admin page shows whether the backup is up to date. Requests slower than half a second show up in the Render logs as `[slow]`.

---

## Testing

`security-tests/attack.js` runs 135 attack and functional checks against a local server and prints `SECURE` or `VULNERABLE` for each. Run it after any backend change. See [`security-tests/README.md`](security-tests/README.md) for the exact commands. It needs a throwaway database and test-only settings, so never run it against the live server.

Unit tests use Node's built-in test runner and need no server:

```bash
cd backend && npm test
```

---

## How it works

```mermaid
flowchart LR
  B["Browser<br/>React site on GitHub Pages"] -- "REST API (HTTPS)" --> S["Express server<br/>on Render"]
  S -- "live updates (Socket.IO)" --> B
  S --> DB[("SQLite file<br/>(libsql)")]
  DB -. "every committed change,<br/>in the background" .-> T[("Turso<br/>backup")]
  T -. "full restore at startup" .-> DB
  S -- "match results,<br/>on a daily call budget" --> C["CricAPI"]
```

- **The site** is a static React app. It talks to the server over a REST API and keeps a Socket.IO connection open, so bids, joins and results appear instantly for both players.
- **The server** holds all the game rules. Every request reads and writes a local SQLite file, so answers take a few milliseconds.
- **Turso** is a backup, not the live database. Render's free disk is wiped on every restart, so each committed change is also sent to Turso in the background, and the server copies the whole database back from Turso when it starts. Players never wait for Turso.
- **CricAPI** provides the real IPL results. The server asks at most every 20 minutes during a match and stays under the free plan's 100 calls a day. When it has no result, an admin can enter the official one.
- **The computer opponent** runs on the server. Its bids are written in the same transaction as yours, and its spending limit is never sent to the browser.
- **Find an opponent** keeps a short waiting list in memory. When a second player searches, both are put into a new game and the first is told at once on a private socket channel.

## How security works

The game has no real money, but it is still a two-player contest, so the server never trusts the browser:

- **Results come only from trusted sources:** the built-in schedule, the CricAPI feed, or an official result entered by an admin. The browser can ask the server to check a match, but it can never say who won.
- **You can only touch your own games.** Every route that takes a game ID first checks that you are a player in it (403 otherwise) and that the game is in the right stage for that action.
- **Who you are comes only from your login token,** checked and re-read from the database on every request. A user ID, name or role sent in a request body, URL or socket message is ignored or rejected, and every request body is limited to the fields that route expects.
- **Live updates are sent only by the server.** A socket connection must log in when it connects, and it can only join a game it belongs to. Everything else (bids, results, players joining) is sent by the server after the change has been saved.
- **Changes that touch several tables happen in one transaction,** so a game is never left half-updated.
- **Admins are set in the database or by the server's environment,** never by a request. Official results can't be overwritten once set.
- **Rate limits** slow down password guessing, mass sign-ups and mass guest accounts.
- **Accounts the server creates itself can't be logged into.** Computer opponents have no password at all. Guests have no password and stop working after 24 hours.

A script of 135 attack and functional checks ([`security-tests/attack.js`](security-tests/attack.js)) runs on every push to GitHub, and the site is only deployed if every check passes. The full audit, fixes and remaining assumptions are in [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md).

---

## Tech stack

| Part | Technology |
|---|---|
| Frontend | React 18, React Router 6 (hash routing), Vite 5, Tailwind CSS 3, lucide-react icons |
| Backend | Node.js, Express 4 |
| Database | SQLite through libsql, always a local file; in production every change is also backed up to Turso (hosted) |
| Auth | JWT (jsonwebtoken) and bcrypt password hashes |
| Real-time | Socket.IO 4 |
| Live results | CricAPI (optional) |

---

## Project structure

```
backend/
  src/
    db/database.js          opens the database; schema and migrations
    db/tursoBackup.js       copies every change to Turso in the background
    db/restoreFromTurso.js  copies Turso back into a fresh local file at startup
    db/iplData.js           teams and the built-in schedule
    middleware/auth.js      JWT checks, admin check
    middleware/rateLimit.js login and sign-up rate limits
    routes/auth.js          /api/auth/*
    routes/game.js          /api/game/* (auction, matches, results, admin)
    services/liveScores.js  CricAPI client
    services/adminBootstrap.js  ADMIN_USERNAMES
    services/computerPlayer.js  how the computer opponent bids and picks
    services/matchmaking.js     the "Find an opponent" waiting list
    server.js               Express, CORS, Socket.IO
  test/                     unit tests (node:test), run with npm test
frontend/
  src/
    components/             Header, UI kit, match rows, auth layout, server wake-up screen
    context/                Auth, Game (API calls and sockets), Theme
    pages/                  Login, Register, Lobby, Auction, Dashboard, Matches (Fixtures),
                            HeadToHead, Admin
    utils/                  API client, team data, match helpers
    index.css               the two themes (colour and font variables)
security-tests/             attack and regression checks
setup.js                    demo accounts and admin promotion
docs/screenshots/           the screenshots above
.github/workflows/ci.yml    tests on every push; Pages deploy from main
```

---

## API reference

All game routes need `Authorization: Bearer <token>`. Routes that take a `sessionId` only work for players in that game. Request bodies may only contain the listed fields.

### Auth

| Method | Route | What it does |
|---|---|---|
| POST | `/api/auth/register` | Create an account (`username`, `password`) |
| POST | `/api/auth/login` | Log in, returns a token |
| GET | `/api/auth/me` | Current user |

### Game

| Method | Route | What it does |
|---|---|---|
| POST | `/api/game/session` | Create a game against a friend |
| POST | `/api/game/session/computer` | Create a game against the computer (`difficulty`: `easy`, `normal` or `hard`) |
| POST | `/api/game/session/join` | Join with an invite code |
| POST | `/api/game/matchmaking/join` | Find an opponent: start searching, or get matched at once if someone is waiting |
| GET | `/api/game/matchmaking/status` | Check in every 2 s while searching; otherwise shows how many players are searching |
| POST | `/api/game/matchmaking/leave` | Stop searching |
| GET | `/api/game/session` | Your current game |
| POST | `/api/game/session/leave` | Leave (during a season only you leave; otherwise the game ends) |
| POST | `/api/game/home-team` | Pick your free home team |
| POST | `/api/game/bid` | Bid on the team being auctioned (1-100 credits, more than the highest bid) |
| POST | `/api/game/pass` | Drop out of the team being auctioned |
| POST | `/api/game/finalize-auction` | Start the season |
| GET | `/api/game/matches/:sessionId` | Fixtures with owners and results (applies any new official results) |
| POST | `/api/game/match-choice` | Pick your side when you own both teams |
| POST | `/api/game/process-match` | Apply a match's official result to this game |
| GET | `/api/game/ipl-data` | Teams and built-in schedule (no login needed) |
| GET | `/api/game/admin/matches` | Admin: every match and its result source |
| POST | `/api/game/admin/match-result` | Admin: record an official result (can't overwrite) |
| POST | `/api/game/admin/match-info` | Admin: record a missing stage (`stage`) or toss winner (`tossWinnerTeamId`); can't overwrite |
| GET | `/api/game/live-status` | Admin: live feed status |

### Season picks

| Method | Route | What it does |
|---|---|---|
| GET | `/api/season/me` | Season dates, your squad, swaps left this week, your points match by match |
| POST | `/api/season/picks` | Save your squad (`teams`: 4 team ids, `captain`); counts from tomorrow |
| POST | `/api/season/profile` | Your leaderboard name (`displayName`) and whether you're listed (`showOnLeaderboard`) |
| GET | `/api/season/predictions` | Every match of the season with your pick, the result and points; the featured match |
| POST | `/api/season/predictions` | Pick a winner (`matchId`, `teamId`; `null` removes it) until 00:00 UTC on match day |
| GET | `/api/season/leaderboard` | Top 100 listed players by leaderboard name, and your own position. `?by=total` (default), `picks` or `predictions` |

The client never sends a match winner; results only come from the schedule, the live feed or an admin.

### Real-time events (Socket.IO)

Connect with the token: `io(url, { auth: { token } })`. Clients can only join or leave their own game's room; every game event comes from the server after the database write.

| Event | Direction | Meaning |
|---|---|---|
| `join-session` | client to server | Subscribe to your game (`{ sessionId }`) |
| `leave-session` | client to server | Unsubscribe |
| `join-error` | server to client | Join refused |
| `auction-update` | server to client | Home team picked, a bid (with its amount), a pass, the computer's raise or drop-out |
| `match-result` | server to client | Points awarded for a match |
| `state-update` | server to client | Something changed; refetch |
| `player-joined`, `player-disconnected` | server to client | Opponent presence |
| `match-found` | server to client | Your matchmaking game is ready. Sent on a private per-account channel that the server joins for you |

---

## Known limitations

- `node setup.js` only works on the local database file; with Turso, make admins with `ADMIN_USERNAMES`.
- The built-in schedule covers 30 matches up to 20 April 2026; later fixtures come only from the live feed.
- If teams are still unsold after the last-chance round, they stay unsold and nobody scores from their matches.
- One game at a time per player.

For the security model and its assumptions, see [`SECURITY_AUDIT.md`](SECURITY_AUDIT.md).
