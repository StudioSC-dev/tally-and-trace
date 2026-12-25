import type { MinimumDuePreset, MinimumDueRule } from '@tally-trace/shared'
import type { CurrencyCode } from '../../utils/currency'
import { copyRule } from './formRules'

/**
 * The "Minimum due rule" part of the card form: None or a bank preset, with the floor in
 * the card's currency, the annual fee where the rule reads one, and, on BDO, the switch
 * for the footnote that leaves new purchases out of the base.
 */
export function MinimumDueRuleFields({
  rule,
  presets,
  currency,
  onChange,
}: {
  rule: MinimumDueRule | null
  presets: readonly MinimumDuePreset[]
  currency: CurrencyCode
  onChange: (rule: MinimumDueRule | null) => void
}) {
  const preset = presets.find((p) => p.key === rule?.preset)
  const usesAnnualFee = rule !== null && [...rule.floored_terms, ...rule.added_terms].includes('annual_fee_twelfth')
  const isBdo = rule?.preset === 'bdo' || rule?.preset === 'bdo_installment'
  const newPurchasesExcluded = rule?.base_excludes.includes('new_transactions') ?? false

  const pick = (key: string) => {
    const chosen = presets.find((p) => p.key === key)
    onChange(chosen ? copyRule(chosen.rule) : null)
  }

  return (
    <div className="space-y-3 pt-2 border-t border-line" data-testid="minimum-due-rule">
      <div>
        <label className="label" htmlFor="minimum-due-preset">Minimum due rule</label>
        <select
          id="minimum-due-preset"
          value={rule?.preset ?? ''}
          onChange={(e) => pick(e.target.value)}
          className="select-field focus-ring"
          data-testid="minimum-due-preset"
        >
          <option value="">None</option>
          {rule?.preset === 'custom' && <option value="custom">Custom (kept as it is)</option>}
          {presets.map((p) => (
            <option key={p.key} value={p.key}>{p.label}</option>
          ))}
        </select>
        <p className="mt-1 text-xs text-muted">
          How this card's minimum amount due is estimated at each statement.
          {preset && (preset.effective_from
            ? ` Follows the bank's rule from ${preset.effective_from}.`
            : " Follows the bank's statement wording, which gives no effective date.")}
        </p>
      </div>

      {rule && (
        <div>
          <label className="label" htmlFor="minimum-due-floor">Minimum floor ({currency})</label>
          <input
            id="minimum-due-floor"
            type="number"
            step="0.01"
            min={0}
            value={rule.floor[currency] ?? ''}
            onChange={(e) => {
              const rest = Object.fromEntries(Object.entries(rule.floor).filter(([code]) => code !== currency))
              onChange({ ...rule, floor: e.target.value === '' ? rest : { ...rest, [currency]: e.target.value } })
            }}
            className="input-field focus-ring"
            placeholder="0.00"
            data-testid="minimum-due-floor"
          />
          <p className="mt-1 text-xs text-muted">
            The lowest minimum the bank asks for. Left empty, the floor counts as 0.
          </p>
        </div>
      )}

      {rule && usesAnnualFee && (
        <div>
          <label className="label" htmlFor="minimum-due-annual-fee">Annual fee ({currency})</label>
          <input
            id="minimum-due-annual-fee"
            type="number"
            step="0.01"
            min={0}
            value={rule.annual_fee ?? ''}
            onChange={(e) => onChange({ ...rule, annual_fee: e.target.value === '' ? null : e.target.value })}
            className="input-field focus-ring"
            placeholder="0.00"
            data-testid="minimum-due-annual-fee"
          />
          <p className="mt-1 text-xs text-muted">
            One twelfth is added to each minimum. This estimate leaves out finance, late and overlimit fees, so it
            may be below your statement's minimum; adjust the floor or enter the statement's figure.
          </p>
        </div>
      )}

      {rule && isBdo && (
        <label className="tap-target flex items-start gap-2 text-sm text-body">
          <input
            type="checkbox"
            checked={newPurchasesExcluded}
            onChange={(e) =>
              onChange({
                ...rule,
                base_excludes: e.target.checked
                  ? [...rule.base_excludes, 'new_transactions']
                  : rule.base_excludes.filter((x) => x !== 'new_transactions'),
              })
            }
            className="mt-1 h-4 w-4"
            data-testid="minimum-due-new-purchases"
          />
          <span>
            Leave this cycle's new purchases out of the base
            <span className="block text-xs text-muted">
              One reading of a BDO footnote. Off gives the higher, safer minimum.
            </span>
          </span>
        </label>
      )}
    </div>
  )
}
