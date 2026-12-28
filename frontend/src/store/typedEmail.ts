// The email typed on the sign-in page, for the forgot password page. Held in memory only: never in an address.
let typed = ''

export const keepTypedEmail = (email: string): void => {
  typed = email
}

export const typedEmail = (): string => typed
