import { createApi } from '@reduxjs/toolkit/query/react'
import { baseQueryWithReauth, beginNewSession, currentSessionGeneration } from './baseQuery'
import type { ThunkDispatch, UnknownAction } from '@reduxjs/toolkit'
import { accountingApi } from './api'

// Re-export auth types from shared so existing imports continue to work
export type {
  User,
  LoginRequest,
  RegisterRequest,
  RegisterResponse,
  TokenResponse,
  UpdateUserRequest,
} from '@tally-trace/shared'

import type {
  User,
  LoginRequest,
  RegisterRequest,
  RegisterResponse,
  TokenResponse,
  UpdateUserRequest,
} from '@tally-trace/shared'

/** The stored user's id and email, or null when there is none to read. */
function storedUser(value: string | null): { id?: number; email?: string } | null {
  try {
    return value === null ? null : (JSON.parse(value) as { id?: number; email?: string } | null)
  } catch {
    return null
  }
}

/** Whether a change another tab made to storage ends the visit of the user `userId`: signed out, or someone else. */
export function endsVisit({ key, newValue }: StorageEvent, userId: number): boolean {
  if (key === null) return true
  if (key === 'access_token') return newValue === null
  return key === 'user' && storedUser(newValue)?.id !== userId
}

/** The end of a signed-in visit in this tab: late answers are dropped and nothing cached stays. */
export function endVisit(dispatch: ThunkDispatch<unknown, unknown, UnknownAction>): void {
  beginNewSession()
  dispatch(authApi.util.resetApiState())
  dispatch(accountingApi.util.resetApiState())
}

// ─── Auth API ─────────────────────────────────────────────────────────────────

export const authApi = createApi({
  reducerPath: 'authApi',
  baseQuery: baseQueryWithReauth,
  // See store/api.ts: invalidation runs inside the save's own settle (STU-335).
  invalidationBehavior: 'immediately',
  tagTypes: ['User'],
  endpoints: (builder) => ({
    // Register new user
    register: builder.mutation<RegisterResponse, RegisterRequest>({
      query: (userData) => ({
        url: 'auth/register',
        method: 'POST',
        body: userData,
      }),
    }),

    // Login user
    login: builder.mutation<TokenResponse, LoginRequest>({
      query: (credentials) => ({
        url: 'auth/login',
        method: 'POST',
        body: credentials,
      }),
      async onQueryStarted(credentials, { dispatch, queryFulfilled }) {
        beginNewSession()
        try {
          const { data } = await queryFulfilled
          beginNewSession()
          // A new session must never see the previous user's cached data, and
          // requests still in flight from that session are aborted by the reset.
          dispatch(accountingApi.util.resetApiState())
          // Another tab must not use this token under someone else's name: the stored user goes first.
          const saved = storedUser(localStorage.getItem('user'))
          if (saved?.email?.toLowerCase() !== credentials.email.toLowerCase()) localStorage.removeItem('user')
          localStorage.setItem('access_token', data.access_token)
          // The refresh token is NOT stored in JS — it arrives as an httpOnly cookie
          // the browser holds and sends automatically. data.refresh_token is present
          // only for native clients and is deliberately ignored here.
          // Fetch user data after successful login
          dispatch(authApi.endpoints.getCurrentUser.initiate())
        } catch (error) {
          console.error('Login failed:', error)
        }
      },
    }),

    // Get current user
    getCurrentUser: builder.query<User, void>({
      query: () => 'auth/me',
      providesTags: ['User'],
      async onQueryStarted(_, { queryFulfilled }) {
        const generation = currentSessionGeneration()
        try {
          const { data } = await queryFulfilled
          // A late answer from an ended session must not put its user back.
          if (generation === currentSessionGeneration()) localStorage.setItem('user', JSON.stringify(data))
        } catch (error) {
          console.error('Failed to get current user:', error)
        }
      },
    }),

    // Update current user
    updateUser: builder.mutation<User, UpdateUserRequest>({
      query: (userData) => ({
        url: 'auth/me',
        method: 'PUT',
        body: userData,
      }),
      invalidatesTags: ['User'],
    }),

    // Logout user
    logout: builder.mutation<void, void>({
      query: () => ({
        url: 'auth/logout',
        method: 'POST',
        // No body: the server reads the refresh token from the cookie and clears it.
        body: {},
      }),
      async onQueryStarted(_, { dispatch }) {
        localStorage.removeItem('access_token')
        localStorage.removeItem('refresh_token') // legacy key cleanup
        localStorage.removeItem('user')
        // Clear all cached data
        endVisit(dispatch)
      },
    }),

    // Resend verification email
    resendVerification: builder.mutation<{ message: string }, { email: string }>({
      query: (data) => ({
        url: 'auth/resend-verification',
        method: 'POST',
        body: data,
      }),
    }),

    // Verify email
    verifyEmail: builder.mutation<{ message: string }, { token: string }>({
      query: (data) => ({
        url: 'auth/verify-email',
        method: 'POST',
        body: data,
      }),
    }),

    // Complete onboarding
    completeOnboarding: builder.mutation<User, void>({
      query: () => ({
        url: 'auth/complete-onboarding',
        method: 'PATCH',
      }),
      invalidatesTags: ['User'],
      async onQueryStarted(_, { dispatch, queryFulfilled }) {
        const generation = currentSessionGeneration()
        try {
          const { data } = await queryFulfilled
          if (generation !== currentSessionGeneration()) return
          localStorage.setItem('user', JSON.stringify(data))
          // Refetch user to update state
          dispatch(authApi.endpoints.getCurrentUser.initiate())
        } catch (error) {
          console.error('Failed to complete onboarding:', error)
        }
      },
    }),
  }),
})

export const {
  useRegisterMutation,
  useLoginMutation,
  useGetCurrentUserQuery,
  useUpdateUserMutation,
  useLogoutMutation,
  useResendVerificationMutation,
  useVerifyEmailMutation,
  useCompleteOnboardingMutation,
} = authApi
