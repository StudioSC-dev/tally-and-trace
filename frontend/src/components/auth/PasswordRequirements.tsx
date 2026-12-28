import { Icon } from '../Icon'
import { PASSWORD_RULES } from './passwordRules'

/** The list under a new password, each rule marked as met or not. */
export function PasswordRequirements({ password }: { password: string }) {
  return (
    <div className="mt-2 space-y-1">
      <p className="text-xs text-body font-medium">Password requirements:</p>
      <ul className="text-xs space-y-1">
        {PASSWORD_RULES.map((rule) => {
          const met = rule.met(password)
          return (
            <li key={rule.label} className={`flex items-center ${met ? 'text-ok' : 'text-muted'}`}>
              <span className="mr-2 inline-flex"><Icon name={met ? 'check' : 'requirement-unmet'} /></span>
              {rule.label}
            </li>
          )
        })}
      </ul>
    </div>
  )
}
