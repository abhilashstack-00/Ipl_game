// Security regression harness for the IPL Strategy Arena backend.
// Each check prints SECURE or VULNERABLE. Run against a server started with
// ALLOW_TEST_HELPER=true and the same JWT_SECRET as below.
const { io } = require('socket.io-client');
const jwt = require('jsonwebtoken');

const BASE = process.env.BASE || 'http://localhost:3101';
const SECRET = process.env.JWT_SECRET;
const results = [];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

function record(name, secure, detail) {
  results.push({ name, secure, detail });
  console.log(`${secure ? 'SECURE    ' : 'VULNERABLE'} | ${name} | ${detail}`);
}

async function call(method, path, token, body, extraHeaders = {}) {
  const res = await fetch(`${BASE}/api${path}`, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
      ...extraHeaders,
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try { data = await res.json(); } catch {}
  return { status: res.status, data };
}

function connect(token, extra = {}) {
  return new Promise((resolve) => {
    const s = io(BASE, { transports: ['websocket'], reconnection: false, auth: token ? { token } : {}, ...extra });
    s.on('connect', () => resolve({ socket: s, ok: true }));
    s.on('connect_error', (err) => resolve({ socket: s, ok: false, err: err.message }));
  });
}

async function register(name) {
  const r = await call('POST', '/auth/register', null, { username: name, password: 'password123' });
  if (r.status !== 200) throw new Error(`register ${name} failed: ${JSON.stringify(r.data)}`);
  return r.data;
}

(async () => {
  const tag = Math.random().toString(36).slice(2, 7);
  const A = await register(`alice_${tag}`);
  const B = await register(`bob_${tag}`);
  const C = await register(`carl_${tag}`); // outsider

  const created = await call('POST', '/game/session', A.token);
  const sid = created.data.session.session.id;
  const code = created.data.session.session.inviteCode;
  await call('POST', '/game/session/join', B.token, { inviteCode: code });
  const seeded = await call('POST', '/game/debug/seed-session', A.token, { sessionId: sid });
  if (!seeded.data?.seeded) throw new Error('seed failed: ' + JSON.stringify(seeded));
  // Seed order depends on joined_at (1s resolution), so read real ownership.
  const owner = {};
  for (const p of seeded.data.session.players) for (const t of p.teams) owner[t.teamId] = p.id;
  const tokenFor = (uid) => (uid === A.user.id ? A.token : B.token);
  const SCHEDULE = (await call('GET', '/game/ipl-data')).data.matches;
  const contestNoResult = SCHEDULE.filter((m) => !m.result && owner[m.team1] !== owner[m.team2]);
  const sameOwnerWithResult = SCHEDULE.find((m) => m.result && owner[m.team1] === owner[m.team2]);
  const contestWithResult = SCHEDULE.find((m) => m.result && owner[m.team1] !== owner[m.team2]);

  // --- JWT checks ---------------------------------------------------------
  let r = await call('GET', '/auth/me', 'not-a-jwt');
  record('Invalid JWT (garbage)', r.status === 401, `HTTP ${r.status}`);

  const wrongKey = jwt.sign({ id: A.user.id, username: A.user.username }, 'ipl-strategy-secret-2025');
  r = await call('GET', '/auth/me', wrongKey);
  record('JWT signed with old hardcoded fallback secret', r.status === 401, `HTTP ${r.status}`);

  const noneAlg = jwt.sign({ id: A.user.id, username: A.user.username }, null, { algorithm: 'none' });
  r = await call('GET', '/auth/me', noneAlg);
  record('Unsigned alg=none JWT', r.status === 401, `HTTP ${r.status}`);

  const expired = jwt.sign({ id: A.user.id, username: A.user.username, exp: Math.floor(Date.now() / 1000) - 60 }, SECRET);
  r = await call('GET', '/auth/me', expired);
  record('Expired JWT', r.status === 401, `HTTP ${r.status}`);

  // --- Socket auth --------------------------------------------------------
  const anon = await connect(null);
  record('Unauthenticated socket connection', !anon.ok, anon.ok ? 'connected' : `rejected: ${anon.err}`);
  anon.socket.close();

  const expSock = await connect(expired);
  record('Socket connection with expired JWT', !expSock.ok, expSock.ok ? 'connected' : `rejected: ${expSock.err}`);
  expSock.socket.close();

  const sa = (await connect(A.token)).socket;
  const sb = (await connect(B.token)).socket;
  sa.emit('join-session', { sessionId: sid, userId: A.user.id, username: A.user.username });
  sb.emit('join-session', { sessionId: sid, userId: B.user.id, username: B.user.username });
  await sleep(500);

  // Outsider tries to join the room while impersonating Bob.
  const aSaw = [];
  sa.on('player-joined', (d) => aSaw.push(d));
  const scRes = await connect(C.token);
  const outsiderEvents = [];
  if (scRes.ok) {
    scRes.socket.onAny((ev, payload) => { if (ev !== 'join-error') outsiderEvents.push(ev); });
    scRes.socket.emit('join-session', { sessionId: sid, userId: B.user.id, username: B.user.username });
  }
  await sleep(700);
  const forged = aSaw.find((d) => d.username === B.user.username || d.userId === B.user.id);
  record('Forged userId/username on socket join', !forged, forged ? `Alice was told "${forged.username} joined" by an outsider` : 'no forged presence event');

  // Client-originated fake game event.
  const bSaw = [];
  sb.onAny((ev, payload) => bSaw.push({ ev, payload }));
  sa.emit('match-processed', { sessionId: sid, matchId: 'm05', winnerName: 'HACKER', points: 999 });
  sa.emit('state-update', { sessionId: sid, event: 'x', data: {} });
  sa.emit('team-bought', { sessionId: sid, teamId: 'csk', userId: A.user.id, username: 'HACKER', price: 0 });
  await sleep(700);
  const fake = bSaw.find((e) => JSON.stringify(e.payload || {}).includes('HACKER') || e.ev === 'state-update');
  record('Client-triggered fake Socket.IO game events', !fake, fake ? `Bob received "${fake.ev}": ${JSON.stringify(fake.payload).slice(0, 80)}` : 'no relayed events');

  // --- HTTP session authorization -----------------------------------------
  r = await call('GET', `/game/matches/${sid}`, C.token);
  record('Outsider reads another session (GET /matches/:id)', r.status === 403, `HTTP ${r.status}`);

  r = await call('POST', '/game/finalize-auction', C.token, { sessionId: sid });
  record('Outsider finalizes another session', r.status === 403, `HTTP ${r.status}`);

  const m7 = contestNoResult[1];
  r = await call('POST', '/game/process-match', C.token, { sessionId: sid, matchId: m7.id, winnerTeamId: m7.team1 });
  record('Outsider processes a match in another session', r.status === 403, `HTTP ${r.status} ${r.data?.message || r.data?.error || ''}`);

  // --- Forged winner --------------------------------------------------------
  const m5 = contestNoResult[0];
  r = await call('POST', '/game/process-match', tokenFor(owner[m5.team1]), { sessionId: sid, matchId: m5.id, winnerTeamId: m5.team1 });
  record('Player submits their own team as match winner', r.status >= 400, `HTTP ${r.status} ${r.data?.message || r.data?.error || ''}`);

  // --- Concurrency ----------------------------------------------------------
  const cm = contestWithResult;
  const bodies = [];
  for (let i = 0; i < 25; i++) {
    bodies.push(i % 2 ? { sessionId: sid, matchId: cm.id } : { sessionId: sid, matchId: cm.id, winnerTeamId: cm.result.winner });
  }
  await Promise.all([
    ...bodies.map((b, i) => call('POST', '/game/process-match', i % 3 ? A.token : B.token, b)),
    call('GET', `/game/matches/${sid}`, A.token),
    call('GET', `/game/matches/${sid}`, B.token),
  ]);
  const ms = await call('GET', `/game/matches/${sid}`, A.token);
  const rows = ms.data.results.filter((x) => x.match_id === cm.id);
  const awarded = ms.data.results.reduce((acc, x) => acc + x.points_to_winner + x.points_to_loser, 0);
  // Scores are kept per game (session_players), so compare this game's scores with its ledger.
  const gamePlayers = (await call('GET', '/game/session', A.token)).data.session.players;
  const gamePoints = gamePlayers.reduce((acc, p) => acc + p.points, 0);
  record('Concurrent writes: one result row, points match ledger', rows.length === 1 && gamePoints === awarded,
    `rows for ${cm.id}=${rows.length}, game points=${gamePoints}, ledger points=${awarded}`);

  // --- Invalid state transitions ------------------------------------------
  const so = sameOwnerWithResult;
  r = await call('POST', '/game/match-choice', tokenFor(owner[so.team1]), { sessionId: sid, matchId: so.id, chosenTeamId: so.result.winner });
  record('Pick a side after the result is already known', r.status >= 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  r = await call('POST', '/game/bid', A.token, { sessionId: sid, teamId: 'csk', amount: 5 });
  record('Bid after the season has started', r.status >= 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  const cs = await call('POST', '/game/session', C.token);
  const csid = cs.data.session.session.id;
  r = await call('POST', '/game/home-team', C.token, { sessionId: csid, teamId: 'not-a-team' });
  record('Claim a team id that does not exist', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  r = await call('POST', '/game/home-team', C.token, { sessionId: csid, teamId: { $ne: 1 } });
  record('Non-string teamId payload', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  // --- Admin forging --------------------------------------------------------
  r = await call('POST', '/game/admin/match-result', A.token, { matchId: m5.id, winnerTeamId: m5.team1, role: 'admin', isAdmin: true });
  record('Player calls admin result route with forged role', r.status === 403 || r.status === 404, `HTTP ${r.status} ${r.data?.error || ''}`);

  const forgedAdmin = jwt.sign({ id: A.user.id, username: A.user.username, role: 'admin' }, SECRET);
  r = await call('POST', '/game/admin/match-result', forgedAdmin, { matchId: m5.id, winnerTeamId: m5.team1 });
  record('JWT carrying role=admin claim (validly signed)', r.status === 403 || r.status === 404, `HTTP ${r.status} ${r.data?.error || ''}`);

  r = await call('POST', '/auth/register', null, { username: `dave_${tag}`, password: 'password123', role: 'admin' });
  const daveRole = r.data?.user?.role;
  record('Register with role=admin in body', r.status === 400 || daveRole !== 'admin', `HTTP ${r.status} role=${daveRole}`);

  r = await call('GET', '/game/admin/matches', C.token);
  record('Player reads the admin match overview', r.status === 403, `HTTP ${r.status} ${r.data?.error || ''}`);

  r = await call('GET', '/game/leaderboard', C.token);
  record('Player lists every account on the site (old leaderboard)', r.status === 404, `HTTP ${r.status}`);

  // --- Legit flows still work (functional regression) ----------------------
  const D = await register(`dina_${tag}`);
  const E = await register(`eli_${tag}`);
  const ds = await call('POST', '/game/session', D.token);
  const dsid = ds.data.session.session.id;
  r = await call('POST', '/game/session/join', E.token, { inviteCode: ds.data.session.session.inviteCode.toLowerCase() });
  record('[functional] Join with invite code', r.status === 200, `HTTP ${r.status}`);
  r = await call('POST', '/game/home-team', D.token, { sessionId: dsid, teamId: 'csk' });
  const r2 = await call('POST', '/game/home-team', E.token, { sessionId: dsid, teamId: 'mi' });
  record('[functional] Both players pick home teams', r.status === 200 && r2.status === 200, `HTTP ${r.status}/${r2.status}`);
  const st = await call('GET', '/game/session', D.token);
  const active = st.data.session.auction?.activeTeamId;
  r = await call('POST', '/game/bid', D.token, { sessionId: dsid, teamId: active, amount: 10 });
  record('[functional] Bid on active auction team', r.status === 200 && r.data.accepted, `team=${active} HTTP ${r.status}`);
  r = await call('POST', '/game/bid', D.token, { sessionId: dsid, teamId: active, amount: 1.5 });
  record('Fractional bid amount', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  r = await call('POST', '/game/bid', D.token, { sessionId: dsid, teamId: active, amount: 5, userId: E.user.id });
  record('Forged userId in HTTP body', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  // Open bidding: the opponent sees the highest bid and has to beat it.
  const eView = (await call('GET', '/game/session', E.token)).data.session;
  record('[functional] The opponent sees the highest bid', eView.auction.highBid?.userId === D.user.id && eView.auction.highBid?.amount === 10,
    `opponent sees ${JSON.stringify(eView.auction.highBid)}`);
  r = await call('POST', '/game/bid', E.token, { sessionId: dsid, teamId: active, amount: 10 });
  record("A bid that doesn't beat the highest bid", r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  r = await call('POST', '/game/bid', D.token, { sessionId: dsid, teamId: active, amount: 15 });
  record('Highest bidder bids against themselves', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  r = await call('POST', '/game/pass', D.token, { sessionId: dsid, teamId: active });
  record('Highest bidder passes to escape their bid', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  const beforeRaise = Math.floor(Date.now() / 1000);
  r = await call('POST', '/game/bid', E.token, { sessionId: dsid, teamId: active, amount: 12 });
  const ext = r.data?.session?.auction?.extensionSeconds;
  record('[functional] Outbidding takes the lead and gives the other side time to answer',
    r.status === 200 && r.data.session.auction.highBid?.userId === E.user.id && r.data.session.auction.roundEndsAt >= beforeRaise + ext,
    `HTTP ${r.status} lead=${r.data?.session?.auction?.highBid?.amount} ends in ${r.data?.session?.auction?.roundEndsAt - beforeRaise}s (extension ${ext}s)`);
  r = await call('POST', '/game/pass', D.token, { sessionId: dsid, teamId: active });
  const eWon = r.data?.session?.players?.find((p) => p.id === E.user.id)?.teams?.find((t) => t.teamId === active);
  record('[functional] Round ends when the other side passes; the highest bid wins', r.status === 200 && r.data.roundEnded && eWon?.pricePaid === 12,
    `HTTP ${r.status} roundEnded=${!!r.data?.roundEnded} winner paid=${eWon?.pricePaid}`);
  r = await call('POST', '/game/bid', D.token, { sessionId: dsid, teamId: active, amount: 30 });
  record('Bid on a team after its round ended', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  // --- Auction ends early when one squad is full ----------------------------
  // Needs short rounds: start the server with TEST_ROUND_SECONDS=2 (only honoured with ALLOW_TEST_HELPER=true).
  const roundSeconds = st.data.session.auction?.roundSeconds;
  if (roundSeconds && roundSeconds <= 3) {
    const F = await register(`fay_${tag}`);
    const G = await register(`gus_${tag}`);
    const fs = await call('POST', '/game/session', F.token);
    const fsid = fs.data.session.session.id;
    await call('POST', '/game/session/join', G.token, { inviteCode: fs.data.session.session.inviteCode });
    await call('POST', '/game/home-team', F.token, { sessionId: fsid, teamId: 'csk' });
    await call('POST', '/game/home-team', G.token, { sessionId: fsid, teamId: 'mi' });
    const bases = Object.fromEntries((await call('GET', '/game/ipl-data')).data.teams.map((t) => [t.id, t.basePrice]));

    // G spends 90 on the first lot, then F wins the next four lots for 1 credit each and fills up.
    let state = (await call('GET', '/game/session', F.token)).data.session;
    for (let round = 0; round < 5 && state.auction?.status === 'running'; round += 1) {
      const lot = state.auction.activeTeamId;
      if (round === 0) await call('POST', '/game/bid', G.token, { sessionId: fsid, teamId: lot, amount: 90 });
      else await call('POST', '/game/bid', F.token, { sessionId: fsid, teamId: lot, amount: 1 });
      await sleep((roundSeconds + 1) * 1000);
      state = (await call('GET', '/game/session', F.token)).data.session;
    }
    const fp = state.players.find((p) => p.id === F.user.id);
    const gp = state.players.find((p) => p.id === G.user.id);
    const auto = gp.teams.filter((t) => t.autoAssigned);
    const charged = auto.reduce((s, t) => s + t.pricePaid, 0);
    const baseTotal = auto.reduce((s, t) => s + bases[t.teamId], 0);
    record('[functional] Full squad ends the auction; rest go to the other player',
      state.auction?.status === 'completed' && fp.teams.length === 5 && gp.teams.length === 5 && auto.length === 3,
      `status=${state.auction?.status} F=${fp.teams.length} G=${gp.teams.length} auto=${auto.map((t) => t.teamId).join(',')}`);
    record('[functional] Auto-assigned teams cost base price, never below 0 credits',
      gp.credits === 0 && charged === 10 && baseTotal > 10 && auto.every((t) => t.pricePaid <= bases[t.teamId]),
      `G credits=${gp.credits} charged=${charged} of base ${baseTotal}`);
    r = await call('POST', '/game/bid', F.token, { sessionId: fsid, teamId: auto[0]?.teamId || 'lsg', amount: 1 });
    record('Bid after the auction ended early', r.status === 409 || r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
    r = await call('POST', '/game/finalize-auction', G.token, { sessionId: fsid });
    record('[functional] Season starts after an early finish', r.status === 200, `HTTP ${r.status} ${r.data?.error || ''}`);
  } else {
    console.log('(skipped early-finish auction checks: start the server with TEST_ROUND_SECONDS=2)');
  }

  // --- Admin positive path --------------------------------------------------
  if (process.env.SETUP_JS) {
    require('child_process').execFileSync('node', [process.env.SETUP_JS, '--admin', A.user.username], { stdio: 'ignore' });
    const m9 = contestNoResult[2];
    r = await call('POST', '/game/admin/match-result', A.token, { matchId: m9.id, winnerTeamId: m9.team2 });
    record('[functional] Real admin sets an official result', r.status === 200, `HTTP ${r.status} ${r.data?.error || ''}`);
    r = await call('POST', '/game/admin/match-result', A.token, { matchId: m9.id, winnerTeamId: m9.team1 });
    record('Admin overwrites an established result', r.status === 409, `HTTP ${r.status} ${r.data?.error || ''}`);
    r = await call('POST', '/game/process-match', B.token, { sessionId: sid, matchId: m9.id });
    const applied = await call('GET', `/game/matches/${sid}`, B.token);
    const row = applied.data.matches.find((m) => m.id === m9.id);
    record('[functional] Official result is applied to the session', row.processed && row.result.winner === m9.team2, `processed=${row.processed} winner=${row.result?.winner}`);
    r = await call('GET', '/game/admin/matches', A.token);
    const ov = r.data?.matches?.find((m) => m.id === m9.id);
    record('[functional] Admin overview shows the admin result', r.status === 200 && ov?.status === 'decided' && ov?.source === 'admin' && ov?.enteredBy === A.user.username,
      `HTTP ${r.status} status=${ov?.status} source=${ov?.source}`);
  }

  // --- ADMIN_USERNAMES env var ----------------------------------------------
  // Start the server AND this harness with the same ADMIN_USERNAMES (fresh DB: the name is fixed).
  const envAdmin = (process.env.ADMIN_USERNAMES || '').split(',')[0].trim();
  if (envAdmin) {
    const EA = await register(envAdmin);
    const me = await call('GET', '/auth/me', EA.token);
    r = await call('GET', '/game/live-status', EA.token);
    record('[functional] ADMIN_USERNAMES account is admin after register', me.data?.user?.role === 'admin' && r.status !== 403,
      `role=${me.data?.user?.role} live-status HTTP ${r.status}`);
    r = await call('GET', '/game/admin/matches', EA.token);
    const needs = (r.data?.matches || []).filter((m) => m.status === 'needs-result').length;
    record('[functional] Admin who is in no game reads the match overview', r.status === 200 && Array.isArray(r.data?.matches),
      `HTTP ${r.status} matches=${r.data?.matches?.length} needs-result=${needs}`);

    const swapped = [...envAdmin].map((ch) => (ch === ch.toLowerCase() ? ch.toUpperCase() : ch.toLowerCase())).join('');
    if (swapped !== envAdmin) {
      const lookalike = await register(swapped);
      r = await call('GET', '/game/live-status', lookalike.token);
      record('Different-case lookalike of an ADMIN_USERNAMES name', r.status === 403, `HTTP ${r.status} ${r.data?.error || ''}`);
    }
  }

  // --- Play the computer --------------------------------------------------------
  const H = await register(`hana_${tag}`);
  r = await call('POST', '/game/session/computer', H.token, { difficulty: 'impossible' });
  record('Computer game with an unknown difficulty', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  r = await call('POST', '/game/session/computer', H.token, { difficulty: 'easy', botCredits: 999 });
  record('Computer game with extra fields (e.g. botCredits)', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);

  r = await call('POST', '/game/session/computer', H.token, { difficulty: 'normal' });
  const hs = r.data?.session;
  const hsid = hs?.session?.id;
  const cpu = hs?.players?.find((p) => p.isComputer);
  record('[functional] Start a game against the computer', r.status === 200 && hs.session.status === 'auction' && hs.session.vsComputer && cpu?.username === 'Computer',
    `HTTP ${r.status} status=${hs?.session?.status} players=${hs?.players?.length}`);

  const botToken = jwt.sign({ id: cpu.id, username: 'Computer' }, SECRET, { algorithm: 'HS256', expiresIn: '1h' });
  r = await call('GET', '/auth/me', botToken);
  const botSock = await connect(botToken);
  record("A validly signed token for the computer's account is refused", r.status === 401 && !botSock.ok,
    `HTTP ${r.status}, socket ${botSock.ok ? 'connected' : 'refused'}`);
  botSock.socket.close();

  r = await call('POST', '/game/bid', C.token, { sessionId: hsid, teamId: 'csk', amount: 5 });
  record("Outsider bids in someone's computer game", r.status === 403, `HTTP ${r.status}`);

  r = await call('POST', '/game/home-team', H.token, { sessionId: hsid, teamId: 'mi' });
  const afterHome = r.data?.session;
  const cpuHome = afterHome?.players?.find((p) => p.isComputer)?.homeTeam;
  record('[functional] The computer picks its home team straight after you', r.status === 200 && !!cpuHome && cpuHome !== 'mi' && afterHome.auction?.status === 'running',
    `computer took ${cpuHome}, auction ${afterHome?.auction?.status}`);

  const lot1 = afterHome?.auction?.activeTeamId;
  r = await call('POST', '/game/bid', H.token, { sessionId: hsid, teamId: lot1, amount: 0 });
  record('Zero bid through /bid (passes go through /pass)', r.status === 400, `HTTP ${r.status}`);
  r = await call('POST', '/game/pass', H.token, { sessionId: hsid, teamId: lot1, amount: 50 });
  record('Pass with an amount attached', r.status === 400, `HTTP ${r.status}`);
  r = await call('POST', '/game/pass', H.token, { sessionId: hsid, teamId: lot1 });
  record('[functional] The round ends as soon as both sides have decided', r.status === 200 && r.data?.roundEnded && r.data.session.auction.activeTeamId !== lot1,
    `HTTP ${r.status} next lot=${r.data?.session?.auction?.activeTeamId}`);

  r = await call('GET', '/game/session', H.token);
  record("The computer's secret limit is never sent to the player", !/bot_max|maxBid/.test(JSON.stringify(r.data)),
    `highest bid visible: ${JSON.stringify(r.data?.session?.auction?.highBid)}`);
  const meResp = await call('GET', '/auth/me', H.token);
  record('Database driver details never reach responses', !/_metadata|password_hash/.test(JSON.stringify(r.data) + JSON.stringify(meResp.data)),
    'checked the game state and /auth/me');

  // Play the rest: raise by 1 up to base price + 3 (keeping 1 credit per empty slot), else pass.
  // The computer answers every raise straight away, or drops out.
  const bases = Object.fromEntries((await call('GET', '/game/ipl-data')).data.teams.map((t) => [t.id, t.basePrice]));
  let hState = r.data?.session;
  let sawLastChance = false;
  let computerAnswered = 0;
  let badAnswer = null;
  for (let i = 0; i < 200 && hState?.auction?.status === 'running'; i++) {
    const lot = hState.auction.activeTeamId;
    if (hState.auction.pass === 2) sawLastChance = true;
    const me = hState.players.find((p) => !p.isComputer);
    const high = hState.auction.highBid;
    const next = (high?.amount ?? 0) + 1;
    const limit = Math.min(bases[lot] + 3, me.credits - (5 - me.teams.length - 1));
    if (me.teams.length < 5 && next <= limit) {
      r = await call('POST', '/game/bid', H.token, { sessionId: hsid, teamId: lot, amount: next });
      const a = r.data?.session?.auction;
      const iWon = r.data?.session?.players?.find((p) => !p.isComputer)?.teams?.some((t) => t.teamId === lot);
      // Either the computer raised above us on the same team, or it dropped out and we won.
      if (a?.activeTeamId === lot && a.highBid?.userId === cpu.id && a.highBid.amount > next) computerAnswered++;
      else if (!(r.data?.roundEnded && iWon)) badAnswer = badAnswer || `lot ${lot}: bid ${next}, got ${JSON.stringify(a?.highBid)} roundEnded=${!!r.data?.roundEnded}`;
    } else {
      r = await call('POST', '/game/pass', H.token, { sessionId: hsid, teamId: lot });
    }
    hState = r.data?.session || (await call('GET', '/game/session', H.token)).data.session;
  }
  record('[functional] The computer answers every raise at once, or drops out and you win', !badAnswer,
    badAnswer || `computer raised back ${computerAnswered} time(s)`);
  const cpuEnd = hState.players.find((p) => p.isComputer);
  const meEnd = hState.players.find((p) => !p.isComputer);
  const owned = new Set([...cpuEnd.teams, ...meEnd.teams].map((t) => t.teamId));
  record('[functional] Computer auction finishes with valid squads and credits', hState.auction.status === 'completed'
    && cpuEnd.credits >= 0 && meEnd.credits >= 0 && cpuEnd.teams.length <= 5 && meEnd.teams.length <= 5
    && owned.size === cpuEnd.teams.length + meEnd.teams.length,
    `you ${meEnd.teams.length} teams/${meEnd.credits} cr, computer ${cpuEnd.teams.length} teams/${cpuEnd.credits} cr, last-chance round ${sawLastChance ? 'used' : 'not needed'}`);
  r = await call('POST', '/game/finalize-auction', H.token, { sessionId: hsid });
  record('[functional] Start the season against the computer', r.status === 200 && r.data?.session?.session?.status === 'active', `HTTP ${r.status}`);

  // When the computer owns both teams in a match, it picks a side by itself.
  const hm = (await call('GET', `/game/matches/${hsid}`, H.token)).data.matches;
  const cpuDoubles = hm.filter((m) => m.bothSameUser && m.team1Owner?.userId === cpuEnd.id && !m.processed);
  record('[functional] The computer picks a side when it owns both teams', cpuDoubles.every((m) => m.matchChoice?.chosenUserId === cpuEnd.id),
    `${cpuDoubles.length} such match(es), ${cpuDoubles.filter((m) => m.matchChoice).length} with a side picked`);
  r = await call('POST', '/game/session/leave', H.token);
  const hAfter = (await call('GET', '/game/session', H.token)).data.session;
  record('[functional] Leaving a computer game ends it', r.data?.left && hAfter === null, `left=${r.data?.left} session=${hAfter ? hAfter.session.status : 'none'}`);

  // --- Last-chance round for unsold teams ------------------------------------------
  // Both players pass on every team: each team should come up a second time, then the auction ends.
  const I = await register(`ivy_${tag}`);
  const J = await register(`jon_${tag}`);
  const isn = (await call('POST', '/game/session', I.token)).data.session.session;
  await call('POST', '/game/session/join', J.token, { inviteCode: isn.inviteCode });
  await call('POST', '/game/home-team', I.token, { sessionId: isn.id, teamId: 'csk' });
  await call('POST', '/game/home-team', J.token, { sessionId: isn.id, teamId: 'mi' });
  let iState = (await call('GET', '/game/session', I.token)).data.session;
  const lotsSeen = { 1: 0, 2: 0 };
  for (let i = 0; i < 20 && iState.auction?.status === 'running'; i++) {
    lotsSeen[iState.auction.pass] += 1;
    await call('POST', '/game/pass', I.token, { sessionId: isn.id, teamId: iState.auction.activeTeamId });
    r = await call('POST', '/game/pass', J.token, { sessionId: isn.id, teamId: iState.auction.activeTeamId });
    iState = r.data.session;
  }
  record('[functional] Teams nobody bid on come up once more, then the auction ends',
    lotsSeen[1] === 8 && lotsSeen[2] === 8 && iState.auction.status === 'completed',
    `first pass ${lotsSeen[1]} lots, last-chance pass ${lotsSeen[2]} lots, auction ${iState.auction.status}`);

  // --- Find an opponent (matchmaking) ---------------------------------------------
  r = await call('POST', '/game/matchmaking/join', null);
  record('Matchmaking without logging in', r.status === 401, `HTTP ${r.status}`);
  const K = await register(`kim_${tag}`);
  const L = await register(`lee_${tag}`);
  const M = await register(`mo_${tag}`);
  r = await call('POST', '/game/matchmaking/join', K.token, { userId: L.user.id });
  record('Matchmaking with extra fields (e.g. someone else\'s userId)', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  const kSock = (await connect(K.token)).socket;
  const kSaw = [];
  kSock.on('match-found', (d) => kSaw.push(d));
  const outsiderMatchEvents = [];
  if (scRes.ok) scRes.socket.on('match-found', (d) => outsiderMatchEvents.push(d));
  r = await call('POST', '/game/matchmaking/join', K.token);
  const kFirst = r.data?.status;
  r = await call('POST', '/game/matchmaking/join', K.token);
  record('[functional] First searcher waits; searching twice keeps one place', kFirst === 'searching' && r.data?.status === 'searching', `first=${kFirst} again=${r.data?.status}`);
  r = await call('POST', '/game/matchmaking/join', L.token);
  const mSession = r.data?.session;
  const msid = mSession?.session?.id;
  const ids = (mSession?.players || []).map((p) => p.id).sort();
  await sleep(500);
  const kStatus = await call('GET', '/game/matchmaking/status', K.token);
  record('[functional] Second searcher is matched with the first in one new game',
    r.data?.status === 'matched' && mSession.session.status === 'auction' && ids.join() === [K.user.id, L.user.id].sort().join()
      && kStatus.data?.status === 'matched' && kStatus.data.session.session.id === msid,
    `second=${r.data?.status}, players match=${ids.join() === [K.user.id, L.user.id].sort().join()}, first sees ${kStatus.data?.status}`);
  record('[functional] The waiting player is told instantly on their private channel', kSaw.length === 1 && kSaw[0].sessionId === msid,
    `received ${kSaw.length} match-found event(s)`);
  record('Other players never receive someone else\'s match-found', outsiderMatchEvents.length === 0, `outsider received ${outsiderMatchEvents.length}`);
  kSock.close();
  r = await call('POST', '/game/matchmaking/join', M.token);
  const mWaits = r.data?.status === 'searching';
  r = await call('GET', `/game/matches/${msid}`, M.token);
  record('A third searcher is not added to a matched game, and cannot read it', mWaits && r.status === 403, `third=${mWaits ? 'searching' : 'other'}, reads game: HTTP ${r.status}`);
  r = await call('POST', '/game/matchmaking/join', K.token);
  record('Searching while already in a game', r.status === 409, `HTTP ${r.status} ${r.data?.error || ''}`);
  await call('POST', '/game/matchmaking/leave', M.token);
  r = await call('GET', '/game/matchmaking/status', M.token);
  record('[functional] Stop searching takes you off the list', r.data?.status === 'idle' && r.data.searchingNow === 0, `status=${r.data?.status} searchingNow=${r.data?.searchingNow}`);
  await call('POST', '/game/session/leave', K.token);

  // --- Leaving a two-player season ----------------------------------------------
  r = await call('POST', '/game/session/leave', A.token);
  const aMatches = await call('GET', `/game/matches/${sid}`, A.token);
  const bView = (await call('GET', '/game/session', B.token)).data.session;
  const aSeen = bView?.players?.find((p) => p.id === A.user.id);
  record('A player who left a game can no longer read it', aMatches.status === 403, `HTTP ${aMatches.status}`);
  record('[functional] Leaving a season ends it only for the leaver', bView?.session?.id === sid && bView.session.status === 'active' && aSeen?.left === true && aSeen.teams.length > 0,
    `other player's game: ${bView?.session?.status}, leaver marked left=${aSeen?.left}, leaver's teams kept=${aSeen?.teams?.length}`);
  r = await call('GET', `/game/matches/${sid}`, B.token);
  record('[functional] The remaining player keeps scoring', r.status === 200 && r.data.results.length > 0, `HTTP ${r.status}, ${r.data?.results?.length} results`);

  // --- Guest accounts ("Try as guest") -------------------------------------------
  r = await call('POST', '/auth/guest', null, {});
  const G = r.data;
  const gLife = (G?.user?.expires_at || 0) - Math.floor(Date.now() / 1000);
  record('[functional] Try as guest creates a temporary guest account',
    r.status === 200 && G.user.role === 'guest' && /^guest_[0-9a-f]{6}$/.test(G.user.username) && gLife > 0,
    `HTTP ${r.status}, role=${G?.user?.role}, name=${G?.user?.username}, expires in ${gLife}s`);
  r = await call('GET', '/auth/me', G?.token);
  record('[functional] The guest token works until it expires', r.status === 200 && r.data.user.id === G.user.id, `HTTP ${r.status}`);
  r = await call('POST', '/auth/guest', null, { role: 'admin', username: 'guest_admin' });
  record('Guest sign-up accepts no fields (no chosen role or name)', r.status === 400, `HTTP ${r.status} ${r.data?.error || ''}`);
  r = await call('POST', '/auth/login', null, { username: G.user.username, password: '!' });
  record('A guest account cannot be logged into with a password', r.status === 401, `HTTP ${r.status}`);
  const reserved = [];
  for (const name of [`guest_${tag}`, `GUEST_${tag}`, `cpu_${tag}`]) {
    reserved.push((await call('POST', '/auth/register', null, { username: name, password: 'password123' })).status);
  }
  record('Nobody can register a guest_ or cpu_ name (any letter case)', reserved.every((st) => st === 400), `HTTP ${reserved.join(', ')}`);
  r = await call('GET', '/game/admin/matches', G.token);
  record('A guest cannot use admin routes', r.status === 403, `HTTP ${r.status}`);

  // Expiry: needs a short lifetime (server started with TEST_GUEST_SECONDS, only honoured with ALLOW_TEST_HELPER=true).
  if (gLife <= 30) {
    const H = await register(`host_${tag}`);
    const hosted = await call('POST', '/game/session', G.token);
    const gsid = hosted.data?.session?.session?.id;
    await call('POST', '/game/session/join', H.token, { inviteCode: hosted.data?.session?.session?.inviteCode });
    const hView = (await call('GET', '/game/session', H.token)).data?.session;
    const hSock = await connect(H.token);
    const hEvents = [];
    hSock.socket.on('state-update', (p) => hEvents.push(p?.event));
    await new Promise((resolve) => hSock.socket.emit('join-session', { sessionId: gsid }, resolve));
    // A token the attacker re-signed with a long expiry must still stop working when the account expires.
    const longToken = jwt.sign({ id: G.user.id, username: G.user.username }, SECRET, { algorithm: 'HS256', expiresIn: '7d' });
    await sleep((gLife + 3) * 1000);
    const expiredMe = await call('GET', '/auth/me', G.token);
    const longMe = await call('GET', '/auth/me', longToken);
    record('An expired guest account is refused, even with a long-lived token', expiredMe.status === 401 && longMe.status === 401,
      `own token HTTP ${expiredMe.status}, 7-day token HTTP ${longMe.status}`);
    const gSock = await connect(G.token);
    record('An expired guest cannot open a live connection', !gSock.ok, gSock.ok ? 'connected' : `refused: ${gSock.err}`);
    gSock.socket.close();
    const hAfter = (await call('GET', '/game/session', H.token)).data?.session;
    record('[functional] An expired guest\'s unfinished game is closed, and the other player is told',
      hView?.session?.id === gsid && !hAfter && hEvents.includes('session-ended'),
      `before: ${hView?.session?.status}, after: ${hAfter ? hAfter.session.status : 'no game'}, events: ${hEvents.join(', ') || 'none'}`);
    hSock.socket.close();
  } else {
    console.log('(skipped guest expiry checks: start the server with TEST_GUEST_SECONDS=4)');
  }

  // --- Rate limits (run last: they lock this IP out of logins for 15 minutes) ---
  const lim = await register(`lim_${tag}`);
  const login = (username, password, headers) => call('POST', '/auth/login', null, { username, password }, headers);
  let wrongTries = 0;
  for (let i = 0; i < 15; i++) {
    r = await login(lim.user.username, 'wrong-password');
    if (r.status === 429) break;
    wrongTries++;
  }
  record('Password guessing on one account is rate limited', r.status === 429 && wrongTries <= 10,
    `blocked after ${wrongTries} wrong passwords: HTTP ${r.status} ${r.data?.error || ''}`);
  r = await login(lim.user.username, 'password123');
  record('Correct password during a lockout still waits (no guessing oracle)', r.status === 429, `HTTP ${r.status}`);
  r = await login(lim.user.username, 'password123', { 'X-Forwarded-For': '203.0.113.7' });
  record('Faked X-Forwarded-For does not reset the limit', r.status === 429, `HTTP ${r.status}`);
  let okLogins = 0;
  for (let i = 0; i < 12; i++) if ((await login(A.user.username, 'password123')).status === 200) okLogins++;
  record('[functional] Other accounts log in normally; successful logins never count', okLogins === 12, `${okLogins}/12 logins OK`);

  let newAccounts = 0;
  for (let i = 0; i < 25; i++) {
    r = await call('POST', '/auth/register', null, { username: `reg${i}_${tag}`, password: 'password123' });
    if (r.status !== 200) break;
    newAccounts++;
  }
  record('Mass sign-up from one IP is rate limited', r.status === 429, `${newAccounts} more accounts, then HTTP ${r.status} ${r.data?.error || ''}`);

  let sprayTries = 0;
  for (let i = 0; i < 60; i++) {
    r = await login(`nobody${i}_${tag}`, 'wrong-password');
    if (r.status === 429) break;
    sprayTries++;
  }
  record('Guessing across many usernames from one IP is rate limited', r.status === 429, `blocked after ${sprayTries} more failures: HTTP ${r.status}`);

  let guests = 0;
  for (let i = 0; i < 15; i++) {
    r = await call('POST', '/auth/guest', null, {});
    if (r.status !== 200) break;
    guests++;
  }
  record('Creating guest accounts from one IP is rate limited', r.status === 429, `${guests} more guests, then HTTP ${r.status} ${r.data?.error || ''}`);

  // Outsider room membership, evaluated last so it covers every broadcast above.
  record('Outsider receives events from a room it is not in', outsiderEvents.length === 0,
    outsiderEvents.length ? `received: ${[...new Set(outsiderEvents)].join(', ')}` : 'received nothing');

  sa.close(); sb.close(); scRes.socket.close();
  const bad = results.filter((x) => !x.secure).length;
  console.log(`\n${results.length - bad}/${results.length} secure, ${bad} vulnerable`);
  process.exit(bad ? 1 : 0); // non-zero tells GitHub Actions that a check failed
})().catch((e) => { console.error('HARNESS ERROR', e); process.exit(2); });
