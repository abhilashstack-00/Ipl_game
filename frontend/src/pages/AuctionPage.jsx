import React, { useState, useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { Gavel, Home, Play, SkipForward } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useGame } from '../context/GameContext'
import { IPL_TEAMS, getTeam, MAX_TEAMS, STARTING_CREDITS } from '../utils/iplData'
import { TeamChip, Avatar, Modal, Alert, Spinner, PageHeader, SectionHeading, InviteCodeBox, Plates } from '../components/UI'

const DIFFICULTY_LABELS = { easy: 'Easy', normal: 'Normal', hard: 'Hard' }

export default function AuctionPage() {
  const { user, refreshUser } = useAuth()
  const { session, selectHomeTeam, placeBid, passTeam, finalizeAuction, auctionLog, addNotification, fetchSession } = useGame()
  const navigate = useNavigate()
  const [bidAmounts, setBidAmounts] = useState({})
  const [bidError, setBidError] = useState('')
  const [loading, setLoading] = useState('')
  const [showBidModal, setShowBidModal] = useState(false)
  const [nowTs, setNowTs] = useState(() => Math.floor(Date.now() / 1000))
  const prevAuctionRef = useRef(null)

  useEffect(() => {
    if (session?.session?.status === 'active') navigate('/game/dashboard')
    if (!session) navigate('/lobby')
  }, [session, navigate])

  // The countdown ticks locally every second. The auction state itself mostly arrives as live
  // updates: every bid, pass and home-team pick triggers an "auction-update" that refetches it,
  // and our own bids return the new state directly. So the page only checks in every 5 s as a
  // backup (it used to ask every second, which was the main load on the free server).
  useEffect(() => {
    if (!session?.session?.id || session?.session?.status !== 'auction') return
    const tick = setInterval(() => setNowTs(Math.floor(Date.now() / 1000)), 1000)
    const poll = setInterval(() => { fetchSession() }, 5000)
    return () => { clearInterval(tick); clearInterval(poll) }
  }, [session?.session?.id, session?.session?.status, fetchSession])

  // A round that runs out of time is settled by the server on the next request, so when the clock
  // hits zero, ask straight away (once a second until the next team is up).
  const runningEndsAt = session?.auction?.status === 'running' ? session.auction.roundEndsAt : null
  useEffect(() => {
    if (runningEndsAt && nowTs >= runningEndsAt) fetchSession()
  }, [nowTs, runningEndsAt, fetchSession])

  // Announce round changes.
  useEffect(() => {
    if (!session?.auction || !session?.players?.length) return
    const currentAuction = session.auction
    const previousAuction = prevAuctionRef.current

    if (!previousAuction) {
      prevAuctionRef.current = { activeTeamId: currentAuction.activeTeamId, status: currentAuction.status, pass: currentAuction.pass }
      return
    }

    if (previousAuction.status !== 'running' && currentAuction.status === 'running' && currentAuction.activeTeamId) {
      addNotification(`Auction started. ${getTeam(currentAuction.activeTeamId).name} is up first.`, 'info')
    }

    if (previousAuction.activeTeamId && previousAuction.activeTeamId !== currentAuction.activeTeamId) {
      // The round ended: close an open bid dialog so it never silently switches to the next team.
      setShowBidModal(false)
      setBidError('')
      const endedTeamId = previousAuction.activeTeamId
      const winner = session.players.find(p => p.teams?.some(t => t.teamId === endedTeamId))
      if (winner) {
        addNotification(`${winner.id === user?.id ? 'You' : winner.username} won ${getTeam(endedTeamId).name}`, winner.id === user?.id ? 'success' : 'info')
      } else {
        addNotification(`No bids for ${getTeam(endedTeamId).name}. Next team.`, 'warning')
      }
    }

    if (previousAuction.pass === 1 && currentAuction.pass === 2 && currentAuction.status === 'running') {
      addNotification('Last chance: the teams nobody bid on come up once more.', 'info')
    }

    if (previousAuction.status !== 'completed' && currentAuction.status === 'completed') {
      const receiver = session.players.find(p => p.teams?.some(t => t.autoAssigned))
      if (receiver) {
        const n = receiver.teams.filter(t => t.autoAssigned).length
        addNotification(`A squad is full, so the last ${n} team${n === 1 ? '' : 's'} went to ${receiver.id === user?.id ? 'you' : receiver.username} at guide price`, 'info')
      } else {
        addNotification('Auction complete. Start the season when you are ready.', 'success')
      }
    }

    prevAuctionRef.current = { activeTeamId: currentAuction.activeTeamId, status: currentAuction.status, pass: currentAuction.pass }
  }, [session?.auction, session?.players, addNotification, user?.id])

  if (!session) return null

  const vsComputer = !!session.session?.vsComputer
  const difficultyLabel = DIFFICULTY_LABELS[session.session?.difficulty] || ''
  const homeBonus = (session.session?.rulesVersion || 1) >= 2
    ? ' Your home team earns 1 extra point every time it wins, and 3 if it reaches the playoffs.'
    : ''
  const myPlayer = session.players?.find(p => p.id === user?.id)
  const opponent = session.players?.find(p => p.id !== user?.id)
  const auction = session.auction || null
  const activeTeamId = auction?.activeTeamId || null
  const roundSeconds = auction?.roundSeconds || 20
  const roundEndsAt = auction?.roundEndsAt || null
  const secondsLeft = roundEndsAt ? Math.max(0, roundEndsAt - nowTs) : 0
  const lastChance = auction?.pass === 2
  // Bidding is open: everyone sees the highest bid and who has passed.
  const highBid = auction?.highBid || null
  const iLead = !!highBid && highBid.userId === user?.id
  const iPassed = !!auction?.passed?.includes(user?.id)
  const opponentPassed = !!opponent && !!auction?.passed?.includes(opponent.id)
  const minBid = highBid ? highBid.amount + 1 : 1

  const myTeamIds = myPlayer?.teams?.map(t => t.teamId) || []
  const opponentTeamIds = opponent?.teams?.map(t => t.teamId) || []
  const myCredits = myPlayer?.credits ?? STARTING_CREDITS
  const squadFull = myTeamIds.length >= MAX_TEAMS

  const bothPlayersReady = session.players?.length === 2
  const auctionComplete = auction?.status === 'completed' || (myPlayer?.teams?.length >= MAX_TEAMS && (opponent?.teams?.length >= MAX_TEAMS))
  const isRunning = auction?.status === 'running' && !!activeTeamId
  // Set when one squad filled up first and the server handed the rest out at guide price (basePrice).
  const autoReceiver = session.players?.find(p => p.teams?.some(t => t.autoAssigned))
  const autoTeams = autoReceiver?.teams?.filter(t => t.autoAssigned) || []
  const fullPlayer = autoReceiver && session.players?.find(p => p.id !== autoReceiver.id)
  const opponentName = opponent?.username || 'Your opponent'

  const title = !bothPlayersReady ? 'Waiting for your opponent'
    : auctionComplete ? 'Auction complete'
    : !myPlayer?.homeTeam ? 'Pick your home team'
    : lastChance ? 'Last-chance round'
    : 'Auction'

  const handleHomeTeam = async (teamId) => {
    setLoading(`home_${teamId}`)
    try {
      await selectHomeTeam(session.session.id, teamId)
      await refreshUser()
      addNotification(`${getTeam(teamId).name} is your home team`, 'success')
    } catch (err) {
      addNotification(err.response?.data?.error || "Couldn't pick that home team", 'danger')
    } finally { setLoading('') }
  }

  // Used by the quick-raise buttons (fromModal = false) and the "Other amount" dialog.
  const submitBid = async (amount, fromModal = false) => {
    setBidError('')
    if (!activeTeamId) { setBidError('No team is up for bidding right now.'); return }
    if (!amount || amount < minBid) { setBidError(highBid ? `Bid more than ${highBid.amount}.` : 'Enter a whole number of credits.'); return }
    if (amount > myCredits) { setBidError(`You only have ${myCredits} credits.`); return }
    setLoading(fromModal ? 'bid' : `bid_${amount}`)
    try {
      await placeBid(session.session.id, activeTeamId, amount)
      await refreshUser()
      setShowBidModal(false)
    } catch (err) {
      const message = err.response?.data?.error || "Your bid didn't go through."
      if (fromModal) setBidError(message)
      else addNotification(message, 'danger')
      // Someone may have bid at the same moment: show the latest highest bid.
      fetchSession()
    } finally { setLoading('') }
  }

  const handleBid = () => submitBid(parseInt(bidAmounts[activeTeamId] || 0), true)

  const handlePass = async () => {
    if (!activeTeamId) return
    setLoading('pass')
    try {
      await passTeam(session.session.id, activeTeamId)
      setShowBidModal(false)
    } catch (err) {
      addNotification(err.response?.data?.error || "Couldn't pass on that team", 'danger')
    } finally { setLoading('') }
  }

  const handleFinalize = async () => {
    setLoading('finalize')
    try {
      await finalizeAuction(session.session.id)
      navigate('/game/dashboard')
    } catch (err) {
      addNotification(err.response?.data?.error || "Couldn't start the season", 'danger')
    } finally { setLoading('') }
  }

  // One-tap amounts: small raises over the highest bid, or around the guide price to open.
  const base = activeTeamId ? getTeam(activeTeamId).basePrice : 0
  const quickBids = activeTeamId
    ? [...new Set(highBid ? [minBid, minBid + 1, minBid + 4] : [Math.max(1, base - 5), base, base + 5])]
        .filter(v => v >= minBid && v <= myCredits)
    : []
  return (
    <div className="max-w-6xl mx-auto px-4 py-8">
      <PageHeader
        title={title}
        actions={auctionComplete && (
          <button className="btn-primary py-3 px-5" onClick={handleFinalize} disabled={loading === 'finalize'}>
            {loading === 'finalize' ? <Spinner size="sm" label="Starting season" /> : <><Play size={18} aria-hidden="true" />Start the season</>}
          </button>
        )}
      >
        {vsComputer && `You're playing the computer on ${difficultyLabel}. `}
        {!bothPlayersReady
          ? 'Send your opponent the code below. The auction starts when they join.'
          : auctionComplete
            ? (vsComputer ? 'Bidding is over. Start the season when you are ready.' : 'Bidding is over. Either of you can start the season.')
          : !myPlayer?.homeTeam
            ? (vsComputer
                ? `Pick one team for free before the bidding starts. The computer picks its own straight after you.${homeBonus}`
                : `Pick one team for free before the bidding starts. First come, first served: a team your opponent already took is off the table.${homeBonus}`)
          : lastChance
            ? 'These teams got no bids the first time round. This is their last chance; anything still unsold stays unsold.'
            : `Teams come up one at a time and you both see every bid. Beat the highest bid to take the lead; each new bid gives the other side ${auction?.extensionSeconds || 10} seconds to answer. Pass to drop out. When the clock runs out, the highest bid wins. A guide price is a rough value, not a minimum.`}
      </PageHeader>

      {!bothPlayersReady && <div className="max-w-md mb-8"><InviteCodeBox code={session.session.inviteCode} /></div>}

      {autoTeams.length > 0 && (
        <Alert type="info" className="mb-8">
          <div className="font-medium">
            {fullPlayer?.id === user?.id ? 'Your' : `${fullPlayer?.username}'s`} squad filled up first, so bidding ended early.
          </div>
          <p className="text-ink-2 mt-1">
            The remaining {autoTeams.length === 1 ? 'team went' : `${autoTeams.length} teams went`} to {autoReceiver.id === user?.id ? 'you' : autoReceiver.username} at guide price:{' '}
            {autoTeams.map(t => `${getTeam(t.teamId).short} (${t.pricePaid})`).join(', ')}.
          </p>
        </Alert>
      )}

      {/* On the block */}
      {isRunning && (
        <section className="card p-5 sm:p-6 mb-8" aria-label="Team up for auction">
          <div className="flex items-center gap-4">
            <TeamChip teamId={activeTeamId} size="lg" />
            <div className="min-w-0">
              <div className="display text-2xl sm:text-3xl">{getTeam(activeTeamId).name}</div>
              <p className="text-sm text-ink-2 flex items-center gap-2">
                <span className="w-2 h-2 rounded-full bg-accent flex-shrink-0" aria-hidden="true" />
                {lastChance ? 'Last chance' : 'Up now'}, guide price {getTeam(activeTeamId).basePrice} credits
              </p>
            </div>
          </div>

          <div className="mt-6 flex flex-wrap items-end justify-between gap-x-6 gap-y-5">
            <div className="flex items-end gap-6 sm:gap-8">
              <div aria-live="polite">
                {highBid ? (
                  <>
                    <Plates value={highBid.amount} className="text-5xl sm:text-6xl" label={`Highest bid ${highBid.amount} credits, ${iLead ? 'yours' : highBid.username}`} />
                    <div className={`mt-2 text-sm ${iLead ? 'font-medium text-win' : 'text-ink-2'}`}>
                      Highest bid, {iLead ? 'yours' : highBid.username}
                    </div>
                  </>
                ) : (
                  <>
                    <Plates value={0} minDigits={2} flip={false} className="text-5xl sm:text-6xl opacity-60" label="No bids yet" />
                    <div className="mt-2 text-sm text-ink-2">No bids yet</div>
                  </>
                )}
              </div>
              <div>
                <Plates value={secondsLeft} minDigits={2} lit flip={false} className="text-5xl sm:text-6xl" label={`${secondsLeft} seconds left`} />
                <div className="mt-2 text-sm text-ink-2">Seconds left</div>
              </div>
            </div>

            <div className="flex flex-wrap gap-2 w-full lg:w-auto lg:justify-end" role="group" aria-label="Your move">
              {squadFull ? <span className="text-sm text-muted">Your squad is full</span>
                : iPassed ? <span className="text-sm text-muted">You passed on this team</span>
                : iLead ? <span className="text-sm text-ink-2">You're winning. {opponentPassed ? 'It is yours.' : `${opponentName} can still beat it.`}</span>
                : (
                  <>
                    {quickBids.map((v, i) => (
                      <button key={v} className="btn-primary py-2.5 px-4 score text-lg flex-1 sm:flex-none whitespace-nowrap" onClick={() => submitBid(v)} disabled={!!loading} aria-label={`Bid ${v} credits`}>
                        {loading === `bid_${v}` ? <Spinner size="sm" label="Bidding" /> : i === 0 ? `Bid ${v}` : v}
                      </button>
                    ))}
                    <button className="btn-secondary py-2.5 px-4 flex-1 sm:flex-none whitespace-nowrap" onClick={() => setShowBidModal(true)} disabled={!!loading}>
                      <Gavel size={18} aria-hidden="true" />Other amount
                    </button>
                    <button className="btn-ghost py-2.5 px-4 flex-1 sm:flex-none whitespace-nowrap" onClick={handlePass} disabled={!!loading}>
                      {loading === 'pass' ? <Spinner size="sm" label="Passing" /> : <><SkipForward size={18} aria-hidden="true" />Pass</>}
                    </button>
                  </>
                )}
              {opponentPassed && !iLead && <div className="w-full text-sm text-muted lg:text-right">{opponentName} passed</div>}
            </div>
          </div>
          <div className="h-1 bg-inset rounded-full mt-5 overflow-hidden" aria-hidden="true">
            <div className="h-full bg-accent transition-[width] duration-1000 ease-linear" style={{ width: `${(secondsLeft / Math.max(roundSeconds, secondsLeft, 1)) * 100}%` }} />
          </div>
        </section>
      )}

      {/* Managers */}
      <div className="grid md:grid-cols-2 gap-4 mb-10">
        {[myPlayer, opponent].map((p, idx) => {
          if (!p) return (
            <div key={idx} className="card p-5 border-dashed flex items-center justify-center text-muted min-h-[9rem]">Waiting for opponent…</div>
          )
          const isMe = p.id === user?.id
          const credits = p.credits ?? STARTING_CREDITS
          const role = isMe ? 'You' : p.isComputer ? `Computer on ${difficultyLabel}` : 'Opponent'
          return (
            <section key={p.id} className="card p-5" aria-label={isMe ? 'Your squad' : `${p.username}'s squad`}>
              <div className="flex items-center justify-between gap-3 mb-4">
                <div className="flex items-center gap-3 min-w-0">
                  <Avatar name={p.username} highlight={isMe} />
                  <div className="min-w-0">
                    <div className="font-medium truncate">{p.username}</div>
                    <div className="text-xs text-muted">{role}, {p.teams?.length || 0} of {MAX_TEAMS} teams</div>
                  </div>
                </div>
                <div className="text-right">
                  <div className="score text-3xl">{credits}</div>
                  <div className="text-xs text-muted">credits left</div>
                </div>
              </div>
              <ul className="flex flex-wrap gap-2" aria-label="Teams">
                {(p.teams || []).map(t => (
                  <li key={t.teamId} className="flex items-center gap-1">
                    <TeamChip teamId={t.teamId} />
                    {t.isHome && <Home size={14} className="text-muted" aria-label="Home team" />}
                  </li>
                ))}
                {Array(Math.max(0, MAX_TEAMS - (p.teams?.length || 0))).fill(0).map((_, i) => (
                  <li key={`empty-${i}`} className="h-8 w-12 rounded border border-dashed border-line" aria-hidden="true" />
                ))}
              </ul>
              <div className="h-1 bg-inset rounded-full mt-4 overflow-hidden" aria-hidden="true">
                <div className="h-full bg-ink-2 transition-all duration-500" style={{ width: `${(credits / STARTING_CREDITS) * 100}%` }} />
              </div>
            </section>
          )
        })}
      </div>

      {/* Teams */}
      <SectionHeading aside={`${IPL_TEAMS.filter(t => !myTeamIds.includes(t.id) && !opponentTeamIds.includes(t.id)).length} unsold`}>All teams</SectionHeading>
      <ul className="rows mb-10">
        {IPL_TEAMS.map(team => {
          const ownedByMe = myTeamIds.includes(team.id)
          const ownedByOpp = opponentTeamIds.includes(team.id)
          const isActive = team.id === activeTeamId && isRunning
          const isLoading = loading === `home_${team.id}`
          return (
            <li key={team.id} className={`flex items-center gap-3 px-4 py-2.5 ${isActive ? 'bg-accent/5' : ''}`}>
              <TeamChip teamId={team.id} />
              <div className="flex-1 min-w-0">
                <div className="text-sm font-medium truncate">{team.name}</div>
                <div className="text-xs text-muted">Guide price {team.basePrice}</div>
              </div>
              {ownedByMe ? <span className="tag-win">Yours</span>
                : ownedByOpp ? <span className="tag-neutral">{opponent?.username}</span>
                : isLoading ? <Spinner size="sm" />
                : bothPlayersReady && !myPlayer?.homeTeam ? (
                  <button className="btn-secondary btn-sm" onClick={() => handleHomeTeam(team.id)}>
                    <Home size={14} aria-hidden="true" />Pick as home
                  </button>
                )
                : isActive ? <span className="tag-accent">On the block</span>
                : auctionComplete ? <span className="text-xs text-muted">Unsold</span>
                : <span className="text-xs text-muted">Waiting</span>}
            </li>
          )
        })}
      </ul>

      {auctionLog.length > 0 && (
        <section aria-labelledby="log-heading">
          <SectionHeading id="log-heading">Auction log</SectionHeading>
          <ol className="rows max-h-56 overflow-y-auto text-sm">
            {auctionLog.map((log, i) => (
              <li key={i} className="flex gap-3 px-4 py-2">
                <span className="score text-muted w-6 text-right">{auctionLog.length - i}</span>
                <span className="text-ink-2">{log}</span>
              </li>
            ))}
          </ol>
        </section>
      )}

      <Modal open={showBidModal && !!activeTeamId} onClose={() => setShowBidModal(false)} title={`Bid for ${getTeam(activeTeamId || '').short}`}>
        {activeTeamId && (
          <form onSubmit={e => { e.preventDefault(); handleBid() }}>
            <div className="flex items-center gap-4 mb-5">
              <TeamChip teamId={activeTeamId} size="lg" />
              <div className="text-sm">
                <div className="font-medium text-base">{getTeam(activeTeamId).name}</div>
                <div className="text-ink-2">
                  {highBid ? `Highest bid ${highBid.amount} (${iLead ? 'you' : highBid.username})` : `Guide price ${getTeam(activeTeamId).basePrice}, no bids yet`}. You have {myCredits} credits.
                </div>
                {roundEndsAt && <div className="text-accent">{secondsLeft} seconds left</div>}
              </div>
            </div>

            {bidError && <Alert type="danger" className="mb-4">{bidError}</Alert>}

            <label className="label" htmlFor="bid-amount">Your bid (credits)</label>
            <input
              id="bid-amount"
              className="input score text-3xl"
              type="number"
              inputMode="numeric"
              min={minBid}
              max={myCredits}
              placeholder={`${minBid} or more`}
              value={bidAmounts[activeTeamId] || ''}
              onChange={e => setBidAmounts(p => ({ ...p, [activeTeamId]: e.target.value }))}
              autoFocus
            />
            <div className="flex flex-wrap gap-2 mt-2" aria-label="Quick amounts">
              {quickBids.map(v => (
                <button type="button" key={v} className="btn-secondary btn-sm score" onClick={() => setBidAmounts(p => ({ ...p, [activeTeamId]: String(v) }))}>
                  {v === myCredits ? `All ${v}` : v}
                </button>
              ))}
            </div>

            <p className="text-sm text-ink-2 my-5">
              {opponentName} sees your bid and gets {auction?.extensionSeconds || 10} seconds to beat it. You only pay if you win.
            </p>

            <div className="flex gap-3">
              <button type="button" className="btn-secondary flex-1 py-3" onClick={() => setShowBidModal(false)}>Cancel</button>
              <button type="submit" className="btn-primary flex-1 py-3" disabled={loading === 'bid'}>
                {loading === 'bid' ? <Spinner size="sm" label="Placing bid" /> : 'Place bid'}
              </button>
            </div>
          </form>
        )}
      </Modal>
    </div>
  )
}
