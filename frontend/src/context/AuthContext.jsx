import React, { createContext, useContext, useState, useEffect } from 'react'
import { api } from '../utils/api'

const AuthContext = createContext(null)

export function AuthProvider({ children }) {
  const [user, setUser] = useState(() => {
    try { return JSON.parse(localStorage.getItem('ipl_user')) } catch { return null }
  })
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    const token = localStorage.getItem('ipl_token')
    if (token) {
      api.get('/auth/me')
        .then(r => { setUser(r.data.user); localStorage.setItem('ipl_user', JSON.stringify(r.data.user)) })
        .catch((err) => {
          // Only a rejected token means "logged out". A network error or slow server keeps the saved login.
          if (err.response?.status === 401) {
            localStorage.removeItem('ipl_token'); localStorage.removeItem('ipl_user'); setUser(null)
          }
        })
        .finally(() => setLoading(false))
    } else {
      setLoading(false)
    }
  }, [])

  // Keeps the token and user so a page reload stays logged in.
  const saveLogin = (data) => {
    localStorage.setItem('ipl_token', data.token)
    localStorage.setItem('ipl_user', JSON.stringify(data.user))
    setUser(data.user)
    return data.user
  }

  const login = async (username, password) => saveLogin((await api.post('/auth/login', { username, password })).data)

  const register = async (username, password) => saveLogin((await api.post('/auth/register', { username, password })).data)

  // A temporary account with a random name and no password. The server ends it after 24 hours.
  const loginAsGuest = async () => saveLogin((await api.post('/auth/guest', {})).data)

  const logout = () => {
    localStorage.removeItem('ipl_token')
    localStorage.removeItem('ipl_user')
    setUser(null)
  }

  const refreshUser = async () => {
    const r = await api.get('/auth/me')
    setUser(r.data.user)
    localStorage.setItem('ipl_user', JSON.stringify(r.data.user))
    return r.data.user
  }

  return (
    <AuthContext.Provider value={{ user, loading, login, register, loginAsGuest, logout, refreshUser, setUser }}>
      {children}
    </AuthContext.Provider>
  )
}

export const useAuth = () => useContext(AuthContext)
