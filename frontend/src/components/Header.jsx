import React from 'react'
import { Link, NavLink, useNavigate } from 'react-router-dom'
import { CalendarDays, DoorOpen, Gavel, LayoutDashboard, LogOut, Moon, Play, Shield, Sun, Swords, Trophy } from 'lucide-react'
import { useAuth } from '../context/AuthContext'
import { useGame } from '../context/GameContext'
import { useTheme } from '../context/ThemeContext'
import { sessionScore } from '../utils/matches'

// The app shell (Phase 5): a glass top bar, an icon sidebar on wider screens and a bottom tab bar
// on phones. All three read the same list of destinations, which follows what you're doing.
// Season picks are always there, whatever game you're in. Later phases add Predictions and Leagues.

export function useNavItems() {
  const { user } = useAuth()
  const { session } = useGame()
  const status = session?.session?.status
  const items = []
  if (status === 'active') {
    items.push(
      { to: '/game/dashboard', label: 'Dashboard', short: 'Home', icon: LayoutDashboard },
      { to: '/game/matches', label: 'Fixtures', short: 'Fixtures', icon: CalendarDays },
      { to: '/game/h2h', label: 'Head-to-head', short: 'Rival', icon: Swords },
    )
  } else if (status === 'auction') {
    items.push({ to: '/auction', label: 'Auction', short: 'Auction', icon: Gavel })
  } else {
    items.push({ to: '/lobby', label: 'Play', short: 'Play', icon: Play })
  }
  items.push({ to: '/season', label: 'Season', short: 'Season', icon: Trophy })
  if (user?.role === 'admin') items.push({ to: '/admin', label: 'Admin', short: 'Admin', icon: Shield })
  return items
}

export function Wordmark({ className = '' }) {
  return (
    <span className={`display text-2xl whitespace-nowrap ${className}`}>
      Strategy <span className="text-accent shine-text">Arena</span>
    </span>
  )
}

export function ThemeToggle() {
  const { theme, toggleTheme } = useTheme()
  const next = theme === 'dark' ? 'light' : 'dark'
  return (
    <button onClick={toggleTheme} className="btn-ghost p-2" aria-label={`Switch to ${next} theme`} title={`Switch to ${next} theme`}>
      {theme === 'dark' ? <Sun size={18} aria-hidden="true" /> : <Moon size={18} aria-hidden="true" />}
    </button>
  )
}

// Icon sidebar, md screens and up.
export function SideRail() {
  const items = useNavItems()
  return (
    <nav aria-label="Main" className="glass hidden md:flex fixed left-3 top-3 bottom-3 z-40 w-[76px] rounded-card flex-col items-center gap-1.5 py-3">
      <Link to="/lobby" aria-label="Strategy Arena home" className="glass display text-xl mb-3 mt-1 w-11 h-11 rounded-[12px] flex items-center justify-center">
        <span>S<span className="text-accent shine-text">A</span></span>
      </Link>
      {items.map(({ to, label, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          title={label}
          className={({ isActive }) => `w-[60px] flex flex-col items-center gap-1 py-2 rounded-[12px] text-[11px] leading-tight text-center transition-colors ${
            isActive ? 'btn-secondary p-0 py-2 text-ink font-medium' : 'text-muted hover:text-ink'
          }`}
        >
          {({ isActive }) => (
            <>
              <Icon size={20} className={isActive ? 'text-accent' : ''} aria-hidden="true" />
              <span>{label}</span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  )
}

// Bottom tab bar, phones. Hidden when there is only one place to go.
export function TabBar() {
  const items = useNavItems()
  if (items.length < 2) return null
  return (
    <nav aria-label="Main" className="glass md:hidden fixed bottom-3 inset-x-3 z-40 rounded-card flex justify-around px-1.5 py-1.5">
      {items.map(({ to, short, icon: Icon }) => (
        <NavLink
          key={to}
          to={to}
          className={({ isActive }) => `flex-1 flex flex-col items-center gap-0.5 py-1.5 rounded-[12px] text-[11px] transition-colors ${
            isActive ? 'text-ink font-medium bg-[var(--glass-strong)]' : 'text-muted'
          }`}
        >
          {({ isActive }) => (
            <>
              <Icon size={20} className={isActive ? 'text-accent' : ''} aria-hidden="true" />
              <span>{short}</span>
            </>
          )}
        </NavLink>
      ))}
    </nav>
  )
}

// Glass top bar: logo, score during a season, theme, your name, leave and log out.
export default function Header() {
  const { user, logout } = useAuth()
  const { session, matches, bonuses, leaveSession } = useGame()
  const navigate = useNavigate()

  const status = session?.session?.status
  const inGame = !!user && status === 'active'
  const canLeave = !!user && !!session && ['waiting', 'auction', 'active'].includes(status)
  const opponent = session?.players?.find(p => p.id !== user?.id)
  const score = sessionScore(matches, user?.id, bonuses)

  const handleLogout = async () => {
    // A guest account has no password, so logging out is final. Leave the game too,
    // so the opponent isn't left waiting for someone who can't come back.
    if (user?.role === 'guest') {
      const message = canLeave
        ? "Log out of this guest account? You can't come back to it, so you'll also leave your game."
        : "Log out of this guest account? You can't come back to it."
      if (!window.confirm(message)) return
      if (canLeave) {
        try { await leaveSession() } catch { /* still log out */ }
      }
    }
    logout()
    navigate('/login')
  }

  const handleLeave = async () => {
    // What happens depends on the game; the server applies the same rules.
    const message = session?.session?.vsComputer ? 'Leave this game against the computer? It ends the game.'
      : status !== 'active' ? "Leave this game? The season hasn't started, so it ends the game for both of you."
      : opponent?.left ? 'Leave this game? Your opponent has already left, so this ends it.'
      : `Leave this game? You stop playing, but your teams stay in play so ${opponent?.username || 'your opponent'} keeps scoring.`
    if (!window.confirm(message)) return
    try {
      await leaveSession()
      navigate('/lobby')
    } catch { /* the request error shows as a notification */ }
  }

  return (
    <header className="glass sticky top-3 z-30 mx-3 md:ml-[100px] md:mr-3 mt-3 rounded-[16px]">
      <div className="px-3 sm:px-4 h-14 flex items-center justify-between gap-3">
        <Link to={user ? '/lobby' : '/login'} aria-label="Strategy Arena home" className="min-w-0">
          <Wordmark />
        </Link>

        <div className="flex items-center gap-1">
          {inGame && (
            <div className="hidden sm:flex items-center gap-2 text-sm mr-2" aria-label={`Score: you ${score.me}, ${opponent?.username || 'opponent'} ${score.them}`}>
              <span className="text-muted">You</span>
              <span className="score text-xl">{score.me}<span className="text-muted mx-1">–</span>{score.them}</span>
              <span className="text-muted truncate max-w-[8rem]">{opponent?.username}</span>
            </div>
          )}
          <ThemeToggle />
          {user && (
            <>
              <span className="hidden lg:inline text-sm text-ink-2 px-2 max-w-[10rem] truncate">{user.username}</span>
              {canLeave && (
                <button onClick={handleLeave} className="btn-ghost p-2 sm:px-3" aria-label="Leave game">
                  <DoorOpen size={18} aria-hidden="true" /><span className="hidden sm:inline">Leave</span>
                </button>
              )}
              <button onClick={handleLogout} className="btn-ghost p-2 sm:px-3" aria-label="Log out">
                <LogOut size={18} aria-hidden="true" /><span className="hidden sm:inline">Log out</span>
              </button>
            </>
          )}
        </div>
      </div>
    </header>
  )
}
