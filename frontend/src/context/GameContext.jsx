import React, { createContext, useContext, useState, useEffect, useCallback, useRef } from 'react'
import { api, getSocket, disconnectSocket } from '../utils/api'
import { useAuth } from './AuthContext'

const GameContext = createContext(null)
const NOTIFICATION_TTL_MS = 2500
const MAX_NOTIFICATIONS = 3

export function GameProvider({ children }) {
  const { user } = useAuth()
  const [session, setSession] = useState(null)
  const [matches, setMatches] = useState([])
  // From the same response: every bonus in this game (home team in the playoffs isn't tied to one
  // match) and which points rules it uses.
  const [matchInfo, setMatchInfo] = useState({ bonuses: [], rules: null })
  const [loading, setLoading] = useState(false)
  const [auctionLog, setAuctionLog] = useState([])
  const [notifications, setNotifications] = useState([])
  // A counter, not Date.now(): two toasts in the same millisecond would share an id and one would get stuck.
  const nextNotificationId = useRef(0)

  const addNotification = useCallback((msg, type = 'info') => {
    const id = ++nextNotificationId.current
    setNotifications(prev => [...prev.slice(-(MAX_NOTIFICATIONS - 1)), { id, msg, type }])
    setTimeout(() => setNotifications(prev => prev.filter(n => n.id !== id)), NOTIFICATION_TTL_MS)
  }, [])

  const fetchSession = useCallback(async () => {
    if (!user) return
    try {
      const r = await api.get('/game/session')
      setSession(r.data.session)
      return r.data.session
    } catch (err) {
      console.error('Failed to fetch session', err)
    }
  }, [user])

  const fetchMatches = useCallback(async (sessionId) => {
    if (!sessionId) return
    try {
      const r = await api.get(`/game/matches/${sessionId}`)
      setMatches(r.data.matches)
      setMatchInfo({ bonuses: r.data.bonuses || [], rules: r.data.rules || null })
      return r.data.matches
    } catch (err) {
      console.error('Failed to fetch matches', err)
    }
  }, [])

  useEffect(() => {
    if (user) fetchSession()
  }, [user, fetchSession])

  // Drop the socket when the logged-in user changes so it never carries a stale identity.
  useEffect(() => {
    if (!user) { setSession(null); setMatches([]); setMatchInfo({ bonuses: [], rules: null }) }
    return () => disconnectSocket()
  }, [user?.id])

  useEffect(() => {
    if (session?.session?.id) {
      fetchMatches(session.session.id)

      // Socket.io setup
      const socket = getSocket()
      if (!socket.connected) socket.connect()

      // Identity comes from the JWT in the socket handshake; the server checks membership.
      const join = () => socket.emit('join-session', { sessionId: session.session.id })
      join()
      socket.on('connect', join) // re-join after reconnects

      socket.on('join-error', (data) => {
        console.warn('Realtime join rejected:', data?.error)
      })

      socket.on('auction-update', (data) => {
        setAuctionLog(prev => [data.message, ...prev.slice(0, 19)])
        addNotification(data.message, 'success')
        fetchSession()
      })

      socket.on('match-result', (data) => {
        addNotification(data.message, 'success')
        fetchSession()
        fetchMatches(session.session.id)
      })

      socket.on('player-joined', (data) => {
        addNotification(`${data.username} joined the game!`, 'info')
        fetchSession()
      })

      socket.on('state-update', (data) => {
        if (data?.event === 'player-left') {
          addNotification(`${data.username} left the game. Their teams stay in play, so you keep scoring.`, 'info')
        }
        fetchSession()
        fetchMatches(session.session.id)
      })

      return () => {
        socket.off('connect', join)
        socket.off('join-error')
        socket.off('auction-update')
        socket.off('match-result')
        socket.off('player-joined')
        socket.off('state-update')
      }
    }
  }, [session?.session?.id, user, addNotification, fetchSession, fetchMatches])

  const createSession = async () => {
    setLoading(true)
    try {
      const r = await api.post('/game/session')
      setSession(r.data.session)
      return r.data.session
    } finally { setLoading(false) }
  }

  // While logged in without a game, listen on the private channel for "match-found" so a player
  // waiting in matchmaking is taken to their game straight away (the 2 s check-in is the backup).
  useEffect(() => {
    if (!user || session) return
    const socket = getSocket()
    if (!socket.connected) socket.connect()
    const onMatch = () => { fetchSession() }
    socket.on('match-found', onMatch)
    return () => { socket.off('match-found', onMatch) }
  }, [user, session, fetchSession])

  // Matchmaking ("Find an opponent"). The server decides who is paired; these only ask to start,
  // check in (every 2 s while searching) or stop. A returned session means a match was found.
  const findOpponent = async () => {
    const r = await api.post('/game/matchmaking/join')
    if (r.data.session) setSession(r.data.session)
    return r.data
  }

  const checkSearch = async () => {
    const r = await api.get('/game/matchmaking/status')
    if (r.data.session) setSession(r.data.session)
    return r.data
  }

  const stopSearching = async () => {
    try { await api.post('/game/matchmaking/leave') } catch { /* dropped after 10 s anyway */ }
  }

  // A game against the computer: 'easy' | 'normal' | 'hard'. The computer plays on the server.
  const createComputerSession = async (difficulty) => {
    setLoading(true)
    try {
      const r = await api.post('/game/session/computer', { difficulty })
      setSession(r.data.session)
      return r.data.session
    } finally { setLoading(false) }
  }

  const joinSession = async (inviteCode) => {
    setLoading(true)
    try {
      const r = await api.post('/game/session/join', { inviteCode })
      setSession(r.data.session)
      return r.data.session
    } finally { setLoading(false) }
  }

  const leaveSession = async () => {
    setLoading(true)
    try {
      await api.post('/game/session/leave')
      setSession(null)
      setMatches([])
      setMatchInfo({ bonuses: [], rules: null })
      setAuctionLog([])
      return true
    } finally { setLoading(false) }
  }

  const selectHomeTeam = async (sessionId, teamId) => {
    const r = await api.post('/game/home-team', { sessionId, teamId })
    setSession(r.data.session)
    return r.data
  }

  const placeBid = async (sessionId, teamId, amount) => {
    const r = await api.post('/game/bid', { sessionId, teamId, amount: Number(amount) })
    setSession(r.data.session)
    return r.data
  }

  // Skip the team on the block. The other player only sees that you've decided, not how.
  const passTeam = async (sessionId, teamId) => {
    const r = await api.post('/game/pass', { sessionId, teamId })
    setSession(r.data.session)
    return r.data
  }

  const finalizeAuction = async (sessionId) => {
    const r = await api.post('/game/finalize-auction', { sessionId })
    setSession(r.data.session)
    return r.data
  }

  // Applies the OFFICIAL result; the server decides the winner. Realtime events come from the server.
  const processMatch = async (sessionId, matchId) => {
    const r = await api.post('/game/process-match', { sessionId, matchId })
    setSession(r.data.session)
    await fetchMatches(sessionId)
    return r.data
  }

  // When you own both teams in a match, pick the side you play; your opponent gets the other.
  // The server only allows the owner, and only before match day.
  const chooseSide = async (sessionId, matchId, chosenTeamId) => {
    const r = await api.post('/game/match-choice', { sessionId, matchId, chosenTeamId })
    setSession(r.data.session)
    await fetchMatches(sessionId)
    return r.data
  }

  // Admin only (enforced server-side): record an official result when the live feed has none.
  const adminSetMatchResult = async (matchId, winnerTeamId, isDraw = false) => {
    const body = isDraw ? { matchId, isDraw: true } : { matchId, winnerTeamId }
    const r = await api.post('/game/admin/match-result', body)
    if (session?.session?.id) await fetchMatches(session.session.id)
    return r.data
  }

  // Stage or toss for a match, when neither the schedule nor the live feed has it. Never overwrites.
  const adminSetMatchInfo = async (matchId, info) => {
    const r = await api.post('/game/admin/match-info', { matchId, ...info })
    return r.data
  }

  return (
    <GameContext.Provider value={{
      session, matches, bonuses: matchInfo.bonuses, rules: matchInfo.rules, loading, auctionLog, notifications,
      fetchSession, fetchMatches, createSession, createComputerSession, joinSession,
      findOpponent, checkSearch, stopSearching,
      leaveSession,
      selectHomeTeam, placeBid, passTeam, finalizeAuction, processMatch, chooseSide,
      adminSetMatchResult, adminSetMatchInfo, addNotification,
    }}>
      {children}
    </GameContext.Provider>
  )
}

export const useGame = () => useContext(GameContext)
