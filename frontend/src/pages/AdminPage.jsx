import React, { useCallback, useEffect, useState } from 'react'
import { Lock, RefreshCw } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useGame } from '../context/GameContext'
import { api } from '../utils/api'
import { TeamChip, Modal, Alert, Spinner, PageHeader, SectionHeading, EmptyState } from '../components/UI'
import { getTeam } from '../utils/iplData'
import { formatDate, stageLabel } from '../utils/matches'

// Admin-only page (the server enforces the role on every request; the checks here only decide what to show).
// Official results are global, so the admin does not need to be in a game to use this page.

const SOURCE_LABELS = { schedule: 'Schedule', 'live-feed': 'Live feed', admin: 'Admin' }
const STAGE_OPTIONS = [['qualifier1', 'Qualifier 1'], ['eliminator', 'Eliminator'], ['qualifier2', 'Qualifier 2'], ['final', 'Final']]

function ago(ts) {
  if (!ts) return 'never'
  const secs = Math.max(0, Math.round((Date.now() - ts) / 1000))
  if (secs < 60) return `${secs} s ago`
  if (secs < 3600) return `${Math.round(secs / 60)} min ago`
  if (secs < 86400) return `${Math.round(secs / 3600)} h ago`
  return `${Math.round(secs / 86400)} days ago`
}

function outcomeText(match) {
  if (!match.outcome) return ''
  if (match.outcome.isDraw) return 'No result'
  return `${getTeam(match.outcome.winnerTeamId).short} won`
}

function LiveFeedStatus({ live }) {
  if (!live) return null
  if (!live.enabled) {
    return <Alert type="warning"><strong className="font-medium">Live feed is off.</strong> Results only come from the built-in schedule and from you, so every played match appears under "Needs a result".</Alert>
  }
  if (live.lastError) {
    return <Alert type="danger"><strong className="font-medium">Live feed error:</strong> {live.lastError}. Last good update {ago(live.lastSuccessTs)}. Until it recovers, enter results for finished matches below.</Alert>
  }
  if (live.lastSuccessTs) {
    return <Alert type="success"><strong className="font-medium">Live feed is working.</strong> Last update {ago(live.lastSuccessTs)}. Most results fill in on their own; you only need to step in under "Needs a result".</Alert>
  }
  return <Alert type="info">The live feed is on but hasn't fetched yet. Refresh in a minute.</Alert>
}

function Row({ match, today, children }) {
  return (
    <li className="grid grid-cols-[minmax(0,1fr)] sm:grid-cols-[6rem_minmax(0,1fr)_auto] items-center gap-x-4 gap-y-2 px-4 py-3">
      <div className="text-sm text-muted">
        {match.date === today ? <span className="tag-accent">Today</span> : formatDate(match.date)}
        {stageLabel(match) && <div className="text-xs text-accent font-medium mt-0.5">{stageLabel(match)}</div>}
      </div>
      <div className="flex items-center gap-2 min-w-0">
        <TeamChip teamId={match.team1} />
        <span className="text-xs text-muted">v</span>
        <TeamChip teamId={match.team2} />
        <span className="text-xs text-muted truncate hidden md:inline ml-1">{match.venue}</span>
      </div>
      <div className="flex flex-wrap gap-1.5 sm:justify-end">{children}</div>
    </li>
  )
}

export default function AdminPage() {
  const { user } = useAuth()
  const { adminSetMatchResult, adminSetMatchInfo, addNotification } = useGame()
  const [data, setData] = useState(null)
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState('')
  // What the admin is about to save, confirmed in a dialog first:
  // { kind: 'result', match, winnerTeamId, isDraw } | { kind: 'toss', match, teamId } | { kind: 'stage', match, stage }
  const [pending, setPending] = useState(null)
  const [saving, setSaving] = useState(false)
  const [showAllDecided, setShowAllDecided] = useState(false)
  const [showAllUpcoming, setShowAllUpcoming] = useState(false)

  const isAdmin = user?.role === 'admin'

  const load = useCallback(async () => {
    setLoading(true)
    setLoadError('')
    try {
      const r = await api.get('/game/admin/matches')
      setData(r.data)
    } catch (err) {
      setLoadError(err.response?.data?.error || "Couldn't load matches. The server may be waking up; try again in a minute.")
    } finally {
      setLoading(false)
    }
  }, [])

  useEffect(() => {
    if (isAdmin) load()
  }, [isAdmin, load])

  if (!isAdmin) {
    return <EmptyState icon={Lock} title="Admin only">This page is for the site admin.</EmptyState>
  }

  const confirmResult = async () => {
    if (!pending) return
    setSaving(true)
    try {
      if (pending.kind === 'toss') {
        await adminSetMatchInfo(pending.match.id, { tossWinnerTeamId: pending.teamId })
        addNotification('Toss saved', 'success')
      } else if (pending.kind === 'stage') {
        await adminSetMatchInfo(pending.match.id, { stage: pending.stage })
        addNotification('Stage saved', 'success')
      } else {
        await adminSetMatchResult(pending.match.id, pending.winnerTeamId, pending.isDraw)
        addNotification('Official result saved', 'success')
      }
      setPending(null)
      await load()
    } catch (err) {
      addNotification(err.response?.data?.error || "Couldn't save it", 'danger')
    } finally {
      setSaving(false)
    }
  }

  const matches = data?.matches || []
  const today = data?.today
  const needsResult = matches.filter(m => m.status === 'needs-result')
  const decided = matches.filter(m => m.status === 'decided').reverse()
  const upcoming = matches.filter(m => m.status === 'upcoming')
  const decidedShown = showAllDecided ? decided : decided.slice(0, 8)
  const upcomingShown = showAllUpcoming ? upcoming : upcoming.slice(0, 5)
  // Played (or today's) matches with no toss on record. Only matters while toss points are on.
  const needsToss = data?.tossPoints ? matches.filter(m => m.date && m.date <= today && !m.tossWinner).slice(-10).reverse() : []

  return (
    <div className="max-w-5xl mx-auto px-4 py-6 sm:py-8">
      <PageHeader
        title="Match results"
        actions={
          <button className="btn-secondary" onClick={load} disabled={loading} aria-label="Refresh match list">
            {loading ? <Spinner size="sm" /> : <RefreshCw size={16} aria-hidden="true" />}Refresh
          </button>
        }
      >
        Results you save here count for every game on the site. You don't need to be in a game.
      </PageHeader>

      <div className="space-y-3 mb-8">
        {loadError && <Alert type="danger">{loadError}</Alert>}
        {data && <LiveFeedStatus live={data.live} />}
      </div>

      {loading && !data ? (
        <div className="flex justify-center py-16 text-muted"><Spinner size="lg" /></div>
      ) : data && (
        <div className="space-y-10">
          <section aria-labelledby="needs-heading">
            <SectionHeading id="needs-heading" aside={`${needsResult.length} match${needsResult.length === 1 ? '' : 'es'}`}>Needs a result</SectionHeading>
            {needsResult.length === 0 ? (
              <p className="text-sm text-muted">Nothing to do. Every played match has a result.</p>
            ) : (
              <ul className="card divide-rows">
                {needsResult.map(match => (
                  <Row key={match.id} match={match} today={today}>
                    <button className="btn-secondary btn-sm" onClick={() => setPending({ kind: 'result', match, winnerTeamId: match.team1, isDraw: false })} aria-label={`Record ${getTeam(match.team1).name} as the winner`}>
                      {getTeam(match.team1).short} won
                    </button>
                    <button className="btn-ghost btn-sm" onClick={() => setPending({ kind: 'result', match, winnerTeamId: null, isDraw: true })} aria-label="Record a tie or no result">
                      No result
                    </button>
                    <button className="btn-secondary btn-sm" onClick={() => setPending({ kind: 'result', match, winnerTeamId: match.team2, isDraw: false })} aria-label={`Record ${getTeam(match.team2).name} as the winner`}>
                      {getTeam(match.team2).short} won
                    </button>
                  </Row>
                ))}
              </ul>
            )}
          </section>

          {needsToss.length > 0 && (
            <section aria-labelledby="toss-heading">
              <SectionHeading id="toss-heading" aside={`${needsToss.length}`}>Needs a toss</SectionHeading>
              <p className="text-sm text-ink-2 mb-3">The live feed didn't report who won the toss. Each toss is worth 1 point to whoever plays that team.</p>
              <ul className="card divide-rows">
                {needsToss.map(match => (
                  <Row key={match.id} match={match} today={today}>
                    {[match.team1, match.team2].map(teamId => (
                      <button key={teamId} className="btn-secondary btn-sm" onClick={() => setPending({ kind: 'toss', match, teamId })} aria-label={`Record ${getTeam(teamId).name} as the toss winner`}>
                        {getTeam(teamId).short} won the toss
                      </button>
                    ))}
                  </Row>
                ))}
              </ul>
            </section>
          )}

          <section aria-labelledby="decided-heading">
            <SectionHeading id="decided-heading" aside={`${decided.length}`}>Already decided</SectionHeading>
            {decided.length === 0 ? (
              <p className="text-sm text-muted">No results yet.</p>
            ) : (
              <>
                <ul className="card divide-rows">
                  {decidedShown.map(match => (
                    <Row key={match.id} match={match} today={today}>
                      <span className="tag-win">{outcomeText(match)}</span>
                      <span className="tag-neutral">
                        {SOURCE_LABELS[match.source] || match.source}
                        {match.source === 'admin' && match.enteredBy ? `, by ${match.enteredBy}` : ''}
                      </span>
                    </Row>
                  ))}
                </ul>
                {decided.length > decidedShown.length && (
                  <button className="btn-ghost btn-sm mt-2" onClick={() => setShowAllDecided(true)}>Show all {decided.length}</button>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="upcoming-heading">
            <SectionHeading id="upcoming-heading" aside={`${upcoming.length}`}>Upcoming</SectionHeading>
            {upcoming.length === 0 ? (
              <p className="text-sm text-muted">No upcoming matches.</p>
            ) : (
              <>
                <ul className="card divide-rows">
                  {upcomingShown.map(match => (
                    <Row key={match.id} match={match} today={today}>
                      {match.stageSource === 'default' ? (
                        <label className="flex items-center gap-2 text-xs text-muted">
                          <span>Stage</span>
                          <select
                            className="input py-1 px-2 text-xs w-auto"
                            value=""
                            onChange={e => e.target.value && setPending({ kind: 'stage', match, stage: e.target.value })}
                            aria-label={`Set the stage of ${getTeam(match.team1).short} v ${getTeam(match.team2).short}`}
                          >
                            <option value="">League match</option>
                            {STAGE_OPTIONS.map(([value, label]) => <option key={value} value={value}>{label}</option>)}
                          </select>
                        </label>
                      ) : (
                        <span className="text-xs text-muted">Not played yet</span>
                      )}
                    </Row>
                  ))}
                </ul>
                {upcoming.length > upcomingShown.length && (
                  <button className="btn-ghost btn-sm mt-2" onClick={() => setShowAllUpcoming(true)}>Show all {upcoming.length}</button>
                )}
              </>
            )}
          </section>

          <section aria-labelledby="server-heading">
            <SectionHeading id="server-heading">Server checks</SectionHeading>
            <dl className="card divide-rows text-sm">
              <div className="px-4 py-3">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Backup to Turso</dt>
                  <dd className={`text-right ${!data.backup ? 'text-loss' : data.backup.lastError && data.backup.pending ? 'text-loss' : ''}`}>
                    {!data.backup ? 'Off'
                      : data.backup.pending === 0 ? 'Up to date'
                      : `${data.backup.pending} write${data.backup.pending === 1 ? '' : 's'} waiting`}
                  </dd>
                </div>
                <p className="text-xs text-muted mt-1">
                  {!data.backup
                    ? 'No Turso settings on the server, so all accounts and games are lost when it restarts.'
                    : `Every change is copied to Turso in the background.${data.backup.skipped ? ` ${data.backup.skipped} write(s) were refused by Turso; check the server logs.` : ''}${data.backup.lastError && data.backup.pending ? ` Last problem: ${data.backup.lastError}` : ''}`}
                </p>
              </div>
              {data.live?.enabled && (
                <div className="flex justify-between gap-4 px-4 py-3">
                  <dt className="text-ink-2">Live feed calls today</dt>
                  <dd className="score">
                    {data.live.callsToday} of {data.live.dailyCallLimit}
                    <span className="text-muted">. {data.live.mode === 'match-window' ? 'Match day: checks every' : 'No match today: checks every'} {Math.round(data.live.refreshEveryMs / 60000)} min</span>
                  </dd>
                </div>
              )}
              <div className="px-4 py-3">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Toss points</dt>
                  <dd className="text-right">{data.tossPoints ? 'On' : 'Off'}</dd>
                </div>
                <p className="text-xs text-muted mt-1">
                  {data.live?.tossCheck
                    ? `Last feed check: ${data.live.tossCheck.withToss} of ${data.live.tossCheck.currentMatches} current matches (any series) said who won the toss${data.live.tossCheck.example ? `, e.g. "${data.live.tossCheck.example}"` : ''}. `
                    : 'The live feed hasn\'t been checked yet. '}
                  Turn toss points on (TOSS_POINTS=true on the server) once matches in play reliably show a toss winner here.
                </p>
              </div>
              <div className="px-4 py-3">
                <div className="flex justify-between gap-4">
                  <dt className="text-ink-2">Your address, as the server sees it</dt>
                  <dd className="score break-all text-right">{data.clientIp || 'unknown'}</dd>
                </div>
                <p className="text-xs text-muted mt-1">
                  Login limits are counted per address. This should match your own public IP (search "what is my IP" to compare).
                  If it doesn't, every player is sharing one limit: set TRUST_PROXY_HOPS on the server.
                </p>
              </div>
            </dl>
          </section>
        </div>
      )}

      {/* Confirm first: results can't be changed through the app once saved */}
      <Modal open={!!pending} onClose={() => !saving && setPending(null)} title={pending?.kind === 'toss' ? 'Save this toss?' : pending?.kind === 'stage' ? 'Save this stage?' : 'Save this result?'}>
        {pending && (
          <div className="space-y-4">
            <div className="flex items-center gap-3">
              <TeamChip teamId={pending.match.team1} size="lg" />
              <span className="text-muted">v</span>
              <TeamChip teamId={pending.match.team2} size="lg" />
            </div>
            <div>
              <div className="text-sm text-muted">{formatDate(pending.match.date)}, {pending.match.venue}</div>
              <div className="display text-2xl mt-1">
                {pending.kind === 'toss' ? `${getTeam(pending.teamId).name} won the toss`
                  : pending.kind === 'stage' ? STAGE_OPTIONS.find(([v]) => v === pending.stage)?.[1]
                  : pending.isDraw ? 'Tie or no result' : `${getTeam(pending.winnerTeamId).name} won`}
              </div>
            </div>
            {pending.kind === 'result' && pending.match.date === today && (
              <Alert type="warning">This match is today. Only save once it has finished.</Alert>
            )}
            {pending.kind === 'stage' && (
              <Alert type="warning">Playoff matches and the final are worth more points. Both teams in Qualifier 1 or the Eliminator count as having reached the playoffs.</Alert>
            )}
            <Alert type="info">It counts for every game on the site and <strong className="font-medium">can't be changed afterwards</strong>. Check the real result first.</Alert>
            <div className="flex gap-3 justify-end pt-1">
              <button className="btn-secondary" onClick={() => setPending(null)} disabled={saving}>Cancel</button>
              <button className="btn-primary" onClick={confirmResult} disabled={saving}>
                {saving ? <Spinner size="sm" label="Saving" /> : pending.kind === 'toss' ? 'Save toss' : pending.kind === 'stage' ? 'Save stage' : 'Save result'}
              </button>
            </div>
          </div>
        )}
      </Modal>
    </div>
  )
}
