# Strategy Arena

A two-player IPL strategy game. Two managers (you and another player found online, a friend, or the computer) auction the ten IPL teams with virtual credits, then score points all season from the real match results. No real money is involved.

Play it at **https://abhilashstack-00.github.io/Ipl_game/**

The site has a light theme ("scorebook") and a dark theme ("floodlight"); switch with the sun/moon button in the header.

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
   - **As soon as one player has 5 teams, bidding ends.** Every unsold team goes to the other player at its base price. If they can't afford it all, their credits stop at 0.
4. **Start the season.** Click **Start the season** once the auction is complete.
5. **Score.** Whenever one of your teams plays one of your opponent's teams (a *contest*), the real result decides the points. Results come in automatically; nobody enters them by hand except the site admin as a fallback.
6. **Leaving.** Leave a season early and your teams stay in play, so your friend keeps their game and keeps scoring. Leaving before the season starts, or leaving a game against the computer, ends that game.

| Result | Points |
|---|---|
| Your team wins | +2 |
| Tie or no result | +1 each |
| Your team loses | 0 |

**When you own both teams in a match:** pick which side you play (the **Play as** buttons on the Dashboard or Fixtures page) before match day. Your opponent gets the other side. If no side is picked by match day, the match doesn't score. The computer, and a player who has left, always pick the stronger team.

**Base prices**

| Team | Credits |
|---|---|
| CSK, MI | 18 |
| RCB | 16 |
| KKR | 15 |
| DC, SRH | 14 |
| RR | 13 |
| PBKS, GT | 12 |
| LSG | 11 |

### Pages

- **Try as guest:** play straight away with a temporary account (random name, no password, ends after 24 hours).
- **Lobby:** find an opponent online, play the computer, or create or join a game with a friend; rules and points.
- **Auction:** home team, live bidding with a timer, both squads and the auction log.
- **Dashboard:** score, next contest, your record and squad, recent results.
- **Fixtures:** every match, filtered by contests, your teams or all; upcoming, waiting for a result, and played.
- **Head-to-head:** you against your opponent, both squads and every contest so far.
- **Admin** (admins only): enter an official result when the live feed has none, and check the live feed's daily call count and the IP address the server sees for you.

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
| `TRUST_PROXY_HOPS` | Optional. Leave it out on Render. Login rate limits need each player's real IP; check the Admin page's "Server checks" after deploying |

### Site (GitHub Pages)

The site is built and published by GitHub Actions (`.github/workflows/ci.yml`). Every push to `main` runs the tests first, and only if they pass builds the frontend for the Render backend and publishes it to Pages. This needs **Settings → Pages → Source: "GitHub Actions"** in the repository.

The workflow also runs the unit tests, a frontend build and the security harness on every push to any branch, so each commit on GitHub shows a tick or a cross.

The older manual way (Pages serving the built `index.html` and `assets/` committed at the root of `main`) still works while the Pages source is "Deploy from a branch". To build by hand, set `VITE_API_URL` and `VITE_SOCKET_URL` in `frontend/.env.production` (copy `frontend/.env.production.example`) and run `npm run build`.

### Free-tier notes

- Render's free server sleeps when idle. The first visit shows "Waking up the game server" for up to a minute.
- Render's free disk is wiped on every restart or redeploy. With the Turso settings, the game still runs on a fast local file, but every change is also copied to Turso in the background. When the server starts, it first copies everything back from Turso, so accounts and games survive. Without the settings, everything is lost each time.
- The Admin page shows whether the backup is up to date. Requests slower than half a second show up in the Render logs as `[slow]`.

---

## Testing

`security-tests/attack.js` runs about 81 attack and functional checks against a local server and prints `SECURE` or `VULNERABLE` for each. Run it after any backend change. See [`security-tests/README.md`](security-tests/README.md) for the exact commands. It needs a throwaway database and test-only settings, so never run it against the live server.

Unit tests use Node's built-in test runner and need no server:

```bash
cd backend && npm test
```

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
index.html, assets/         the built site that GitHub Pages serves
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
| GET | `/api/game/live-status` | Admin: live feed status |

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
