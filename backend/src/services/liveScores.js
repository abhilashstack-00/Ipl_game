const { MATCH_SCHEDULE } = require('../db/iplData');
const { TEST_PLAYOFF_MATCHES } = require('../db/testFixtures');
const { stageFromName, tossWinnerNameFromStatus } = require('./scoring');

// Test-only playoff and final fixtures (db/testFixtures.js), so the playoff, home-team and toss
// points can be tested out of season. Honoured only when the test helper is on.
const TEST_PLAYOFFS = (process.env.ALLOW_TEST_HELPER || '').trim().toLowerCase() === 'true'
  && (process.env.TEST_PLAYOFFS || '').trim().toLowerCase() === 'true';

// The free CricAPI plan allows 100 calls a day, so the feed refreshes on a budget:
// every 20 minutes while a match is due today, every 6 hours otherwise, and never more
// than CRICAPI_DAILY_LIMIT calls per UTC day. One refresh costs 2 calls (current matches +
// series info); looking up the IPL series ID costs 1 more, at most once a day.
function positiveNumber(raw, fallback) {
  const n = Number(raw);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const ACTIVE_REFRESH_MS = positiveNumber(process.env.LIVE_ACTIVE_REFRESH_MIN, 20) * MINUTE;
const IDLE_REFRESH_MS = positiveNumber(process.env.LIVE_IDLE_REFRESH_HOURS, 6) * HOUR;
const DAILY_CALL_LIMIT = Math.floor(positiveNumber(process.env.CRICAPI_DAILY_LIMIT, 90));
const SERIES_ID_TTL_MS = 24 * HOUR;
const ERROR_BACKOFF_MS = 15 * MINUTE;
// IPL matches are played roughly 10:00-18:30 UTC; outside this window nothing changes.
const MATCH_WINDOW_UTC_HOURS = [9, 20];

let clock = () => Date.now();

const TEAM_ALIASES = {
  csk: ['csk', 'chennai super kings', 'chennai'],
  mi: ['mi', 'mumbai indians', 'mumbai'],
  rcb: ['rcb', 'royal challengers bengaluru', 'royal challengers bangalore', 'bengaluru', 'bangalore'],
  kkr: ['kkr', 'kolkata knight riders', 'kolkata'],
  dc: ['dc', 'delhi capitals', 'delhi'],
  srh: ['srh', 'sunrisers hyderabad', 'hyderabad'],
  rr: ['rr', 'rajasthan royals', 'rajasthan'],
  pbks: ['pbks', 'punjab kings', 'kings xi punjab', 'punjab'],
  gt: ['gt', 'gujarat titans', 'gujarat'],
  lsg: ['lsg', 'lucknow super giants', 'lucknow'],
};

const aliasToTeamId = Object.entries(TEAM_ALIASES).reduce((acc, [teamId, aliases]) => {
  aliases.forEach((name) => {
    acc[normalize(name)] = teamId;
  });
  return acc;
}, {});

let cache;
let series;
let budget;
let diagnostics;
let inflight;

function resetState() {
  cache = { ts: 0, matches: [] };
  series = { id: null, ts: 0 };
  budget = { day: null, calls: 0 };
  diagnostics = {
    provider: null,
    enabled: false,
    lastFetchTs: 0,
    lastSuccessTs: 0,
    lastErrorTs: 0,
    lastError: null,
    apiHitsToday: null,
    apiHitsLimit: null,
    tossCheck: null,
  };
  inflight = null;
}
resetState();

function normalize(value) {
  return String(value || '')
    .toLowerCase()
    .replace(/[^a-z0-9 ]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

function resolveTeamId(teamName) {
  const key = normalize(teamName);
  return aliasToTeamId[key] || null;
}

function toIsoDate(input) {
  if (!input) return null;
  const date = new Date(input);
  if (Number.isNaN(date.getTime())) return null;
  return date.toISOString().slice(0, 10);
}

function sameFixture(a, b) {
  const sameTeams =
    (a.team1 === b.team1 && a.team2 === b.team2) ||
    (a.team1 === b.team2 && a.team2 === b.team1);

  if (!sameTeams) return false;
  if (!a.date || !b.date) return true;

  const dateA = new Date(`${a.date}T00:00:00Z`);
  const dateB = new Date(`${b.date}T00:00:00Z`);
  if (Number.isNaN(dateA.getTime()) || Number.isNaN(dateB.getTime())) return a.date === b.date;

  const diffDays = Math.abs(dateA.getTime() - dateB.getTime()) / (1000 * 60 * 60 * 24);
  return diffDays <= 1;
}

function parseWinner(match) {
  // This feed is the authoritative result source, so only finished matches count.
  if (match.matchEnded === false) return null;

  const winnerName = match.matchWinner || match.winnerTeam || '';
  if (winnerName) return resolveTeamId(winnerName);

  const status = String(match.status || '');
  // In-play statuses look like "X won the toss and elected to bat"; that is not a match result.
  if (/\btoss\b/i.test(status)) return null;
  const wonTokenIndex = status.toLowerCase().indexOf(' won ');
  if (wonTokenIndex === -1) return null;

  const winnerFromStatus = status.slice(0, wonTokenIndex).trim();
  return resolveTeamId(winnerFromStatus);
}

// When a season starts, roughly. Used when a series row has no usable startDate.
const SEASON_START_GUESS = '-03-15';

// Which IPL series to follow when the search lists several seasons (say 2026 and 2027).
// The newest season that has started, or starts within a week, so a new season takes over just
// before its first match and last season's results stay available until then. If none has
// started yet, the oldest upcoming one. Rows without a date or year come last.
function pickSeries(rows, filters, today) {
  const soon = new Date(`${today}T00:00:00Z`);
  soon.setUTCDate(soon.getUTCDate() + 7);
  const cutoff = soon.toISOString().slice(0, 10);
  const candidates = (rows || [])
    .filter((row) => row?.id && filters.some((keyword) => normalize(`${row.name || ''} ${row.series || ''}`).includes(keyword)))
    .map((row) => {
      const start = /^\d{4}-\d{2}-\d{2}/.test(row.startDate || '') ? row.startDate.slice(0, 10) : null;
      const year = /\b(20\d{2})\b/.exec(row.name || '')?.[1];
      return { row, start: start || (year ? `${year}${SEASON_START_GUESS}` : '') };
    });
  const dated = candidates.filter((c) => c.start).sort((a, b) => b.start.localeCompare(a.start));
  const started = dated.find((c) => c.start <= cutoff);
  if (started) return started.row;
  if (dated.length) return dated[dated.length - 1].row;
  return candidates[0]?.row || null;
}

function getSeriesFilters() {
  const rawSeriesFilter = (process.env.LIVE_SERIES_FILTER || 'ipl,indian premier league').trim();
  const baseFilters = rawSeriesFilter
    .split(',')
    .map((value) => normalize(value))
    .filter(Boolean);

  return Array.from(new Set(
    baseFilters.flatMap((keyword) => {
      if (keyword === 'ipl') return ['ipl', 'indian premier league'];
      if (keyword === 'indian premier league') return ['indian premier league', 'ipl'];
      return [keyword];
    })
  ));
}

function extractTeamNames(match) {
  const byInfo = Array.isArray(match.teamInfo)
    ? match.teamInfo.map((t) => t?.name).filter(Boolean)
    : [];

  if (byInfo.length >= 2) return byInfo;

  if (Array.isArray(match.teams) && match.teams.length >= 2) {
    return match.teams.filter(Boolean);
  }

  const name = String(match.name || '');
  if (name.includes(' vs ')) {
    const [left, rightRaw] = name.split(' vs ');
    const right = String(rightRaw || '').split(',')[0].trim();
    const l = String(left || '').trim();
    if (l && right) return [l, right];
  }

  return [];
}

function parseCricApiMatch(match, sourceTag = 'cricapi') {
  const teamNames = extractTeamNames(match);
  if (teamNames.length < 2) return null;

  const team1 = resolveTeamId(teamNames[0]);
  const team2 = resolveTeamId(teamNames[1]);
  if (!team1 || !team2 || team1 === team2) return null;

  const winner = parseWinner(match);
  const date = toIsoDate(match.dateTimeGMT || match.date || match.matchStarted);
  // The toss: a tossWinner field when the feed has one, else the in-play status
  // ("Mumbai Indians won the toss and elected to bat"). Only one of the two teams counts.
  const tossName = match.tossWinner || tossWinnerNameFromStatus(match.status);
  const tossTeam = tossName ? resolveTeamId(tossName) : null;

  return {
    id: `${sourceTag}:${match.id || `${team1}-${team2}-${date || 'na'}`}`,
    team1,
    team2,
    date,
    venue: match.venue || 'TBD',
    liveStatus: match.status || 'Live',
    result: winner ? { winner, method: 'live-api' } : null,
    stage: stageFromName(match.name),
    tossWinner: tossTeam === team1 || tossTeam === team2 ? tossTeam : null,
    source: 'cricapi',
  };
}

function utcDay(ts) {
  return new Date(ts).toISOString().slice(0, 10);
}

// Counts every CricAPI request against the daily budget before it is sent.
async function callCricApi(url) {
  const today = utcDay(clock());
  if (budget.day !== today) budget = { day: today, calls: 0 };
  if (budget.calls >= DAILY_CALL_LIMIT) {
    throw new Error(`Daily CricAPI budget used (${DAILY_CALL_LIMIT} calls). Live results resume after 00:00 UTC`);
  }
  budget.calls += 1;

  const response = await fetch(url);
  if (!response.ok) throw new Error(`CricAPI request failed: ${response.status}`);
  const payload = await response.json();
  // CricAPI answers quota and key problems with HTTP 200 and status "failure".
  if (payload?.status === 'failure') throw new Error(`CricAPI: ${payload.reason || 'request refused'}`);
  if (Number.isFinite(payload?.info?.hitsToday)) diagnostics.apiHitsToday = payload.info.hitsToday;
  if (Number.isFinite(payload?.info?.hitsLimit)) diagnostics.apiHitsLimit = payload.info.hitsLimit;
  return payload;
}

async function fetchCricApiMatches() {
  const key = process.env.CRICAPI_KEY;
  if (!key) return [];

  const seriesFilters = getSeriesFilters();
  const fetchJson = callCricApi;

  const currentPayload = await fetchJson(`https://api.cricapi.com/v1/currentMatches?apikey=${encodeURIComponent(key)}&offset=0`);
  const currentRows = Array.isArray(currentPayload?.data) ? currentPayload.data : [];
  // Does the feed say who won the toss? Checked on every current match (any series, not only the
  // IPL) so it can be confirmed out of season, at no extra cost. Shown on the admin page.
  const withToss = currentRows
    .map((m) => ({ name: m.name || 'A match', toss: m.tossWinner || tossWinnerNameFromStatus(m.status) }))
    .filter((m) => m.toss);
  diagnostics.tossCheck = {
    at: clock(),
    currentMatches: currentRows.length,
    withToss: withToss.length,
    example: withToss[0] ? `${withToss[0].name}: ${withToss[0].toss} won the toss` : null,
  };

  // The IPL series ID only changes once a season, so look it up at most once a day.
  if (!series.id || clock() - series.ts >= SERIES_ID_TTL_MS) {
    const seriesPayload = await fetchJson(`https://api.cricapi.com/v1/series?apikey=${encodeURIComponent(key)}&offset=0&search=${encodeURIComponent('Indian Premier League')}`);
    const seriesRows = Array.isArray(seriesPayload?.data) ? seriesPayload.data : [];
    const targetSeries = pickSeries(seriesRows, seriesFilters, new Date(clock()).toISOString().slice(0, 10));
    // Not listed yet (e.g. before the season): look again on the next refresh.
    series = targetSeries?.id ? { id: targetSeries.id, ts: clock() } : { id: null, ts: 0 };
  }

  let seriesMatches = [];
  if (series.id) {
    const infoPayload = await fetchJson(`https://api.cricapi.com/v1/series_info?apikey=${encodeURIComponent(key)}&id=${encodeURIComponent(series.id)}`);
    const fromList = Array.isArray(infoPayload?.data?.matchList) ? infoPayload.data.matchList : [];
    const fromMatches = Array.isArray(infoPayload?.data?.matches) ? infoPayload.data.matches : [];
    seriesMatches = [...fromList, ...fromMatches];
  }

  const rows = [...currentRows, ...seriesMatches]
    .filter((m) => {
      if (!seriesFilters.length) return true;
      const haystack = normalize(`${m.name || ''} ${m.series || ''}`);
      return seriesFilters.some((keyword) => haystack.includes(keyword));
    });

  const deduped = new Map();
  for (const row of rows) {
    const parsed = parseCricApiMatch(row, 'cricapi');
    if (!parsed) continue;
    deduped.set(parsed.id, parsed);
  }

  return Array.from(deduped.values());
}

// True while a match is due today (UTC) without a result and we're inside match hours.
function inMatchWindow(now) {
  const hour = new Date(now).getUTCHours();
  if (hour < MATCH_WINDOW_UTC_HOURS[0] || hour >= MATCH_WINDOW_UTC_HOURS[1]) return false;
  const today = utcDay(now);
  const liveResultFor = (m) => cache.matches.find((l) => l.result && sameFixture(m, l));
  const staticDue = MATCH_SCHEDULE.some((m) => m.date === today && !m.result && !liveResultFor(m));
  const liveDue = cache.matches.some((m) => m.date === today && !m.result);
  return staticDue || liveDue;
}

function refreshInterval(now) {
  return inMatchWindow(now) ? ACTIVE_REFRESH_MS : IDLE_REFRESH_MS;
}

function refreshDue(now) {
  if (diagnostics.lastErrorTs && now - diagnostics.lastErrorTs < ERROR_BACKOFF_MS) return false;
  return !cache.ts || now - cache.ts >= refreshInterval(now);
}

async function refresh(provider) {
  const now = clock();
  try {
    diagnostics.lastFetchTs = now;
    const matches = provider === 'cricapi' ? await fetchCricApiMatches() : [];
    cache = { ts: now, matches };
    diagnostics.lastSuccessTs = now;
    diagnostics.lastError = null;
    diagnostics.lastErrorTs = 0;
  } catch (err) {
    // Keep serving the last good results and wait before trying again,
    // so a broken key or an exhausted quota doesn't burn more calls.
    console.error('[LiveScores] Failed to fetch live matches:', err.message);
    diagnostics.lastError = err.message;
    diagnostics.lastErrorTs = now;
  }
}

async function getLiveMatches() {
  const provider = (process.env.LIVE_MATCH_PROVIDER || '').trim().toLowerCase();
  diagnostics.provider = provider || null;
  diagnostics.enabled = !!provider;

  if (!provider) return [];

  // Many requests can arrive at once (several players open Fixtures); they share one refresh.
  if (!inflight && refreshDue(clock())) {
    inflight = refresh(provider).finally(() => { inflight = null; });
  }
  if (inflight) await inflight;
  return cache.matches;
}

function getLiveDiagnostics() {
  const now = clock();
  const callsToday = budget.day === utcDay(now) ? budget.calls : 0;
  return {
    provider: diagnostics.provider,
    enabled: diagnostics.enabled,
    mode: inMatchWindow(now) ? 'match-window' : 'idle',
    refreshEveryMs: refreshInterval(now),
    cacheLastUpdatedTs: cache.ts,
    cacheAgeMs: cache.ts ? Math.max(0, now - cache.ts) : null,
    cachedMatchCount: Array.isArray(cache.matches) ? cache.matches.length : 0,
    callsToday,
    dailyCallLimit: DAILY_CALL_LIMIT,
    apiHitsToday: diagnostics.apiHitsToday,
    apiHitsLimit: diagnostics.apiHitsLimit,
    lastFetchTs: diagnostics.lastFetchTs || null,
    lastSuccessTs: diagnostics.lastSuccessTs || null,
    lastError: diagnostics.lastError,
    hasCricApiKey: !!process.env.CRICAPI_KEY,
    tossCheck: diagnostics.tossCheck,
    seriesFilter: process.env.LIVE_SERIES_FILTER || 'ipl',
  };
}

async function getEffectiveSchedule() {
  const liveMatches = await getLiveMatches();
  const staticMatches = [...MATCH_SCHEDULE, ...(TEST_PLAYOFFS ? TEST_PLAYOFF_MATCHES : [])].map((m) => ({ ...m }));

  const consumedLiveIds = new Set();

  const mergedStatic = staticMatches.map((match) => {
    const live = liveMatches.find((l) => sameFixture(match, l));
    if (!live) {
      return {
        ...match,
        stage: match.stage || null,
        tossWinner: match.tossWinner || null,
        liveStatus: null,
        source: 'static',
      };
    }

    consumedLiveIds.add(live.id);

    return {
      ...match,
      result: match.result || null,
      // Keep static schedule as source of truth for fixtures, but expose only active live result suggestions.
      suggestedResult: match.result ? null : (live.result || null),
      liveStatus: match.result ? null : live.liveStatus,
      // The schedule's own stage wins; otherwise the feed's match name.
      stage: match.stage || live.stage || null,
      tossWinner: match.tossWinner || live.tossWinner || null,
      source: live.source,
    };
  });

  const extraLive = liveMatches
    .filter((m) => !consumedLiveIds.has(m.id))
    .map((m) => ({
      id: `live_${m.id.replace(/[^a-zA-Z0-9:_-]/g, '_')}`,
      team1: m.team1,
      team2: m.team2,
      date: m.date || new Date().toISOString().slice(0, 10),
      venue: m.venue || 'TBD',
      result: null,
      suggestedResult: m.result || null,
      liveStatus: m.liveStatus || 'Live',
      stage: m.stage || null,
      tossWinner: m.tossWinner || null,
      source: m.source,
      external: true,
    }));

  return [...mergedStatic, ...extraLive].sort((a, b) => (a.date || '').localeCompare(b.date || ''));
}

module.exports = {
  getEffectiveSchedule,
  getLiveDiagnostics,
  // For unit tests only: reset module state and control the clock.
  _testing: {
    reset: resetState,
    pickSeries,
    setClock: (fn) => { clock = fn; },
  },
};
