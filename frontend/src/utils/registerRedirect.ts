export const REGISTER_SUCCESS_MESSAGE =
  'Registration successful! Please check your email to verify your account before logging in.'

export type RegisterRedirect = { to: '/login'; search: { message: string } }

/** Where the sign-up page goes once registration succeeds. */
export function redirectAfterRegister(navigate: (options: RegisterRedirect) => unknown): void {
  navigate({ to: '/login', search: { message: REGISTER_SUCCESS_MESSAGE } })
}
