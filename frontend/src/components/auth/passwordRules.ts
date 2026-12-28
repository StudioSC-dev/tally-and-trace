/** What a new password needs, as the server checks it (backend/app/core/password.py), for the sign-up and reset forms. */
export const PASSWORD_RULES: readonly { label: string; met: (password: string) => boolean }[] = [
  { label: 'At least 8 characters', met: (password) => password.length >= 8 },
  { label: 'One uppercase letter', met: (password) => /[A-Z]/.test(password) },
  { label: 'One lowercase letter', met: (password) => /[a-z]/.test(password) },
  { label: 'One number', met: (password) => /\d/.test(password) },
  { label: 'One special character (!@#$%^&*().-_+=)', met: (password) => /[!@#$%^&*()._+\-=]/.test(password) },
]

export const meetsPasswordRules = (password: string): boolean => PASSWORD_RULES.every((rule) => rule.met(password))
