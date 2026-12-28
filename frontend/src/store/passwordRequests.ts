// The two requests of a forgotten password. Plain `fetch`, not RTK Query: that keeps what a request was sent, and what
// it answered, in the app's store, and these carry a reset token and a password. Neither ever answers 401.
import { API_BASE } from './baseQuery'

/** `status` is null when no answer came. */
export type PasswordReply = { ok: true } | { ok: false; status: number | null; detail?: unknown }

async function post(path: string, body: Record<string, string>): Promise<PasswordReply> {
  try {
    const response = await fetch(`${API_BASE}/auth/${path}`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    })
    if (response.ok) return { ok: true }
    const reply = (await response.json().catch(() => null)) as { detail?: unknown } | null
    return { ok: false, status: response.status, detail: reply?.detail }
  } catch {
    return { ok: false, status: null }
  }
}

export const forgotPassword = (email: string): Promise<PasswordReply> => post('forgot-password', { email })

export const resetPassword = (token: string, newPassword: string): Promise<PasswordReply> =>
  post('reset-password', { token, new_password: newPassword })
