import React, { createContext, useCallback, useContext, useEffect, useState, ReactNode } from 'react'
import { useDispatch } from 'react-redux'
import { authApi, endVisit, endsVisit, User } from '../store/authApi'
import { accountingApi } from '../store/api'
import { beginNewSession, currentSessionGeneration } from '../store/baseQuery'
import type { AppDispatch } from '../store'
import { noteSignedIn } from '../store/pageCode'

interface AuthContextType {
  user: User | null
  isAuthenticated: boolean
  isLoading: boolean
  login: (email: string, password: string) => Promise<void>
  register: (userData: {
    email: string
    password: string
    first_name: string
    last_name: string
    default_currency: string
  }) => Promise<void>
  logout: () => void
  updateUser: (userData: Partial<User>) => Promise<void>
  /** Re-read the current user from the API (e.g. after a main account stops being usable). */
  refreshUser: () => Promise<void>
}

const AuthContext = createContext<AuthContextType | undefined>(undefined)

interface AuthProviderProps {
  children: ReactNode
}

export const AuthProvider: React.FC<AuthProviderProps> = ({ children }) => {
  const [user, setUserState] = useState<User | null>(null)
  // Told at once, before React renders: a move made in the same step already knows who is here (STU-985).
  const setUser = useCallback((next: User | null) => {
    noteSignedIn(next !== null)
    setUserState(next)
  }, [])
  const [isLoading, setIsLoading] = useState(true)
  const dispatch = useDispatch<AppDispatch>()

  // Signed out, or signed in as someone else, in another tab: this tab's visit is over too (STU-970). Nothing is
  // written to storage, so the other tab's session is left as it is.
  const userId = user?.id
  useEffect(() => {
    if (userId === undefined) return
    const onStorage = (event: StorageEvent) => {
      if (!endsVisit(event, userId)) return
      endVisit(dispatch)
      setUser(null)
    }
    window.addEventListener('storage', onStorage)
    return () => window.removeEventListener('storage', onStorage)
  }, [dispatch, setUser, userId])

  // Check for existing token on mount
  useEffect(() => {
    const token = localStorage.getItem('access_token')
    const savedUser = localStorage.getItem('user')
    
    if (token && savedUser) {
      try {
        setUser(JSON.parse(savedUser))
        // A login, logout or cleared session during the check owns the session
        // from then on; the check's late result must not touch it.
        const generation = currentSessionGeneration()
        // Verify token is still valid by fetching current user
        dispatch(authApi.endpoints.getCurrentUser.initiate())
          .unwrap()
          .then((userData: User) => {
            if (generation !== currentSessionGeneration()) return
            setUser(userData)
            localStorage.setItem('user', JSON.stringify(userData))
          })
          .catch(() => {
            if (generation !== currentSessionGeneration()) {
              // Session was cleared meanwhile (not replaced by a new login): reflect it.
              if (!localStorage.getItem('access_token')) setUser(null)
              return
            }
            // Token is invalid, clear everything
            beginNewSession()
            localStorage.removeItem('access_token')
            localStorage.removeItem('user')
            dispatch(accountingApi.util.resetApiState())
            setUser(null)
          })
          .finally(() => {
            setIsLoading(false)
          })
      } catch (error) {
        console.error('AuthContext: Error parsing saved user:', error)
        beginNewSession()
        localStorage.removeItem('access_token')
        localStorage.removeItem('user')
        setUser(null)
        setIsLoading(false)
      }
    } else {
      setUser(null)
      setIsLoading(false)
    }
  }, [dispatch, setUser])

  const login = async (email: string, password: string) => {
    try {
      await dispatch(authApi.endpoints.login.initiate({ email, password })).unwrap()
      // User data will be set by the onQueryStarted callback in authApi
      const userData = await dispatch(authApi.endpoints.getCurrentUser.initiate()).unwrap()
      setUser(userData)
    } catch (error) {
      console.error('Login failed:', error)
      throw error
    }
  }

  const register = async (userData: {
    email: string
    password: string
    first_name: string
    last_name: string
    default_currency: string
  }) => {
    try {
      await dispatch(authApi.endpoints.register.initiate(userData)).unwrap()
      // Registration successful - user needs to verify email before logging in
    } catch (error) {
      console.error('Registration failed:', error)
      throw error
    }
  }

  const logout = () => {
    dispatch(authApi.endpoints.logout.initiate())
    setUser(null)
  }

  const updateUser = async (userData: Partial<User>) => {
    const generation = currentSessionGeneration()
    try {
      const result = await dispatch(authApi.endpoints.updateUser.initiate(userData)).unwrap()
      // The session ended while this saved: its answer belongs to nobody here.
      if (generation !== currentSessionGeneration()) return
      setUser(result)
      localStorage.setItem('user', JSON.stringify(result))
    } catch (error) {
      console.error('Update user failed:', error)
      throw error
    }
  }

  const refreshUser = async () => {
    const generation = currentSessionGeneration()
    try {
      const result = await dispatch(authApi.endpoints.getCurrentUser.initiate(undefined, { forceRefetch: true })).unwrap()
      if (generation !== currentSessionGeneration()) return
      setUser(result)
      localStorage.setItem('user', JSON.stringify(result))
    } catch (error) {
      console.error('Refresh user failed:', error)
    }
  }

  const value: AuthContextType = {
    user,
    isAuthenticated: !!user,
    isLoading,
    login,
    register,
    logout,
    updateUser,
    refreshUser,
  }

  return <AuthContext.Provider value={value}>{children}</AuthContext.Provider>
}

// eslint-disable-next-line react-refresh/only-export-components
export const useAuth = (): AuthContextType => {
  const context = useContext(AuthContext)
  if (context === undefined) {
    throw new Error('useAuth must be used within an AuthProvider')
  }
  return context
}
