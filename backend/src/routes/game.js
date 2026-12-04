const express = require('express');
const crypto = require('crypto');
const { v4: uuidv4 } = require('uuid');
const db = require('../db/database');
const { authMiddleware, requireAdmin } = require('../middleware/auth');
const { IPL_TEAMS, MATCH_SCHEDULE, CURRENT_SEASON } = require('../db/iplData');
const { getEffectiveSchedule, getLiveDiagnostics } = require('../services/liveScores');
const computer = require('../services/computerPlayer');
const { createMatchmaker } = require('../services/matchmaking');
const { createRateLimiter } = require('../middleware/rateLimit');
const scoring = require('../services/scoring');

const router = express.Router();
const MAX_TEAMS = 5;
const STARTING_CREDITS = 100;
const ALLOW_TEST_HELPER = (process.env.ALLOW_TEST_HELPER || '').trim().toLowerCase() === 'true';
// Open bidding: a team comes up with 15 s to place the first bid, and every new bid leaves at
// least 10 s on the clock so the other player can answer it. Tests may shorten both with
// TEST_ROUND_SECONDS, but only when the test helper is on.
const TEST_ROUND_SECONDS = Number.parseInt(process.env.TEST_ROUND_SECONDS || '', 10);
const TEST_TIMING = ALLOW_TEST_HELPER && TEST_ROUND_SECONDS >= 1 && TEST_ROUND_SECONDS <= 20;
const AUCTION_OPEN_SECONDS = TEST_TIMING ? TEST_ROUND_SECONDS : 15;
const BID_EXTENSION_SECONDS = TEST_TIMING ? TEST_ROUND_SECONDS : 10;
// +1 for winning the toss is paid only when TOSS_POINTS=true. It stays off on the live site until
// the live feed is confirmed to report the toss reliably.
const TOSS_POINTS_ON = (process.env.TOSS_POINTS || '').trim().toLowerCase() === 'true';

// ---------------------------------------------------------------------------
// Input validation helpers. Every client value is untrusted.
// ---------------------------------------------------------------------------
const VALID_TEAM_IDS = new Set(IPL_TEAMS.map(t => t.id));
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const MATCH_ID_RE = /^[A-Za-z0-9:_-]{1,128}$/;
const INVITE_CODE_RE = /^[A-Z0-9]{1,12}$/;
const INVITE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';

const isUuid = (v) => typeof v === 'string' && UUID_RE.test(v);
const isMatchId = (v) => typeof v === 'string' && MATCH_ID_RE.test(v);
const isTeamId = (v) => typeof v === 'string' && VALID_TEAM_IDS.has(v);
const todayUtc = () => new Date().toISOString().slice(0, 10);

// Reject any body field the route does not expect (e.g. userId, winnerTeamId, role, credits).
function allowFields(allowed) {
  return (req, res, next) => {
    const body = req.body ?? {};
    if (typeof body !== 'object' || Array.isArray(body)) {
      return res.status(400).json({ error: 'Request body must be a JSON object' });
    }
    const unexpected = Object.keys(body).filter(k => !allowed.includes(k));
    if (unexpected.length) {
      return res.status(400).json({ error: `Unexpected field(s): ${unexpected.join(', ')}` });
    }
    next();
  };
}

// Authorization: the JWT user must be a player in this exact session.
// Non-members get 403 whether or not the session exists, so IDs can't be probed.
function requireSessionMember({ from = 'body', allowedStatuses = null } = {}) {
  return (req, res, next) => {
    const sessionId = from === 'params' ? req.params.sessionId : req.body?.sessionId;
    if (!isUuid(sessionId)) return res.status(400).json({ error: 'Invalid sessionId' });
    // A player who left a game is no longer a member of it.
    const row = db.prepare(`
      SELECT gs.* FROM session_players sp JOIN game_sessions gs ON gs.id = sp.session_id
      WHERE sp.session_id = ? AND sp.user_id = ? AND sp.left_at IS NULL
    `).get(sessionId, req.user.id);
    if (!row) return res.status(403).json({ error: 'Not a member of this session' });
    if (allowedStatuses && !allowedStatuses.includes(row.status)) {
      return res.status(409).json({ error: `Not allowed while the session is '${row.status}'` });
    }
    req.gameSession = row;
    next();
  };
}

// Server-originated realtime events. Call only after the DB write has committed.
function broadcast(req, sessionId, event, payload) {
  const io = req.app.get('io');
  if (io) io.to(`session:${sessionId}`).emit(event, payload);
}

const COMPUTER_NAME = 'Computer';

// The name players see. The computer's account has a random username; it's shown as "Computer".
function usernameOf(userId) {
  const u = db.prepare('SELECT username, role FROM users WHERE id = ?').get(userId);
  if (!u) return 'A player';
  return u.role === 'bot' ? COMPUTER_NAME : u.username;
}

// The computer opponent in this game, if there is one: { userId, difficulty }.
function sessionComputer(sessionId) {
  const row = db.prepare(`
    SELECT sp.user_id, gs.bot_difficulty FROM session_players sp
    JOIN users u ON u.id = sp.user_id JOIN game_sessions gs ON gs.id = sp.session_id
    WHERE sp.session_id = ? AND u.role = 'bot'
  `).get(sessionId);
  return row ? { userId: row.user_id, difficulty: row.bot_difficulty || 'normal' } : null;
}

function unownedTeams(sessionId) {
  const owned = new Set(db.prepare('SELECT team_id FROM team_ownerships WHERE session_id = ?').all(sessionId).map(r => r.team_id));
  return IPL_TEAMS.filter(t => !owned.has(t.id));
}

function teamShort(teamId) {
  return IPL_TEAMS.find(t => t.id === teamId)?.short || String(teamId).toUpperCase();
}

function teamCount(sessionId, userId) {
  return db.prepare('SELECT COUNT(*) AS c FROM team_ownerships WHERE session_id = ? AND user_id = ?').get(sessionId, userId).c;
}

// The only sources of match outcomes: the static seed / live provider (liveScores.js),
// then an admin-entered official result. Clients never supply outcomes.
// The stage and the toss come from the same trusted sources: the schedule or the live feed first,
// then an admin. A toss is saved the first time it's seen, because the feed only reports it
// while the match is on.
async function getTrustedSchedule() {
  const schedule = await getEffectiveSchedule();
  const official = new Map(db.prepare('SELECT * FROM official_results').all().map(r => [r.match_id, r]));
  const adminStage = new Map(db.prepare('SELECT match_id, stage FROM official_match_info').all().map(r => [r.match_id, r.stage]));
  const tosses = new Map(db.prepare('SELECT match_id, toss_winner FROM match_tosses').all().map(r => [r.match_id, r.toss_winner]));

  const newTosses = schedule.filter(m => m.tossWinner && !tosses.has(m.id) && (m.tossWinner === m.team1 || m.tossWinner === m.team2));
  if (newTosses.length) {
    const save = db.prepare('INSERT OR IGNORE INTO match_tosses (match_id, toss_winner, source) VALUES (?, ?, ?)');
    db.transaction(() => { for (const m of newTosses) save.run(m.id, m.tossWinner, m.source || 'feed'); })();
    for (const m of newTosses) tosses.set(m.id, m.tossWinner);
  }

  return schedule.map((m) => {
    const known = {
      ...m,
      stage: m.stage || adminStage.get(m.id) || 'league',
      tossWinner: tosses.get(m.id) || null,
    };
    if (extractOutcome(known)) return known;
    const o = official.get(m.id);
    if (!o) return known;
    return { ...known, result: o.is_draw ? { isDraw: true, method: 'admin' } : { winner: o.winner_team, method: 'admin' } };
  });
}

// The trusted schedule limited to one game's season (game_sessions.season), so a game never sees
// or scores another season's matches. Admin routes use the whole schedule.
async function getSessionSchedule(sessionId) {
  const schedule = await getTrustedSchedule();
  const season = db.prepare('SELECT season FROM game_sessions WHERE id = ?').get(sessionId)?.season;
  if (!season) return schedule;
  return schedule.filter(m => typeof m.date === 'string' && m.date.startsWith(season));
}

function getAuctionState(sessionId) {
  return db.prepare('SELECT * FROM auction_state WHERE session_id = ?').get(sessionId);
}

function upsertAuctionState(sessionId, data) {
  db.prepare(`
    INSERT INTO auction_state (session_id, current_team_index, active_team_id, round_ends_at, status, pass, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, strftime('%s','now'))
    ON CONFLICT(session_id) DO UPDATE SET
      current_team_index = excluded.current_team_index,
      active_team_id = excluded.active_team_id,
      round_ends_at = excluded.round_ends_at,
      status = excluded.status,
      pass = excluded.pass,
      updated_at = strftime('%s','now')
  `).run(
    sessionId,
    data.currentTeamIndex ?? 0,
    data.activeTeamId ?? null,
    data.roundEndsAt ?? null,
    data.status ?? 'pending',
    data.pass ?? 1
  );
}

function completeAuction(sessionId, pass) {
  upsertAuctionState(sessionId, { currentTeamIndex: IPL_TEAMS.length, activeTeamId: null, roundEndsAt: null, status: 'completed', pass });
}

// Open bidding. Everyone sees the highest bid. To take the lead you must bid more than it;
// each new bid leaves at least BID_EXTENSION_SECONDS on the clock so the others can answer.
// A pass drops you out of this team for good. The round ends when the clock runs out, or as
// soon as everyone except the highest bidder has passed.
//
// Bids are stored one row per player per team (their latest bid). A pass is stored as 0,
// which never wins.

function setBid(sessionId, teamId, userId, amount) {
  db.prepare('DELETE FROM bids WHERE session_id = ? AND team_id = ? AND user_id = ?').run(sessionId, teamId, userId);
  db.prepare('INSERT INTO bids (id, session_id, team_id, user_id, amount) VALUES (?, ?, ?, ?, ?)').run(uuidv4(), sessionId, teamId, userId, amount);
}

function bidOf(sessionId, teamId, userId) {
  return db.prepare('SELECT amount FROM bids WHERE session_id = ? AND team_id = ? AND user_id = ?').get(sessionId, teamId, userId)?.amount ?? null;
}

// The highest bid on a team: { userId, amount }, or null if nobody has bid.
function highBidFor(sessionId, teamId) {
  const row = db.prepare('SELECT user_id, amount FROM bids WHERE session_id = ? AND team_id = ? AND amount >= 1 ORDER BY amount DESC, created_at ASC LIMIT 1').get(sessionId, teamId);
  return row ? { userId: row.user_id, amount: row.amount } : null;
}

// Gives the other players time to answer a new bid.
function extendRound(sessionId) {
  const now = Math.floor(Date.now() / 1000);
  db.prepare('UPDATE auction_state SET round_ends_at = MAX(COALESCE(round_ends_at, 0), ?) WHERE session_id = ?').run(now + BID_EXTENSION_SECONDS, sessionId);
}

// Puts a team on the block. Against the computer, it decides (secretly) the most it will pay,
// then opens low or passes straight away, in the same transaction.
function openRound(sessionId, { teamId, teamIndex }, pass) {
  const now = Math.floor(Date.now() / 1000);
  upsertAuctionState(sessionId, {
    currentTeamIndex: teamIndex,
    activeTeamId: teamId,
    roundEndsAt: now + AUCTION_OPEN_SECONDS,
    status: 'running',
    pass,
  });

  const cpu = sessionComputer(sessionId);
  if (!cpu) return;
  const team = IPL_TEAMS.find(t => t.id === teamId);
  const { credits } = db.prepare('SELECT credits FROM session_players WHERE session_id = ? AND user_id = ?').get(sessionId, cpu.userId);
  // Teams that can still come up: every unsold team in the first pass (skipped ones get a
  // second chance), only the ones from here on in the second pass.
  const unsold = unownedTeams(sessionId);
  const teamsLeft = pass === 1 ? unsold.length : unsold.filter(t => IPL_TEAMS.indexOf(t) >= teamIndex).length;
  const maxBid = computer.decideBid({
    basePrice: team.basePrice,
    credits,
    openSlots: MAX_TEAMS - teamCount(sessionId, cpu.userId),
    teamsLeft,
    difficulty: cpu.difficulty,
  });
  db.prepare('UPDATE auction_state SET bot_max = ? WHERE session_id = ?').run(maxBid, sessionId);
  setBid(sessionId, teamId, cpu.userId, computer.openingBid({ basePrice: team.basePrice, maxBid }) ?? 0);
}

// After a player outbids the computer: it raises a little, or drops out once the price passes
// the most it will pay. Returns the computer's new bid, 0 if it dropped out, or null if it
// wasn't in this round.
function computerResponds(sessionId, teamId, highAmount) {
  const cpu = sessionComputer(sessionId);
  if (!cpu || bidOf(sessionId, teamId, cpu.userId) === 0) return null;
  if (teamCount(sessionId, cpu.userId) >= MAX_TEAMS) return null;
  const maxBid = getAuctionState(sessionId)?.bot_max ?? null;
  const raise = computer.counterBid({ highBid: highAmount, maxBid, difficulty: cpu.difficulty });
  setBid(sessionId, teamId, cpu.userId, raise ?? 0);
  if (raise) extendRound(sessionId);
  return raise ?? 0;
}

// The players who can still buy a team in this round.
function eligibleBidders(sessionId) {
  return db.prepare('SELECT user_id FROM session_players WHERE session_id = ? AND left_at IS NULL').all(sessionId)
    .map(r => r.user_id)
    .filter(id => teamCount(sessionId, id) < MAX_TEAMS);
}

// The round is settled when everyone who could still take the lead has passed.
function roundSettled(sessionId, teamId) {
  const high = highBidFor(sessionId, teamId);
  const challengers = eligibleBidders(sessionId).filter(id => id !== high?.userId);
  if (!high && challengers.length === 0) return false;
  return challengers.every(id => bidOf(sessionId, teamId, id) === 0);
}

function getNextAuctionTeam(sessionId, startIndex = 0) {
  const owned = new Set(
    db.prepare('SELECT team_id FROM team_ownerships WHERE session_id = ?').all(sessionId).map(r => r.team_id)
  );

  for (let i = Math.max(0, startIndex); i < IPL_TEAMS.length; i += 1) {
    const teamId = IPL_TEAMS[i].id;
    if (!owned.has(teamId)) return { teamId, teamIndex: i };
  }

  return null;
}

function bothPlayersHaveHomeTeams(sessionId) {
  const playerCount = db.prepare('SELECT COUNT(*) as c FROM session_players WHERE session_id = ?').get(sessionId)?.c || 0;
  if (playerCount < 2) return false;

  const homeCount = db.prepare('SELECT COUNT(DISTINCT user_id) as c FROM team_ownerships WHERE session_id = ? AND is_home_team = 1').get(sessionId)?.c || 0;
  return homeCount >= 2;
}

function startAuctionIfReady(sessionId) {
  if (!bothPlayersHaveHomeTeams(sessionId)) return;

  const existing = getAuctionState(sessionId);
  if (existing && (existing.status === 'running' || existing.status === 'completed')) return;

  const nextTeam = getNextAuctionTeam(sessionId, existing?.current_team_index ?? 0);
  if (!nextTeam) {
    completeAuction(sessionId, 1);
    return;
  }
  openRound(sessionId, nextTeam, 1);
}

// Once one player has a full squad, there is nothing left to bid for: every unsold team goes to
// the other player at its base price. Ten teams minus a full squad of five always leaves exactly
// enough teams to fill the other squad (teams skipped earlier with no bids are included).
// Credits never go below zero: a team the player can't fully afford costs whatever they have left.
// Must run inside the auction transaction. Returns the assigned teams, or null if nothing changed.
function concludeAuctionIfSquadFull(sessionId) {
  const players = db.prepare('SELECT user_id, credits FROM session_players WHERE session_id = ?').all(sessionId);
  if (players.length < 2) return null;
  if (!players.some(p => teamCount(sessionId, p.user_id) >= MAX_TEAMS)) return null;
  const other = players.find(p => teamCount(sessionId, p.user_id) < MAX_TEAMS);
  if (!other) return null;

  const owned = new Set(db.prepare('SELECT team_id FROM team_ownerships WHERE session_id = ?').all(sessionId).map(r => r.team_id));
  const openSlots = MAX_TEAMS - teamCount(sessionId, other.user_id);
  const remaining = IPL_TEAMS.filter(t => !owned.has(t.id)).slice(0, openSlots);

  let credits = other.credits ?? STARTING_CREDITS;
  const assigned = [];
  for (const team of remaining) {
    const price = Math.min(team.basePrice, Math.max(0, credits));
    credits -= price;
    db.prepare('INSERT INTO team_ownerships (id, session_id, user_id, team_id, price_paid, is_home_team, auto_assigned) VALUES (?, ?, ?, ?, ?, 0, 1)')
      .run(uuidv4(), sessionId, other.user_id, team.id, price);
    assigned.push({ teamId: team.id, price });
  }
  db.prepare('UPDATE session_players SET credits = ? WHERE session_id = ? AND user_id = ?').run(credits, sessionId, other.user_id);
  db.prepare('DELETE FROM bids WHERE session_id = ?').run(sessionId);
  completeAuction(sessionId, getAuctionState(sessionId)?.pass ?? 1);
  return { userId: other.user_id, assigned };
}

function resolveActiveAuctionRound(sessionId) {
  const state = getAuctionState(sessionId);
  if (!state || state.status !== 'running' || !state.active_team_id) return null;

  const teamId = state.active_team_id;
  const allBids = db.prepare('SELECT * FROM bids WHERE session_id = ? AND team_id = ? ORDER BY amount DESC, created_at ASC').all(sessionId, teamId);
  const teamAlreadyOwned = db.prepare('SELECT id FROM team_ownerships WHERE session_id = ? AND team_id = ?').get(sessionId, teamId);

  let winnerBid = null;
  if (!teamAlreadyOwned && allBids.length > 0) {
    // A 0 bid is a pass and never wins.
    const validBids = allBids.filter((bid) => {
      if (bid.amount < 1) return false;
      const player = db.prepare('SELECT credits FROM session_players WHERE session_id = ? AND user_id = ?').get(sessionId, bid.user_id);
      return player && player.credits >= bid.amount && teamCount(sessionId, bid.user_id) < MAX_TEAMS;
    });
    winnerBid = validBids.length > 0 ? validBids[0] : null;
  }

  if (winnerBid) {
    db.prepare('UPDATE session_players SET credits = credits - ? WHERE session_id = ? AND user_id = ?').run(winnerBid.amount, sessionId, winnerBid.user_id);
    db.prepare('INSERT INTO team_ownerships (id, session_id, user_id, team_id, price_paid, is_home_team) VALUES (?, ?, ?, ?, ?, 0)')
      .run(uuidv4(), sessionId, winnerBid.user_id, teamId, winnerBid.amount);
  }

  db.prepare('DELETE FROM bids WHERE session_id = ? AND team_id = ?').run(sessionId, teamId);

  const concluded = concludeAuctionIfSquadFull(sessionId);
  if (concluded) {
    return { teamId, winnerUserId: winnerBid?.user_id || null, amount: winnerBid?.amount || null, concluded };
  }

  const pass = state.pass ?? 1;
  const nextTeam = getNextAuctionTeam(sessionId, state.current_team_index + 1);
  if (nextTeam) {
    openRound(sessionId, nextTeam, pass);
  } else {
    // End of a pass. Teams nobody bid on get one last-chance pass while both squads have room.
    const firstUnsold = getNextAuctionTeam(sessionId, 0);
    if (pass === 1 && firstUnsold && eligibleBidders(sessionId).length >= 2) {
      openRound(sessionId, firstUnsold, 2);
    } else {
      completeAuction(sessionId, pass);
    }
  }

  return {
    teamId,
    winnerUserId: winnerBid?.user_id || null,
    amount: winnerBid?.amount || null,
  };
}

// Runs inside a transaction so a round is resolved (credits, ownership, next round) all-or-nothing.
const syncAuctionState = db.transaction(function syncAuctionStateTx(sessionId) {
  startAuctionIfReady(sessionId);

  let auction = getAuctionState(sessionId);
  let guard = 0;
  const now = Math.floor(Date.now() / 1000);

  // Two passes of up to 10 teams each.
  while (auction && auction.status === 'running' && auction.round_ends_at && auction.round_ends_at <= now && guard < IPL_TEAMS.length * 2) {
    resolveActiveAuctionRound(sessionId);
    auction = getAuctionState(sessionId);
    guard += 1;
  }
});

// The auction page polls every second. Most polls change nothing, so check with plain reads first
// and only open the (write) transaction when the auction should start or a round has run out.
// With Turso this keeps polls on the fast local copy instead of a network round trip each time.
function syncAuctionStateIfDue(sessionId) {
  const auction = getAuctionState(sessionId);
  const now = Math.floor(Date.now() / 1000);
  const roundOver = auction?.status === 'running' && auction.round_ends_at && auction.round_ends_at <= now;
  const mayStart = (!auction || auction.status === 'pending') && bothPlayersHaveHomeTeams(sessionId);
  if (roundOver || mayStart) syncAuctionState(sessionId);
}

// Helper: get full session state
function getSessionState(sessionId, userId) {
  const session = db.prepare('SELECT * FROM game_sessions WHERE id = ?').get(sessionId);
  if (!session) return null;

  // Scores come from this game only (session_players), never from other games.
  const players = db.prepare(`
    SELECT u.id, u.username, u.role, COALESCE(sp.credits, ?) as credits,
      sp.points, sp.wins, sp.losses, sp.draws, sp.matches_played, sp.left_at
    FROM session_players sp JOIN users u ON sp.user_id = u.id
    WHERE sp.session_id = ?
    ORDER BY sp.joined_at ASC
  `).all(STARTING_CREDITS, sessionId);

  const ownerships = db.prepare('SELECT * FROM team_ownerships WHERE session_id = ?').all(sessionId);
  const processedMatches = db.prepare('SELECT match_id FROM match_results WHERE session_id = ?').all(sessionId).map(r => r.match_id);

  const playersWithTeams = players.map(({ role, left_at: leftAt, ...p }) => {
    const teams = ownerships.filter(o => o.user_id === p.id).map(o => ({ teamId: o.team_id, pricePaid: o.price_paid, isHome: !!o.is_home_team, autoAssigned: !!o.auto_assigned }));
    return {
      ...p,
      username: role === 'bot' ? COMPUTER_NAME : p.username,
      isComputer: role === 'bot',
      left: !!leftAt,
      teams,
      homeTeam: teams.find(t => t.isHome)?.teamId || null,
    };
  });

  const auction = getAuctionState(sessionId);
  // Bidding is open: everyone sees the highest bid and who has passed on the team on the block.
  // The computer's limit (bot_max) is never included.
  const lotTeam = auction?.status === 'running' ? auction.active_team_id : null;
  const high = lotTeam ? highBidFor(sessionId, lotTeam) : null;
  const passedIds = lotTeam
    ? db.prepare('SELECT user_id FROM bids WHERE session_id = ? AND team_id = ? AND amount = 0').all(sessionId, lotTeam).map(r => r.user_id)
    : [];

  return {
    session: {
      id: session.id,
      status: session.status,
      inviteCode: session.invite_code,
      vsComputer: !!session.bot_difficulty,
      difficulty: session.bot_difficulty || null,
      rulesVersion: session.rules_version || 1,
      season: session.season || null,
    },
    players: playersWithTeams,
    processedMatchIds: processedMatches,
    auction: auction ? {
      status: auction.status,
      activeTeamId: auction.active_team_id,
      roundEndsAt: auction.round_ends_at,
      // Length of the current countdown, for the progress bar: the opening window, or the
      // time every new bid leaves on the clock.
      roundSeconds: high ? BID_EXTENSION_SECONDS : AUCTION_OPEN_SECONDS,
      openSeconds: AUCTION_OPEN_SECONDS,
      extensionSeconds: BID_EXTENSION_SECONDS,
      currentTeamIndex: auction.current_team_index,
      pass: auction.pass ?? 1,
      highBid: high ? { userId: high.userId, username: usernameOf(high.userId), amount: high.amount } : null,
      passed: passedIds,
    } : null,
  };
}

// winnerTeamId / isDraw must come from getTrustedSchedule(), never from a request.
// Wrapped in a transaction: points, stats and the result row commit together or not at all.
// Pays a bonus once: the (session, kind, ref) primary key makes a second payment a no-op.
// Must run inside a transaction. Returns true when the bonus was paid now.
function payBonus(sessionId, kind, ref, userId, points) {
  const paid = db.prepare(`
    INSERT OR IGNORE INTO session_bonuses (session_id, kind, ref, user_id, points) VALUES (?, ?, ?, ?, ?)
  `).run(sessionId, kind, ref, userId, points).changes;
  if (!paid) return false;
  db.prepare('UPDATE session_players SET points = points + ? WHERE session_id = ? AND user_id = ?').run(points, sessionId, userId);
  return true;
}

// The player who plays each side of a match in this game: the owner, or for a match where one
// player owns both teams, the chosen side and the opponent. null when it isn't settled yet.
function sidePlayers(sessionId, match) {
  const owners = new Map(db.prepare('SELECT team_id, user_id FROM team_ownerships WHERE session_id = ? AND team_id IN (?, ?)')
    .all(sessionId, match.team1, match.team2).map(r => [r.team_id, r.user_id]));
  const o1 = owners.get(match.team1);
  const o2 = owners.get(match.team2);
  if (!o1 || !o2) return null;
  if (o1 !== o2) return { [match.team1]: o1, [match.team2]: o2 };
  const choice = db.prepare('SELECT * FROM match_choices WHERE session_id = ? AND match_id = ?').get(sessionId, match.id);
  if (!choice) return null;
  const other = choice.chosen_team_id === match.team1 ? match.team2 : match.team1;
  return { [choice.chosen_team_id]: choice.chosen_user_id, [other]: choice.opponent_user_id };
}

const applyMatchResultToSession = db.transaction(function applyMatchResultTx({ sessionId, match, winnerTeamId, isDraw, actorUserId, strictChoice = true }) {
  const sessionRow = db.prepare('SELECT status, rules_version FROM game_sessions WHERE id = ?').get(sessionId);
  if (!sessionRow) return { ok: false, code: 'session-not-found', error: 'Session not found' };
  if (sessionRow.status !== 'active') return { ok: false, code: 'not-active', error: 'Season has not started for this session' };

  const already = db.prepare('SELECT id FROM match_results WHERE session_id = ? AND match_id = ?').get(sessionId, match.id);
  if (already) return { ok: false, code: 'already-processed', error: 'Match already processed' };

  if (!isDraw && winnerTeamId !== match.team1 && winnerTeamId !== match.team2) {
    return { ok: false, code: 'invalid-winner', error: 'Invalid winner team for this match' };
  }

  const owners = db.prepare('SELECT team_id, user_id FROM team_ownerships WHERE session_id = ? AND team_id IN (?, ?)')
    .all(sessionId, match.team1, match.team2);
  if (owners.length < 2) return { ok: false, code: 'owners-missing', error: 'Both teams must be owned by players' };

  const bothSameUser = owners[0].user_id === owners[1].user_id;
  const sides = sidePlayers(sessionId, match);
  if (!sides) {
    // Same owner, no side picked yet. Auto-processing waits for the choice.
    if (strictChoice) return { ok: false, code: 'choice-required', error: 'Choose a team first' };
    return { ok: false, code: 'skipped-choice-missing', error: 'Waiting for team choice' };
  }

  const rulesVersion = sessionRow.rules_version || 1;
  const points = scoring.matchPoints(match.stage, rulesVersion);
  const addResult = db.prepare(`
    UPDATE session_players SET points = points + ?, wins = wins + ?, losses = losses + ?, draws = draws + ?,
      matches_played = matches_played + 1
    WHERE session_id = ? AND user_id = ?
  `);

  // For a no-result, "winner" is just the first side; both get the same points.
  const winnerTeam = isDraw ? match.team1 : winnerTeamId;
  const loserTeam = winnerTeam === match.team1 ? match.team2 : match.team1;
  const winnerId = sides[winnerTeam];
  const loserId = sides[loserTeam];
  const pointsW = isDraw ? points.noResult : points.win;
  const pointsL = isDraw ? points.noResult : 0;
  addResult.run(pointsW, isDraw ? 0 : 1, 0, isDraw ? 1 : 0, sessionId, winnerId);
  addResult.run(pointsL, 0, isDraw ? 0 : 1, isDraw ? 1 : 0, sessionId, loserId);

  db.prepare(`
    INSERT INTO match_results (id, session_id, match_id, winner_team, loser_team, winner_user_id, loser_user_id, points_to_winner, points_to_loser, is_draw)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(uuidv4(), sessionId, match.id, winnerTeam, loserTeam, winnerId, loserId, pointsW, pointsL, isDraw ? 1 : 0);

  // Home team bonus: +1 when your home team wins for you. (In a match where you own both teams
  // and played the other side, your home team won for your opponent, so nobody gets it.)
  const bonuses = [];
  if (rulesVersion >= 2 && !isDraw) {
    const home = db.prepare('SELECT user_id FROM team_ownerships WHERE session_id = ? AND team_id = ? AND is_home_team = 1').get(sessionId, winnerTeam);
    if (home && home.user_id === winnerId && payBonus(sessionId, 'home-win', match.id, winnerId, scoring.HOME_WIN_BONUS)) {
      bonuses.push({ kind: 'home-win', userId: winnerId, teamId: winnerTeam, points: scoring.HOME_WIN_BONUS });
    }
  }

  return { ok: true, isDraw, matchId: match.id, stage: match.stage || 'league', winnerUserId: isDraw ? null : winnerId, winnerTeam, loserTeam, pointsW, bonuses, bothSameUser };
});

// Bonuses that don't come with a result, for a game on rules version 2:
//   - +3 once when your home team reaches the playoffs (it's in Qualifier 1 or the Eliminator);
//   - +1 for the toss, to whoever played the team that won it, once the match has been scored
//     (so the sides are settled). Only while TOSS_POINTS is on.
// Inputs come from getTrustedSchedule() only. Each bonus is paid once (session_bonuses key).
const applyGameBonuses = db.transaction(function applyGameBonusesTx(sessionId, effectiveSchedule) {
  const sessionRow = db.prepare('SELECT status, rules_version FROM game_sessions WHERE id = ?').get(sessionId);
  if (!sessionRow || sessionRow.status !== 'active' || (sessionRow.rules_version || 1) < 2) return [];
  const paid = [];

  const homeOwner = new Map(db.prepare('SELECT team_id, user_id FROM team_ownerships WHERE session_id = ? AND is_home_team = 1')
    .all(sessionId).map(r => [r.team_id, r.user_id]));
  for (const teamId of scoring.playoffTeams(effectiveSchedule)) {
    const userId = homeOwner.get(teamId);
    if (userId && payBonus(sessionId, 'home-playoffs', teamId, userId, scoring.HOME_PLAYOFF_BONUS)) {
      paid.push({ kind: 'home-playoffs', userId, teamId, points: scoring.HOME_PLAYOFF_BONUS });
    }
  }

  if (TOSS_POINTS_ON) {
    const scored = new Set(db.prepare('SELECT match_id FROM match_results WHERE session_id = ?').all(sessionId).map(r => r.match_id));
    const tossPaid = new Set(db.prepare("SELECT ref FROM session_bonuses WHERE session_id = ? AND kind = 'toss'").all(sessionId).map(r => r.ref));
    for (const match of effectiveSchedule) {
      if (!match.tossWinner || !scored.has(match.id) || tossPaid.has(match.id)) continue;
      const sides = sidePlayers(sessionId, match);
      const userId = sides?.[match.tossWinner];
      if (userId && payBonus(sessionId, 'toss', match.id, userId, scoring.TOSS_POINTS)) {
        paid.push({ kind: 'toss', userId, teamId: match.tossWinner, matchId: match.id, points: scoring.TOSS_POINTS });
      }
    }
  }
  return paid;
});

function extractOutcome(match) {
  const source = match.suggestedResult || match.result || null;
  if (!source) return null;
  if (source.isDraw) return { winnerTeamId: null, isDraw: true };
  if (source.winner) return { winnerTeamId: source.winner, isDraw: false };
  return null;
}

// When one player owns both teams in a match, that player picks the side they play.
// The computer, and a player who has left the game, can't pick, so it's done for them:
// the stronger team (the computer on Easy picks at random). It never looks at the result.
const fillAutomaticSideChoices = db.transaction(function fillChoicesTx(sessionId, effectiveSchedule) {
  const players = db.prepare(`
    SELECT sp.user_id, sp.left_at, u.role FROM session_players sp JOIN users u ON u.id = sp.user_id
    WHERE sp.session_id = ?
  `).all(sessionId);
  const automatic = players.filter(p => p.role === 'bot' || p.left_at);
  if (!automatic.length) return;

  const cpu = sessionComputer(sessionId);
  const ownerOf = new Map(db.prepare('SELECT team_id, user_id FROM team_ownerships WHERE session_id = ?').all(sessionId).map(r => [r.team_id, r.user_id]));
  const haveChoice = new Set(db.prepare('SELECT match_id FROM match_choices WHERE session_id = ?').all(sessionId).map(r => r.match_id));
  const processed = new Set(db.prepare('SELECT match_id FROM match_results WHERE session_id = ?').all(sessionId).map(r => r.match_id));
  const insert = db.prepare(`
    INSERT OR IGNORE INTO match_choices (session_id, match_id, chosen_team_id, chosen_user_id, opponent_user_id)
    VALUES (?, ?, ?, ?, ?)
  `);

  for (const match of effectiveSchedule) {
    if (haveChoice.has(match.id) || processed.has(match.id)) continue;
    const owner = ownerOf.get(match.team1);
    if (!owner || owner !== ownerOf.get(match.team2)) continue;
    const chooser = automatic.find(p => p.user_id === owner);
    const opponent = players.find(p => p.user_id !== owner);
    if (!chooser || !opponent) continue;
    const difficulty = chooser.role === 'bot' ? cpu?.difficulty : 'normal';
    const chosen = computer.pickSide({
      team1: IPL_TEAMS.find(t => t.id === match.team1),
      team2: IPL_TEAMS.find(t => t.id === match.team2),
      difficulty,
    });
    insert.run(sessionId, match.id, chosen, owner, opponent.user_id);
  }
});

const autoApplyFinishedMatches = db.transaction(function autoApplyTx({ sessionId, effectiveSchedule, actorUserId }) {
  const applied = [];

  for (const match of effectiveSchedule) {
    const outcome = extractOutcome(match);
    if (!outcome) continue;

    const result = applyMatchResultToSession({
      sessionId,
      match,
      winnerTeamId: outcome.winnerTeamId,
      isDraw: outcome.isDraw,
      actorUserId,
      strictChoice: false,
    });

    if (result.ok) applied.push(result);
  }

  return applied;
});

const seedTeamsForTesting = db.transaction(function seedTeamsForTestingTx(sessionId) {
  const state = getSessionState(sessionId, null);
  if (!state) return { ok: false, error: 'Session not found' };

  const players = db.prepare('SELECT user_id FROM session_players WHERE session_id = ? ORDER BY joined_at ASC').all(sessionId).map((row) => row.user_id);
  if (players.length < 2) return { ok: false, error: 'Need two players in the session' };

  const [playerA, playerB] = players;

  db.prepare('DELETE FROM bids WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM home_team_selections WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM team_ownerships WHERE session_id = ?').run(sessionId);
  db.prepare('DELETE FROM auction_state WHERE session_id = ?').run(sessionId);

  IPL_TEAMS.forEach((team, index) => {
    const ownerId = index % 2 === 0 ? playerA : playerB;
    const isHomeTeam = index === 0 || index === 1;
    db.prepare('INSERT INTO team_ownerships (id, session_id, user_id, team_id, price_paid, is_home_team) VALUES (?, ?, ?, ?, ?, ?)')
      .run(uuidv4(), sessionId, ownerId, team.id, team.basePrice || 0, isHomeTeam ? 1 : 0);
  });

  db.prepare("UPDATE game_sessions SET status = 'active' WHERE id = ?").run(sessionId);
  db.prepare('UPDATE session_players SET credits = ? WHERE session_id = ?').run(STARTING_CREDITS, sessionId);

  return { ok: true };
});

const ACTIVE_SESSION_SQL = `
  SELECT gs.* FROM game_sessions gs
  JOIN session_players sp ON gs.id = sp.session_id
  WHERE sp.user_id = ? AND gs.status != 'finished' AND sp.left_at IS NULL
  ORDER BY
    CASE gs.status
      WHEN 'active' THEN 0
      WHEN 'auction' THEN 1
      ELSE 2
    END ASC,
    (SELECT COUNT(*) FROM session_players sp2 WHERE sp2.session_id = gs.id) DESC,
    gs.created_at DESC
  LIMIT 1
`;

function newInviteCode() {
  for (let attempt = 0; attempt < 10; attempt += 1) {
    let code = '';
    for (let i = 0; i < 6; i += 1) code += INVITE_ALPHABET[crypto.randomInt(INVITE_ALPHABET.length)];
    if (!db.prepare('SELECT 1 FROM game_sessions WHERE invite_code = ?').get(code)) return code;
  }
  throw new Error('Could not allocate a unique invite code');
}

const createSessionTx = db.transaction((userId) => {
  const existingSession = db.prepare(ACTIVE_SESSION_SQL).get(userId);
  if (existingSession) return existingSession.id;

  const id = uuidv4();
  db.prepare('INSERT INTO game_sessions (id, status, invite_code, creator_id, rules_version, season) VALUES (?, ?, ?, ?, ?, ?)').run(id, 'waiting', newInviteCode(), userId, scoring.RULES_VERSION, CURRENT_SEASON);
  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(id, userId, STARTING_CREDITS);
  upsertAuctionState(id, { currentTeamIndex: 0, activeTeamId: null, roundEndsAt: null, status: 'pending' });
  return id;
});

// POST /api/game/session - create session
router.post('/session', authMiddleware, allowFields([]), (req, res) => {
  try {
    const sessionId = createSessionTx(req.user.id);
    matchmaker.leave(req.user.id);
    res.json({ session: getSessionState(sessionId, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// A game against the computer. The computer is a fresh account per game with role 'bot':
// it has no usable password (login also refuses the role), so nobody can act as it.
// Because it's an ordinary player row, every existing rule and membership check applies.
const createComputerSessionTx = db.transaction((userId, difficulty) => {
  const existingSession = db.prepare(ACTIVE_SESSION_SQL).get(userId);
  if (existingSession) return existingSession.id;

  const botId = uuidv4();
  const botName = `cpu_${crypto.randomBytes(8).toString('hex')}`;
  db.prepare("INSERT INTO users (id, username, password_hash, role) VALUES (?, ?, '!', 'bot')").run(botId, botName);

  const id = uuidv4();
  db.prepare('INSERT INTO game_sessions (id, status, invite_code, creator_id, bot_difficulty, rules_version, season) VALUES (?, ?, ?, ?, ?, ?, ?)')
    .run(id, 'auction', newInviteCode(), userId, difficulty, scoring.RULES_VERSION, CURRENT_SEASON);
  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(id, userId, STARTING_CREDITS);
  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(id, botId, STARTING_CREDITS);
  upsertAuctionState(id, { currentTeamIndex: 0, activeTeamId: null, roundEndsAt: null, status: 'pending' });
  return id;
});

// POST /api/game/session/computer - play the computer ({ difficulty: 'easy' | 'normal' | 'hard' })
router.post('/session/computer', authMiddleware, allowFields(['difficulty']), (req, res) => {
  try {
    const { difficulty } = req.body;
    if (!computer.DIFFICULTIES.includes(difficulty)) {
      return res.status(400).json({ error: `Difficulty must be one of: ${computer.DIFFICULTIES.join(', ')}` });
    }
    const sessionId = createComputerSessionTx(req.user.id, difficulty);
    matchmaker.leave(req.user.id);
    res.json({ session: getSessionState(sessionId, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const joinSessionTx = db.transaction((inviteCode, userId) => {
  const session = db.prepare("SELECT * FROM game_sessions WHERE invite_code = ? AND status = 'waiting'").get(inviteCode);
  if (!session) return { status: 404, error: 'Session not found or already full' };

  const alreadyIn = db.prepare('SELECT 1 FROM session_players WHERE session_id = ? AND user_id = ?').get(session.id, userId);
  if (alreadyIn) return { sessionId: session.id };

  const playerCount = db.prepare('SELECT COUNT(*) as c FROM session_players WHERE session_id = ?').get(session.id).c;
  if (playerCount >= 2) return { status: 400, error: 'Session already has 2 players' };

  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(session.id, userId, STARTING_CREDITS);
  db.prepare("UPDATE game_sessions SET status = 'auction' WHERE id = ? AND status = 'waiting'").run(session.id);
  upsertAuctionState(session.id, { currentTeamIndex: 0, activeTeamId: null, roundEndsAt: null, status: 'pending' });
  syncAuctionState(session.id);
  return { sessionId: session.id, joined: true };
});

// POST /api/game/session/join - join via invite code
router.post('/session/join', authMiddleware, allowFields(['inviteCode']), (req, res) => {
  try {
    const raw = req.body.inviteCode;
    const inviteCode = typeof raw === 'string' ? raw.trim().toUpperCase() : '';
    if (!INVITE_CODE_RE.test(inviteCode)) return res.status(400).json({ error: 'Invalid invite code' });

    const result = joinSessionTx(inviteCode, req.user.id);
    if (result.error) return res.status(result.status).json({ error: result.error });
    matchmaker.leave(req.user.id);
    if (result.joined) broadcast(req, result.sessionId, 'state-update', { event: 'player-joined-session' });
    res.json({ session: getSessionState(result.sessionId, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// ---------------------------------------------------------------------------
// Matchmaking: "Find an opponent" pairs two strangers (services/matchmaking.js).
// The browser only asks to start, check in or stop; the server alone decides who is paired.
// ---------------------------------------------------------------------------
const matchmaker = createMatchmaker();

// Creates the game for a matched pair, both players in, auction ready for home-team picks.
// One transaction; returns { sessionId }, or { busyUserId } if either is already in a game.
const createMatchedSessionTx = db.transaction((waitingUserId, newUserId) => {
  for (const userId of [waitingUserId, newUserId]) {
    if (db.prepare(ACTIVE_SESSION_SQL).get(userId)) return { busyUserId: userId };
  }
  const id = uuidv4();
  db.prepare('INSERT INTO game_sessions (id, status, invite_code, creator_id, rules_version, season) VALUES (?, ?, ?, ?, ?, ?)')
    .run(id, 'auction', newInviteCode(), waitingUserId, scoring.RULES_VERSION, CURRENT_SEASON);
  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(id, waitingUserId, STARTING_CREDITS);
  db.prepare('INSERT INTO session_players (session_id, user_id, credits) VALUES (?, ?, ?)').run(id, newUserId, STARTING_CREDITS);
  upsertAuctionState(id, { currentTeamIndex: 0, activeTeamId: null, roundEndsAt: null, status: 'pending' });
  return { sessionId: id };
});

// Rate limits per account: starting a search, and the 2-second check-ins.
const matchmakingJoinLimit = createRateLimiter({
  windowMs: 10 * 60 * 1000, max: 30, key: (req) => req.user.id,
  message: 'Too many searches.',
});
const matchmakingStatusLimit = createRateLimiter({
  windowMs: 60 * 1000, max: 120, key: (req) => req.user.id,
  message: 'Checking too often.',
});

// POST /api/game/matchmaking/join - start searching (or get matched straight away)
router.post('/matchmaking/join', authMiddleware, matchmakingJoinLimit, allowFields([]), (req, res) => {
  try {
    const userId = req.user.id;
    if (db.prepare(ACTIVE_SESSION_SQL).get(userId)) {
      return res.status(409).json({ error: "You're already in a game. Leave it first to find a new opponent." });
    }
    const result = matchmaker.join(userId, (waitingId, newId) => createMatchedSessionTx(waitingId, newId));
    if (result.status === 'busy') {
      return res.status(409).json({ error: "You're already in a game. Leave it first to find a new opponent." });
    }
    if (result.status === 'matched') {
      // Tell the waiting player straight away on their private live channel (joined by the server).
      req.app.get('io')?.to(`user:${result.opponentId}`).emit('match-found', { sessionId: result.sessionId });
      return res.json({ status: 'matched', session: getSessionState(result.sessionId, userId) });
    }
    res.json({ status: 'searching', waitingSeconds: 0 });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/game/matchmaking/status - the 2-second check-in while searching
router.get('/matchmaking/status', authMiddleware, matchmakingStatusLimit, (req, res) => {
  try {
    const userId = req.user.id;
    const game = db.prepare(ACTIVE_SESSION_SQL).get(userId);
    if (game) {
      matchmaker.leave(userId);
      return res.json({ status: 'matched', session: getSessionState(game.id, userId) });
    }
    const me = matchmaker.checkIn(userId);
    // Not searching: report how many players are waiting right now (a count only, no names), so the
    // lobby can say "1 player is looking for a game". Anyone waiting gets matched with the next
    // searcher at once, so a waiting player is always alone in the list.
    if (!me) return res.json({ status: 'idle', searchingNow: matchmaker.count() });
    res.json({ status: 'searching', waitingSeconds: Math.floor(me.waitingMs / 1000) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/matchmaking/leave - stop searching
router.post('/matchmaking/leave', authMiddleware, allowFields([]), (req, res) => {
  matchmaker.leave(req.user.id);
  res.json({ status: 'idle' });
});

// GET /api/game/session - get current session
router.get('/session', authMiddleware, (req, res) => {
  try {
    const sessionRow = db.prepare(ACTIVE_SESSION_SQL).get(req.user.id);
    if (!sessionRow) return res.json({ session: null });
    if (sessionRow.status === 'auction') syncAuctionStateIfDue(sessionRow.id);
    res.json({ session: getSessionState(sessionRow.id, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Leaving during a season ends the game only for you: your teams stay in play and the other
// player keeps scoring against them. Before the season starts (waiting / auction) there is
// nothing to keep, so the game ends for both. A game against the computer simply ends.
const leaveSessionTx = db.transaction((userId) => {
  const sessionRow = db.prepare(ACTIVE_SESSION_SQL).get(userId);
  if (!sessionRow) return null;

  const humansStaying = db.prepare(`
    SELECT COUNT(*) AS c FROM session_players sp JOIN users u ON u.id = sp.user_id
    WHERE sp.session_id = ? AND sp.user_id != ? AND sp.left_at IS NULL AND u.role != 'bot'
  `).get(sessionRow.id, userId).c;

  if (sessionRow.status === 'active' && humansStaying > 0) {
    db.prepare("UPDATE session_players SET left_at = strftime('%s','now') WHERE session_id = ? AND user_id = ?").run(sessionRow.id, userId);
    return { sessionId: sessionRow.id, ended: false };
  }

  db.prepare("UPDATE game_sessions SET status = 'finished' WHERE id = ?").run(sessionRow.id);
  db.prepare('DELETE FROM bids WHERE session_id = ?').run(sessionRow.id);
  db.prepare('DELETE FROM home_team_selections WHERE session_id = ?').run(sessionRow.id);
  db.prepare('DELETE FROM auction_state WHERE session_id = ?').run(sessionRow.id);
  return { sessionId: sessionRow.id, ended: true };
});

// POST /api/game/session/leave - leave current ongoing session
router.post('/session/leave', authMiddleware, allowFields([]), (req, res) => {
  try {
    const result = leaveSessionTx(req.user.id);
    if (!result) return res.json({ left: false, session: null });
    const { sessionId, ended } = result;
    const io = req.app.get('io');
    const room = `session:${sessionId}`;

    if (ended) {
      broadcast(req, sessionId, 'state-update', { event: 'session-ended' });
      io?.in(room).socketsLeave(room);
    } else {
      // Only the leaver's own connections stop receiving this game's events.
      broadcast(req, sessionId, 'state-update', { event: 'player-left', username: req.user.username });
      io?.in(room).fetchSockets().then((sockets) => {
        sockets.filter(s => s.data.user?.id === req.user.id).forEach(s => s.leave(room));
      }).catch(() => {});
    }
    res.json({ left: true, session: null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const selectHomeTeamTx = db.transaction((sessionId, userId, teamId) => {
  const state = getSessionState(sessionId, userId);
  const myPlayer = state.players.find(p => p.id === userId);
  if (!myPlayer) return { status: 403, error: 'Not in this session' };
  if (myPlayer.homeTeam) return { status: 400, error: 'You already selected a home team' };

  // First come, first served: a team the other player already took can't be picked.
  const alreadyOwned = state.players.some(p => p.teams.some(t => t.teamId === teamId));
  if (alreadyOwned) return { status: 400, error: 'Team already owned' };
  if (myPlayer.teams.length >= MAX_TEAMS) return { status: 400, error: 'Squad full' };

  db.prepare('INSERT INTO team_ownerships (id, session_id, user_id, team_id, price_paid, is_home_team) VALUES (?, ?, ?, ?, 0, 1)').run(uuidv4(), sessionId, userId, teamId);

  // The computer picks its free home team straight after you.
  let computerPick = null;
  const cpu = sessionComputer(sessionId);
  if (cpu && !state.players.find(p => p.id === cpu.userId)?.homeTeam) {
    computerPick = computer.pickHomeTeam({ available: unownedTeams(sessionId), difficulty: cpu.difficulty });
    if (computerPick) {
      db.prepare('INSERT INTO team_ownerships (id, session_id, user_id, team_id, price_paid, is_home_team) VALUES (?, ?, ?, ?, 0, 1)').run(uuidv4(), sessionId, cpu.userId, computerPick);
    }
  }

  syncAuctionState(sessionId);
  return { computerPick };
});

// POST /api/game/home-team - select home team (free)
router.post('/home-team', authMiddleware, requireSessionMember({ allowedStatuses: ['waiting', 'auction'] }), allowFields(['sessionId', 'teamId']), (req, res) => {
  try {
    const { sessionId, teamId } = req.body;
    if (!isTeamId(teamId)) return res.status(400).json({ error: 'Invalid teamId' });

    const result = selectHomeTeamTx(sessionId, req.user.id, teamId);
    if (result.error) return res.status(result.status).json({ error: result.error });

    const { username } = req.user;
    broadcast(req, sessionId, 'auction-update', {
      type: 'home-team-selected',
      teamId, userId: req.user.id, username,
      message: `${username} picked ${teamShort(teamId)} as their free home team`,
    });
    if (result.computerPick) {
      broadcast(req, sessionId, 'auction-update', {
        type: 'home-team-selected',
        teamId: result.computerPick, username: COMPUTER_NAME,
        message: `${COMPUTER_NAME} picked ${teamShort(result.computerPick)} as its free home team`,
      });
    }
    res.json({ session: getSessionState(sessionId, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// Checks shared by bids and passes. Returns { auction } or an error.
function checkLotAction(sessionId, userId, teamId) {
  if (!bothPlayersHaveHomeTeams(sessionId)) {
    return { status: 400, error: 'Both players must choose home teams before auction starts' };
  }
  syncAuctionState(sessionId);
  const auction = getAuctionState(sessionId);
  if (!auction || auction.status !== 'running' || !auction.active_team_id) {
    return { status: 400, error: 'No active auction round', includeSession: true };
  }
  if (teamId !== auction.active_team_id) {
    return { status: 400, error: 'This team is not active for bidding right now' };
  }
  const now = Math.floor(Date.now() / 1000);
  if (auction.round_ends_at && now >= auction.round_ends_at) {
    return { status: 400, error: 'Round ended. Next team is active now.', includeSession: true };
  }
  if (teamCount(sessionId, userId) >= MAX_TEAMS) {
    return { status: 400, error: `Squad full (max ${MAX_TEAMS} teams)` };
  }
  if (bidOf(sessionId, teamId, userId) === 0) {
    return { status: 400, error: 'You passed on this team' };
  }
  return { auction };
}

// Ends the round now if everyone but the highest bidder has passed.
function settleIfDone(sessionId, teamId) {
  if (!roundSettled(sessionId, teamId)) return null;
  const resolved = resolveActiveAuctionRound(sessionId);
  return { teamId, winnerUserId: resolved?.winnerUserId || null, amount: resolved?.amount || null };
}

const placeBidTx = db.transaction((sessionId, userId, teamId, amount) => {
  const playerBalance = db.prepare('SELECT credits FROM session_players WHERE session_id = ? AND user_id = ?').get(sessionId, userId);
  if (!playerBalance) return { status: 403, error: 'Not in this session' };
  if (playerBalance.credits < amount) return { status: 400, error: `You only have ${playerBalance.credits} credits` };

  const check = checkLotAction(sessionId, userId, teamId);
  if (check.error) return check;

  const high = highBidFor(sessionId, teamId);
  if (high?.userId === userId) return { status: 400, error: 'You already have the highest bid' };
  if (high && amount <= high.amount) return { status: 400, error: `Bid more than ${high.amount} to take the lead`, includeSession: true };

  setBid(sessionId, teamId, userId, amount);
  extendRound(sessionId);
  const computerBid = computerResponds(sessionId, teamId, amount);
  const roundEnded = settleIfDone(sessionId, teamId);
  return { body: { accepted: true, roundEnded }, computerBid };
});

const passTx = db.transaction((sessionId, userId, teamId) => {
  if (!db.prepare('SELECT 1 FROM session_players WHERE session_id = ? AND user_id = ?').get(sessionId, userId)) {
    return { status: 403, error: 'Not in this session' };
  }
  const check = checkLotAction(sessionId, userId, teamId);
  if (check.error) return check;
  if (highBidFor(sessionId, teamId)?.userId === userId) {
    return { status: 400, error: "You have the highest bid. You can't pass now" };
  }
  setBid(sessionId, teamId, userId, 0);
  return { body: { accepted: true, roundEnded: settleIfDone(sessionId, teamId) } };
});

// Broadcasts after the transaction has committed. Bids are public, so the amount is included.
function sendLotResult(req, res, sessionId, teamId, result, { amount = null } = {}) {
  if (result.error) {
    const body = { error: result.error };
    if (result.includeSession) body.session = getSessionState(sessionId, req.user.id);
    return res.status(result.status).json(body);
  }
  const { username } = req.user;
  broadcast(req, sessionId, 'auction-update', amount
    ? { type: 'bid-placed', teamId, userId: req.user.id, username, amount, message: `${username} bid ${amount} for ${teamShort(teamId)}` }
    : { type: 'passed', teamId, userId: req.user.id, username, message: `${username} passed on ${teamShort(teamId)}` });
  if (result.computerBid) {
    broadcast(req, sessionId, 'auction-update', {
      type: 'bid-placed', teamId, username: COMPUTER_NAME, amount: result.computerBid,
      message: `${COMPUTER_NAME} raised to ${result.computerBid} for ${teamShort(teamId)}`,
    });
  } else if (result.computerBid === 0) {
    broadcast(req, sessionId, 'auction-update', {
      type: 'passed', teamId, username: COMPUTER_NAME,
      message: `${COMPUTER_NAME} dropped out of ${teamShort(teamId)}`,
    });
  }
  return res.json({ session: getSessionState(sessionId, req.user.id), ...result.body });
}

// POST /api/game/bid - bid on the team on the block; must beat the highest bid
router.post('/bid', authMiddleware, requireSessionMember({ allowedStatuses: ['auction'] }), allowFields(['sessionId', 'teamId', 'amount']), (req, res) => {
  try {
    const { sessionId, teamId, amount } = req.body;
    if (!isTeamId(teamId)) return res.status(400).json({ error: 'Invalid teamId' });
    if (!Number.isInteger(amount) || amount < 1 || amount > STARTING_CREDITS) {
      return res.status(400).json({ error: `Bid must be a whole number between 1 and ${STARTING_CREDITS} cr` });
    }
    return sendLotResult(req, res, sessionId, teamId, placeBidTx(sessionId, req.user.id, teamId, amount), { amount });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/pass - drop out of the team on the block (stored as a 0 bid, which never wins)
router.post('/pass', authMiddleware, requireSessionMember({ allowedStatuses: ['auction'] }), allowFields(['sessionId', 'teamId']), (req, res) => {
  try {
    const { sessionId, teamId } = req.body;
    if (!isTeamId(teamId)) return res.status(400).json({ error: 'Invalid teamId' });
    return sendLotResult(req, res, sessionId, teamId, passTx(sessionId, req.user.id, teamId));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/buy-team - buy a team outright
router.post('/buy-team', authMiddleware, (req, res) => {
  res.status(400).json({ error: 'Direct buy is disabled. Use the active 20-second bid round.' });
});

const finalizeAuctionTx = db.transaction((sessionId) => {
  syncAuctionState(sessionId);
  const auction = getAuctionState(sessionId);
  if (!auction || auction.status !== 'completed') {
    return { status: 400, error: 'Auction is still running. Complete all team rounds first.' };
  }
  const changed = db.prepare("UPDATE game_sessions SET status = 'active', started_at = strftime('%s','now') WHERE id = ? AND status = 'auction'").run(sessionId).changes;
  if (!changed) return { status: 409, error: 'Season already started' };
  return {};
});

// POST /api/game/finalize-auction
router.post('/finalize-auction', authMiddleware, requireSessionMember({ allowedStatuses: ['auction'] }), allowFields(['sessionId']), (req, res) => {
  try {
    const { sessionId } = req.body;
    const result = finalizeAuctionTx(sessionId);
    if (result.error) return res.status(result.status).json({ error: result.error });
    broadcast(req, sessionId, 'state-update', { event: 'season-started' });
    res.json({ session: getSessionState(sessionId, req.user.id) });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

function requireTestHelper(req, res, next) {
  if (!ALLOW_TEST_HELPER) return res.status(403).json({ error: 'Test helper disabled' });
  next();
}

// POST /api/game/debug/seed-session - test-only helper to skip bidding and jump to active play
router.post('/debug/seed-session', authMiddleware, requireTestHelper, requireSessionMember(), allowFields(['sessionId']), (req, res) => {
  try {
    const { sessionId } = req.body;
    const result = seedTeamsForTesting(sessionId);
    if (!result.ok) return res.status(400).json({ error: result.error });
    broadcast(req, sessionId, 'state-update', { event: 'session-seeded' });
    return res.json({ session: getSessionState(sessionId, req.user.id), seeded: true });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const STAGE_LABEL = { qualifier1: 'Qualifier 1', eliminator: 'Eliminator', qualifier2: 'Qualifier 2', final: 'The final' };
const plural = (n) => `${n} point${n === 1 ? '' : 's'}`;

function bonusMessage(b) {
  const name = usernameOf(b.userId);
  if (b.kind === 'home-playoffs') return `${teamShort(b.teamId)} made the playoffs: ${name} gets ${plural(b.points)} for their home team`;
  if (b.kind === 'home-win') return `${name} gets ${plural(b.points)} more: ${teamShort(b.teamId)} is their home team`;
  return `${teamShort(b.teamId)} won the toss: ${name} gets ${plural(b.points)}`;
}

// Called after the write has committed. One message per result and per bonus.
function announceAppliedResults(req, sessionId, applied, bonuses = []) {
  for (const r of applied) {
    const stage = STAGE_LABEL[r.stage] ? `${STAGE_LABEL[r.stage]}: ` : '';
    const message = r.isDraw
      ? `${stage}${teamShort(r.winnerTeam)} v ${teamShort(r.loserTeam)} ended without a result: ${plural(r.pointsW)} each`
      : `${stage}${teamShort(r.winnerTeam)} won: ${usernameOf(r.winnerUserId)} gets ${plural(r.pointsW)}`;
    broadcast(req, sessionId, 'match-result', {
      matchId: r.matchId,
      winnerName: r.isDraw ? null : usernameOf(r.winnerUserId),
      points: r.pointsW,
      message,
    });
    for (const b of r.bonuses || []) broadcast(req, sessionId, 'match-result', { matchId: r.matchId, points: b.points, message: bonusMessage(b) });
  }
  for (const b of bonuses) broadcast(req, sessionId, 'match-result', { matchId: b.matchId || null, points: b.points, message: bonusMessage(b) });
}

// GET /api/game/matches/:sessionId
router.get('/matches/:sessionId', authMiddleware, requireSessionMember({ from: 'params' }), async (req, res) => {
  try {
    const { sessionId } = req.params;
    const effectiveSchedule = await getSessionSchedule(sessionId);

    // Results are applied only once the season is active, and only from trusted sources.
    let applied = [];
    if (req.gameSession.status === 'active') {
      fillAutomaticSideChoices(sessionId, effectiveSchedule);
      applied = autoApplyFinishedMatches({ sessionId, effectiveSchedule, actorUserId: req.user.id });
      const bonuses = applyGameBonuses(sessionId, effectiveSchedule);
      announceAppliedResults(req, sessionId, applied, bonuses);
    }

    const state = getSessionState(sessionId, req.user.id);
    if (!state) return res.status(404).json({ error: 'Session not found' });

    const matchResultsDb = db.prepare('SELECT * FROM match_results WHERE session_id = ?').all(sessionId);
    const resultByMatchId = new Map(matchResultsDb.map(r => [r.match_id, r]));
    const matchChoicesDb = db.prepare('SELECT * FROM match_choices WHERE session_id = ?').all(sessionId);
    const choiceByMatchId = new Map(matchChoicesDb.map(r => [r.match_id, r]));
    const allOwnedTeams = state.players.flatMap(p => p.teams.map(t => ({ teamId: t.teamId, userId: p.id, username: p.username })));
    const bonusRows = db.prepare('SELECT kind, ref, user_id, points FROM session_bonuses WHERE session_id = ?').all(sessionId);

    // Points each player got from one match: the result plus that match's toss and home-win bonuses.
    const pointsByMatch = new Map();
    const addPoints = (matchId, userId, n) => {
      if (!userId || !n) return;
      const row = pointsByMatch.get(matchId) || {};
      row[userId] = (row[userId] || 0) + n;
      pointsByMatch.set(matchId, row);
    };
    for (const r of matchResultsDb) {
      addPoints(r.match_id, r.winner_user_id, r.points_to_winner);
      addPoints(r.match_id, r.loser_user_id, r.points_to_loser);
    }
    for (const b of bonusRows) if (b.kind !== 'home-playoffs') addPoints(b.ref, b.user_id, b.points);

    const enrichedMatches = effectiveSchedule.map((m) => {
      const t1Owner = allOwnedTeams.find(o => o.teamId === m.team1);
      const t2Owner = allOwnedTeams.find(o => o.teamId === m.team2);
      const processedResult = resultByMatchId.get(m.id) || null;
      const choice = choiceByMatchId.get(m.id) || null;

      return {
        ...m,
        result: processedResult ? { winner: processedResult.winner_team, isDraw: !!processedResult.is_draw } : null,
        suggestedResult: !processedResult ? (m.suggestedResult || m.result || null) : null,
        team1Owner: t1Owner || null,
        team2Owner: t2Owner || null,
        isContest: t1Owner && t2Owner && t1Owner.userId !== t2Owner.userId,
        bothSameUser: t1Owner && t2Owner && t1Owner.userId === t2Owner.userId,
        matchChoice: choice ? {
          chosenTeamId: choice.chosen_team_id,
          chosenUserId: choice.chosen_user_id,
          opponentUserId: choice.opponent_user_id,
        } : null,
        processed: !!processedResult,
        points: processedResult ? (pointsByMatch.get(m.id) || {}) : null,
        homeWinFor: bonusRows.find(b => b.kind === 'home-win' && b.ref === m.id)?.user_id || null,
        tossFor: bonusRows.find(b => b.kind === 'toss' && b.ref === m.id)?.user_id || null,
      };
    });

    res.json({
      matches: enrichedMatches,
      results: matchResultsDb,
      // Every bonus in this game, so the score adds up: per-match ones are also in matches[].points.
      bonuses: bonusRows.map(b => ({ kind: b.kind, ref: b.ref, userId: b.user_id, points: b.points })),
      rules: {
        version: req.gameSession.rules_version || 1,
        tossPoints: TOSS_POINTS_ON && (req.gameSession.rules_version || 1) >= 2,
      },
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

const matchChoiceTx = db.transaction((sessionId, userId, match, chosenTeamId) => {
  const state = getSessionState(sessionId, userId);
  if (db.prepare('SELECT 1 FROM match_results WHERE session_id = ? AND match_id = ?').get(sessionId, match.id)) {
    return { status: 409, error: 'Match already processed' };
  }

  const allOwnedTeams = state.players.flatMap(p => p.teams.map(t => ({ teamId: t.teamId, userId: p.id })));
  const t1Owner = allOwnedTeams.find(o => o.teamId === match.team1);
  const t2Owner = allOwnedTeams.find(o => o.teamId === match.team2);

  if (!t1Owner || !t2Owner) return { status: 400, error: 'Both teams must be owned before choosing a side' };
  if (t1Owner.userId !== t2Owner.userId) return { status: 400, error: 'This match is already a normal contest' };
  if (t1Owner.userId !== userId) return { status: 403, error: 'Only the team owner can choose a side' };

  const opponent = state.players.find(p => p.id !== userId);
  if (!opponent) return { status: 400, error: 'Opponent player not found' };

  db.prepare(`
    INSERT INTO match_choices (session_id, match_id, chosen_team_id, chosen_user_id, opponent_user_id)
    VALUES (?, ?, ?, ?, ?)
    ON CONFLICT(session_id, match_id) DO UPDATE SET
      chosen_team_id = excluded.chosen_team_id,
      chosen_user_id = excluded.chosen_user_id,
      opponent_user_id = excluded.opponent_user_id,
      updated_at = strftime('%s','now')
  `).run(sessionId, match.id, chosenTeamId, userId, opponent.id);

  return { choice: { matchId: match.id, chosenTeamId, chosenUserId: userId, opponentUserId: opponent.id } };
});

// POST /api/game/match-choice
router.post('/match-choice', authMiddleware, requireSessionMember({ allowedStatuses: ['active'] }), allowFields(['sessionId', 'matchId', 'chosenTeamId']), async (req, res) => {
  try {
    const { sessionId, matchId, chosenTeamId } = req.body;
    if (!isMatchId(matchId)) return res.status(400).json({ error: 'Invalid matchId' });
    if (!isTeamId(chosenTeamId)) return res.status(400).json({ error: 'Invalid team choice' });

    const effectiveSchedule = await getSessionSchedule(sessionId);
    const match = effectiveSchedule.find(m => m.id === matchId);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (chosenTeamId !== match.team1 && chosenTeamId !== match.team2) {
      return res.status(400).json({ error: 'Invalid team choice' });
    }
    // Sides lock before the match: otherwise the owner could wait for the result and pick the winner.
    if (extractOutcome(match)) return res.status(409).json({ error: 'Result already known; sides are locked' });
    if (!match.date || match.date <= todayUtc()) {
      return res.status(409).json({ error: 'Sides lock at the start of match day (UTC)' });
    }

    const result = matchChoiceTx(sessionId, req.user.id, match, chosenTeamId);
    if (result.error) return res.status(result.status).json({ error: result.error });

    broadcast(req, sessionId, 'state-update', { event: 'match-choice', matchId });
    res.json({ session: getSessionState(sessionId, req.user.id), choice: result.choice });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/process-match - apply the OFFICIAL result of a match to this session.
// The winner is never taken from the request; it comes from getTrustedSchedule().
router.post('/process-match', authMiddleware, requireSessionMember({ allowedStatuses: ['active'] }), allowFields(['sessionId', 'matchId']), async (req, res) => {
  try {
    const { sessionId, matchId } = req.body;
    if (!isMatchId(matchId)) return res.status(400).json({ error: 'Invalid matchId' });

    const effectiveSchedule = await getSessionSchedule(sessionId);
    const match = effectiveSchedule.find(m => m.id === matchId);
    if (!match) return res.status(404).json({ error: 'Match not found' });

    const outcome = extractOutcome(match);
    if (!outcome) return res.status(409).json({ error: 'No official result for this match yet' });

    const result = applyMatchResultToSession({
      sessionId,
      match,
      winnerTeamId: outcome.winnerTeamId,
      isDraw: outcome.isDraw,
      actorUserId: req.user.id,
      strictChoice: true,
    });

    if (!result.ok) {
      if (result.code === 'session-not-found') return res.status(404).json({ error: result.error });
      if (result.code === 'already-processed' || result.code === 'not-active') return res.status(409).json({ error: result.error });
      return res.status(400).json({ error: result.error });
    }

    const bonuses = applyGameBonuses(sessionId, effectiveSchedule);
    announceAppliedResults(req, sessionId, [result], bonuses);
    res.json({
      session: getSessionState(sessionId, req.user.id),
      message: outcome.isDraw ? `No result: ${plural(result.pointsW)} each.` : `Match scored: the winner gets ${plural(result.pointsW)}.`,
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/game/admin/matches - read-only overview for the admin page. No session needed:
// official results are global, so the admin does not have to be playing a game.
router.get('/admin/matches', authMiddleware, requireAdmin, async (req, res) => {
  try {
    const today = todayUtc();
    const trusted = await getTrustedSchedule();
    // Where each stage and toss came from, so the admin can see what still needs entering.
    const raw = await getEffectiveSchedule();
    const sourceStage = new Set(raw.filter(m => m.stage).map(m => m.id));
    const stageSource = new Set(db.prepare('SELECT match_id FROM official_match_info').all().map(r => r.match_id));
    const tossSource = new Map(db.prepare('SELECT match_id, source FROM match_tosses').all().map(r => [r.match_id, r.source]));
    const entered = new Map(db.prepare(`
      SELECT o.match_id, o.set_at, u.username AS set_by_name
      FROM official_results o LEFT JOIN users u ON u.id = o.set_by
    `).all().map(r => [r.match_id, r]));

    const matches = trusted.map((m) => {
      const outcome = extractOutcome(m);
      let source = null;
      if (outcome) {
        if (m.result?.method === 'admin') source = 'admin';
        else if (m.result) source = 'schedule';
        else source = 'live-feed';
      }
      const status = outcome ? 'decided' : (m.date && m.date <= today ? 'needs-result' : 'upcoming');
      const adminEntry = source === 'admin' ? entered.get(m.id) : null;
      return {
        id: m.id,
        team1: m.team1,
        team2: m.team2,
        date: m.date,
        venue: m.venue,
        status,
        outcome,
        source,
        liveStatus: m.liveStatus || null,
        enteredBy: adminEntry?.set_by_name || null,
        enteredAt: adminEntry?.set_at || null,
        stage: m.stage,
        stageSource: stageSource.has(m.id) ? 'admin' : (m.stage === 'league' && !sourceStage.has(m.id) ? 'default' : 'schedule'),
        tossWinner: m.tossWinner,
        tossSource: tossSource.get(m.id) || null,
      };
    });

    // clientIp lets the admin check that rate limits see real client IPs behind Render's proxy.
    // backup: null when there is no Turso backup (the data is wiped on restart).
    res.json({ today, matches, live: getLiveDiagnostics(), tossPoints: TOSS_POINTS_ON, clientIp: req.ip || null, backup: db.backup ? db.backup.status() : null });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/admin/match-result - admin enters an official result when no trusted source has one.
// Role is checked server-side from the DB (requireAdmin). Existing results cannot be overwritten.
router.post('/admin/match-result', authMiddleware, requireAdmin, allowFields(['matchId', 'winnerTeamId', 'isDraw']), async (req, res) => {
  try {
    const { matchId, winnerTeamId, isDraw } = req.body;
    if (!isMatchId(matchId)) return res.status(400).json({ error: 'Invalid matchId' });
    if (isDraw !== undefined && typeof isDraw !== 'boolean') return res.status(400).json({ error: 'isDraw must be a boolean' });
    const draw = isDraw === true;
    if (draw && winnerTeamId != null) return res.status(400).json({ error: 'A draw has no winner' });

    const effectiveSchedule = await getTrustedSchedule();
    const match = effectiveSchedule.find(m => m.id === matchId);
    if (!match) return res.status(404).json({ error: 'Match not found' });
    if (!draw && winnerTeamId !== match.team1 && winnerTeamId !== match.team2) {
      return res.status(400).json({ error: 'Winner must be one of the two teams in this match' });
    }
    if (!match.date || match.date > todayUtc()) return res.status(409).json({ error: 'Match has not been played yet' });
    if (extractOutcome(match)) return res.status(409).json({ error: 'An official result already exists for this match' });

    const inserted = db.prepare(`
      INSERT INTO official_results (match_id, winner_team, is_draw, set_by) VALUES (?, ?, ?, ?)
      ON CONFLICT(match_id) DO NOTHING
    `).run(matchId, draw ? null : winnerTeamId, draw ? 1 : 0, req.user.id).changes;
    if (!inserted) return res.status(409).json({ error: 'An official result already exists for this match' });

    console.log(`[admin] ${req.user.username} set result for ${matchId}: ${draw ? 'draw' : winnerTeamId}`);
    // Sessions apply it on their next /matches fetch (the Matches page polls every 5s).
    res.json({ ok: true, matchId, result: draw ? { isDraw: true } : { winner: winnerTeamId } });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// POST /api/game/admin/match-info - admin enters a match's stage or toss winner when neither the
// schedule nor the live feed has it. Like results, nothing already known can be overwritten.
// stage: only before the match has a result, so a scored match never changes value.
// toss: only on or after match day.
router.post('/admin/match-info', authMiddleware, requireAdmin, allowFields(['matchId', 'stage', 'tossWinnerTeamId']), async (req, res) => {
  try {
    const { matchId, stage, tossWinnerTeamId } = req.body;
    if (!isMatchId(matchId)) return res.status(400).json({ error: 'Invalid matchId' });
    if (stage === undefined && tossWinnerTeamId === undefined) return res.status(400).json({ error: 'Send a stage or a toss winner' });
    if (stage !== undefined && !scoring.isStage(stage)) return res.status(400).json({ error: `stage must be one of: ${scoring.STAGES.join(', ')}` });
    if (tossWinnerTeamId !== undefined && !isTeamId(tossWinnerTeamId)) return res.status(400).json({ error: 'Invalid toss winner' });

    const raw = (await getEffectiveSchedule()).find(m => m.id === matchId);
    const match = (await getTrustedSchedule()).find(m => m.id === matchId);
    if (!raw || !match) return res.status(404).json({ error: 'Match not found' });

    if (stage !== undefined) {
      if (raw.stage) return res.status(409).json({ error: 'The schedule already gives this match a stage' });
      if (extractOutcome(match)) return res.status(409).json({ error: 'This match already has a result; its stage can no longer change' });
      const inserted = db.prepare('INSERT INTO official_match_info (match_id, stage, set_by) VALUES (?, ?, ?) ON CONFLICT(match_id) DO NOTHING')
        .run(matchId, stage, req.user.id).changes;
      if (!inserted) return res.status(409).json({ error: 'A stage was already entered for this match' });
    }
    if (tossWinnerTeamId !== undefined) {
      if (tossWinnerTeamId !== match.team1 && tossWinnerTeamId !== match.team2) {
        return res.status(400).json({ error: 'The toss winner must be one of the two teams in this match' });
      }
      if (!match.date || match.date > todayUtc()) return res.status(409).json({ error: 'The toss happens on match day' });
      const inserted = db.prepare("INSERT INTO match_tosses (match_id, toss_winner, source, set_by) VALUES (?, ?, 'admin', ?) ON CONFLICT(match_id) DO NOTHING")
        .run(matchId, tossWinnerTeamId, req.user.id).changes;
      if (!inserted) return res.status(409).json({ error: 'The toss is already recorded for this match' });
    }

    console.log(`[admin] ${req.user.username} set match info for ${matchId}: ${JSON.stringify({ stage, tossWinnerTeamId })}`);
    res.json({ ok: true, matchId, stage: stage ?? match.stage, tossWinner: tossWinnerTeamId ?? match.tossWinner });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

// GET /api/game/ipl-data
router.get('/ipl-data', (req, res) => {
  res.json({ teams: IPL_TEAMS, matches: MATCH_SCHEDULE });
});

// GET /api/game/live-status
router.get('/live-status', authMiddleware, requireAdmin, async (req, res) => {
  try {
    await getEffectiveSchedule();
    const diagnostics = getLiveDiagnostics();
    res.json({
      live: diagnostics,
      nowTs: Date.now(),
    });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: 'Server error' });
  }
});

module.exports = router;
// Used by the expired-guest cleanup (services/guests.js), so it leaves games exactly like "Leave game".
module.exports.leaveSessionTx = leaveSessionTx;
// Shared with the season picks routes (routes/season.js), so both use the same trusted results and checks.
module.exports.allowFields = allowFields;
module.exports.getTrustedSchedule = getTrustedSchedule;
module.exports.extractOutcome = extractOutcome;
module.exports.requireTestHelper = requireTestHelper;
module.exports.TOSS_POINTS_ON = TOSS_POINTS_ON;
