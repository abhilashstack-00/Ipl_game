# Roadmap

The plan for Strategy Arena. **Phases are numbered in the order they are built**: finish one, start the next. Tick items off as they land, and note the commit.
Agreed with the owner on 1 Dec 2026 (renumbered the same day so the numbers follow the build order). The goal: a resume-ready demo first, then the 2027 IPL season, expected around late March 2027.

Legend: `[x]` done · `[ ]` to do · `[~]` in progress

| Phase | What | Status |
|---|---|---|
| 1 | Quick fixes | Done |
| 2 | Play the computer + head-to-head fixes | Done |
| 3 | Permanent database (Turso) | Done |
| 4 | Glass redesign and polish for reviewers | Done |
| 5 | Season picks, the global rank and scoring upgrades | Done |
| 6 | 2027 season prep | Partly done; the rest when the fixtures are out (February) |
| 7 | Matchday predictions | Built, not pushed |
| 8 | Friend leagues and share cards | |
| 9 | Player auction | After launch |

Earlier documents and commit `5420032` use older numbers: "Phase 5" there means Phase 4 here, and the old "Phase 4" (season picks) is now Phase 5.

---

## Done

### Phase 1: Quick fixes (`d071d7f`, 29 Nov 2026)
- [x] Login and sign-up rate limits (in-memory, per IP and IP+username)
- [x] Live feed stays within CricAPI's free 100 calls a day (match-window refresh, daily cap, back-off)
- [x] `npm audit fix`, Express 4.22.3
- [x] First unit tests (`node:test`)
- [x] Admin page "Server checks" (live feed calls, IP the server sees)

### Phase 2: Play the computer + head-to-head fixes (`12fa683`, 29 Nov 2026)
- [x] Computer opponent (Easy / Normal / Hard), hidden `bot` account that can never log in
- [x] Pass button, rounds end once everyone has decided, last-chance round for unsold teams
- [x] Scores per game (`session_players`), not per account
- [x] Leaving a season ends it only for the leaver
- [x] Removed the unreachable home-team bidding war
- [x] Extra: open bidding with 10 s extensions (`cd4dcbc`, 30 Nov 2026)

### Phase 3: Permanent database (`2295c36` then `cafb982`, 30 Nov 2026)
- [x] libsql driver; local file for development and tests
- [x] Turso backup in the background, full restore on startup (`cafb982`)
- [x] Lesson: the first design (`2295c36`, reading and writing through Turso) froze the live site; never go back to it
- [ ] `season` column, moved to Phase 6

### Extra: Find an opponent (`f7917fd`, 30 Nov 2026)
- [x] In-memory waiting list, 2 s check-ins, instant "match found" on a private socket room
- [x] Lobby shows how many are searching; suggests the computer after 60 s

---

## Phase 4: Glass redesign and polish for reviewers  `[x]` (done 1 Dec 2026)

**Look** (done, live as `5420032`; approved mockup v5, `C:\IPL_Game_Project\glass-mockup-v5.png`)
- [x] Softer corners, not fully round: cards 18 px, header 16 px, buttons and inputs 12 px, chips 8–10 px
- [x] Frosted glass surfaces: translucent, blurred backdrop, light top edge, soft shadow
- [x] Faint ambient colour behind the glass: dark about 5–6% amber and blue, light about 16% peach and sky
- [x] Dark theme keeps its yellow `#f2b33d`, plus a subtle gold shine on primary buttons, "Arena" in the logo, the timer bar and the card top edges
- [x] Light theme keeps its deep red `#8a2c1f` and cream background
- [x] Fallbacks: solid surfaces when the browser can't blur or the device asks for reduced transparency
- [x] Contrast checked on every surface; blur only on larger surfaces (phone performance)

**Navigation shell** (done, live as `5420032`; first step towards the dashboard layout)
- [x] Desktop: icon sidebar (Play or Auction or Dashboard / Fixtures / Head-to-head, plus Admin; Season, Predictions and Leagues join in later phases)
- [x] Phone: bottom tab bar with the same items
- [x] "Your game" hero card on the dashboard
- [x] Alternative kept on branch `glass-classic-nav` (`9aee039`): the same glass look with the earlier top-header navigation

**Polish for reviewers**
- [x] GitHub Actions: unit tests, frontend build and the security harness on every push (`.github/workflows/ci.yml`)
- [x] GitHub Actions deploy of the site to Pages, after the tests pass (live since `5830a24`; Pages source is "GitHub Actions")
- [x] Removed the committed root `index.html` + `assets/` (no longer served)
- [x] README: screenshots of both themes and a phone, an architecture diagram (Mermaid), "How security works"
- [x] Design pass (2 Dec 2026): scoreboard plates for the bid, clock and score; template habits removed (capital headings, labels above content, "·" strings, arrows, monospace numbers, identical cards, page fade-ins); login pitch and empty screens rewritten
- [x] Extra: short pages no longer show a differently coloured strip below the content; on phones, notifications sit at the top (newest only) instead of over the bid buttons
- [x] New colours (2 Dec 2026), because the old ones felt too dull: light theme "Floodlit day" (cool white, navy, stadium blue, sunset orange) and dark theme "Night blue" (deep night blue, bright blue buttons, the same orange). Barlow Condensed headings in both themes; white secondary buttons get a faint edge so they show on white cards
- [x] Fix: in Chrome and Edge a lighter vertical strip could appear inside a glass card (a redraw glitch with the blur); each glass panel now gets its own layer
- [x] From a live check (3 Dec 2026): "base price" renamed "guide price" for players, since bids can go below it; the API lets browsers remember its CORS answer for 2 hours, so the lobby's polling no longer sends two requests each time
- [x] "Try as guest" instead of a shared demo account: each reviewer gets their own temporary account (random name, no password, 24 hours, 10 per hour per IP); expired guests leave their games the same way "Leave game" works. Guests are left out of the Phase 5 leaderboard
- [x] Auction screen relies on live updates and checks in every 5 s instead of every second (4x fewer requests; a bid reached the other player in 26 ms, the next team appears within 1 s of the clock running out)

## Phase 5: Season picks, the global rank and scoring upgrades  `[x]` (`802ca18`, 3 Dec 2026)
Part A, scoring upgrades for games (from the owner's list):
- [x] Points by stage: league 2 / 1, playoffs 4 / 2, final 6 / 3 (win / no result each); stage from the feed's match name, or an admin
- [x] Home team: +1 extra every time it wins, +3 once when it reaches the playoffs
- [x] Toss: +1 to whoever plays the toss winner; recorded from the feed or an admin, off until real data confirms it (`TOSS_POINTS=true`)
- [x] Games created earlier keep the old points (`rules_version` 1)

Part B, season picks:
- [x] Pick 4 teams within 60 credits (guide prices); the captain scores double and can change any time (same lock)
- [x] Underdog bonus (+1 for a win by a team in under 20% of squads, at least 10 entries, counted from the squads in force on match day)
- [x] Unlimited changes before the season, then one swap a week (Monday-Sunday UTC); changes count from the next day (00:00 UTC); joining late is allowed
- [x] Scoring on the server from trusted results only, applied lazily, never twice (unique per season, match and kind)
- [x] Global leaderboard: opt-in display names, never login names; admins, bots and guests excluded; top 100 plus your own position
- [x] Season page (leaderboard beside your points); "Season" added to the sidebar and tab bar
- [x] Lesson from Phase 3: everything runs on the local database; a page load only scores matches that are new
- [x] Harness checks: over budget, wrong squad size, too many swaps, picks after the last match day, leaderboard shows no login names or ids, scoring idempotent

## Phase 6: 2027 season prep  `[~]` (the rest when the BCCI publishes fixtures, usually February)
- [ ] Load the 2027 schedule into `iplData.js`, with ids that don't repeat 2026's (e.g. `2027-m01`); a unit test checks this
- [x] Add a `season` column to games (4 Dec 2026): a game only sees and scores its own season's matches. Results, tosses and season tables are keyed by match id or already by season, so they need no column as long as match ids stay unique
- [x] The live feed follows the newest IPL season once it starts within a week, instead of whichever series the search lists first (4 Dec 2026)
- [ ] Check which CricAPI plan the live key is on, and the free quota against the expected traffic (owner)
- [ ] Once 2027 matches are live: confirm the feed reports tosses, then set `TOSS_POINTS=true` on Render

## Phase 7: Matchday predictions  `[x]` (built 4 Dec 2026, not pushed yet)
- [x] Predict the winner of each match before 00:00 UTC on match day; +1 correct, +2 for every 5 in a row (a no result keeps the streak)
- [x] Points feed the same leaderboard (Total, Squad or Predictions view)
- [x] Featured "today's match" card on the Season page's Predictions tab (pick a winner, or your locked pick)
- [x] Harness checks: picks after the lock, a team not in the match, extra fields, privacy, points from trusted results

## Phase 8: Friend leagues and share cards  `[ ]`
- [ ] Create a league, join with a 6-character code; league table = global ranking filtered to members
- [ ] Limits: 50 members per league, 10 leagues per player; membership checked on every league route
- [ ] Share card image drawn in the browser (canvas), shared through the phone's share sheet
- [ ] Leagues list in the dashboard; rivals or friends strip

## Phase 9: Player auction  `[ ]` (after launch unless moved earlier)
- [ ] Rooms of 2–6 managers, 11-player squads with role limits, managers taking turns to nominate players, open bidding
- [ ] Player stats from scorecards (one API call per finished match; check whether the plan allows it)
- [ ] Scoring rules for runs, wickets, catches and so on; the computer learns to bid on players

---

## Backlog and loose ends (fit in where they make sense)
- [ ] Turn a guest account into a full account (keep its game when the guest picks a name and password)
- [ ] Report or block an offensive username (needed once strangers play each other)
- [ ] Clean up old computer accounts (one `users` row per computer game)
- [ ] Drop or reuse the unused `users.points` / `wins` / `losses` / `draws` columns
- [ ] Online-match auction header shows an unused invite code
- [ ] Screen-reader pass (labels and focus exist; not tested with assistive tech)
- [ ] 3 moderate npm advisories (dev-only minimatch, unused uuid functions)
- [ ] Rotate or delete the Mumbai Turso test database token (owner)

## Design rules for everything above
- Glass look from Phase 4 onwards. Ambient colour only as faint background light behind glass, never on text.
- Colours: light "Floodlit day", dark "Night blue" (tokens in `frontend/src/index.css`). Blue for buttons, sunset orange as the one accent. Fonts: Barlow Condensed for headings and numbers, IBM Plex Sans for text.
- No betting language or visuals ("place a bet", odds, money balances); virtual credits only.
- No IPL, team or player logos and photos; coloured team chips instead.
- Dashboard layout grows with real content; no empty or placeholder panels.
- Both themes and a 375 px phone checked for every UI change.
- Scoreboard plates (`Plates` in `UI.jsx`) only for the numbers that matter most: the auction's highest bid and clock, and the game score. Dark navy plates with white numbers in both themes; the clock's numbers are lit orange. Everything around them stays quiet.
- One animation: a plate that changes drops into place. No page fade-ins, no pulsing dots, no hover effects on every card. `prefers-reduced-motion` turns it off.
- Sentence case everywhere (no capitals for headings or labels). No small labels above content that only repeat it, no "A · B · C" strings, no "→" after links, no monospace numbers: write a plain sentence or a real heading instead.
- Cards only for the most important thing on a page (the team up for auction, your score, the next contest, the ways to start a game). Lists sit on the page with rules between rows (`.rows`).
- Copy says what happens in plain words; empty screens say what to do next.
