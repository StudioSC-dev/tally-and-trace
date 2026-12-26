import { useEffect, useId, useMemo, useRef, useState } from 'react'
import { ACCOUNT_TYPE_LABELS, accountPickerGroups, canAddPin, movePin } from '@tally-trace/shared'
import type { Account, PickerGroup, PickerOption, QuickBalanceTile } from '@tally-trace/shared'
import { usePutQuickBalancesMutation } from '../store/api'
import { useSaving } from '../hooks/useSaving'
import type { Kept } from '../hooks/useKept'
import { AccountMark } from './bankLogo/BankMark'
import type { MarkHolder } from './bankLogo/banks'
import { Button } from './Button'
import { Dialog } from './Dialog'
import { DialogHead } from './DialogHead'
import { Icon } from './Icon'
import { Outline, RefreshNotice } from './Kept'
import { FAILED_NOTE, PanelMessage } from './PanelMessage'
import { useUnsaved } from './unsaved'

const saveError = (error: unknown): string => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  return typeof detail === 'string' && detail !== '' ? detail : 'Could not save your quick balances. Try again.'
}

/** What an edit row needs to name an account. */
interface PinInfo extends MarkHolder {
  name: string
}

function groupOptionCount(groups: readonly PickerGroup[]): number {
  return groups.reduce((n, g) => n + g.options.length + groupOptionCount(g.children ?? []), 0)
}

/** What an add option's mark needs: the option's account type, bank and network, or nothing when it carries none. */
const optionMarkHolder = (o: PickerOption): MarkHolder | null =>
  o.accountType === undefined ? null : { account_type: o.accountType, bank: o.bank ?? null, card_network: o.cardNetwork ?? null }

function AddGroups({ groups, onPick }: { groups: readonly PickerGroup[]; onPick: (id: number) => void }) {
  return (
    <>
      {groups.map((g) => (
        <div key={g.key} role="group" aria-label={g.label ?? undefined} data-testid="quick-balance-add-group" data-group={g.key} className="space-y-1">
          {g.label !== null && <p className="text-xs font-semibold text-muted">{g.label}</p>}
          {g.options.map((o) => (
            <Button
              key={String(o.id)}
              variant="secondary"
              data-testid="quick-balance-add-option"
              data-account-id={String(o.id)}
              onClick={() => onPick(Number(o.id))}
              className="min-h-11 w-full justify-start px-3 text-left"
            >
              {/* The bank logo (or the cash mark) and the bank line (STU-819); an account with no bank shows neither mark. */}
              <AccountMark account={optionMarkHolder(o)} size="meta" />
              <span className="min-w-0">
                <span className="block wrap-anywhere">
                  {o.label}
                  {o.hint !== undefined && <span className="ml-2 text-xs font-normal">({o.hint})</span>}
                </span>
                {o.detail !== undefined && o.detail !== '' && (
                  <span className="block text-xs font-normal text-muted" data-testid="quick-balance-add-detail">{o.detail}</span>
                )}
              </span>
            </Button>
          ))}
          {g.children !== undefined && g.children.length > 0 && (
            <div className="space-y-2 pl-3">
              <AddGroups groups={g.children} onPick={onPick} />
            </div>
          )}
        </div>
      ))}
    </>
  )
}

interface Props {
  /** What shows now, in order: where the draft starts. */
  tiles: readonly QuickBalanceTile[]
  /** Whether they were chosen, so that there is something to reset. */
  pinned: boolean
  accounts: Kept<{ items: Account[] }>
  onClose: () => void
}

/** Chooses the accounts in Quick balances and their order. All of it is a draft until Save. */
export function QuickBalancesEditor({ tiles, pinned, accounts: accountsView, onClose }: Props) {
  const titleId = useId()
  const [draft, setDraft] = useState<number[]>(() => tiles.map((t) => t.account_id))
  const [adding, setAdding] = useState(false)
  const [error, setError] = useState<string | null>(null)
  const [put] = usePutQuickBalancesMutation()
  const { saving, save } = useSaving()
  const held = useUnsaved({ values: draft, onClose, safe: saving })
  const [pressed, setPressed] = useState<'save' | 'reset'>('save')
  const panel = useRef<HTMLDivElement>(null)
  /** What takes the focus once a press has taken its own button away: the first of these that can. */
  const focusNext = useRef<readonly string[]>([])

  const accounts = useMemo(() => accountsView.data?.items ?? [], [accountsView.data])
  const info = useMemo(() => {
    const map = new Map<number, PinInfo>(tiles.map((t) => [t.account_id, { name: t.name, account_type: t.account_type, bank: null, card_network: null }]))
    for (const { id, name, account_type, bank, card_network } of accounts) map.set(id, { name, account_type, bank, card_network })
    return map
  }, [accounts, tiles])

  // A pin needs a direct role (not a tag viewer) and an active account, and shows once.
  const addable = useMemo(
    () => accounts.filter((a) => a.my_role !== 'tag_viewer' && a.is_active !== false && !draft.includes(a.id)),
    [accounts, draft],
  )
  const groups = useMemo(() => accountPickerGroups(addable), [addable])
  const canAdd = canAddPin(draft.length)

  useEffect(() => {
    const wanted = focusNext.current
    focusNext.current = []
    for (const id of wanted) {
      const target = panel.current?.querySelector<HTMLElement>(`[data-testid="${id}"]:not([disabled])`)
      if (target) return target.focus()
    }
  })

  const move = (index: number, direction: 'earlier' | 'later') => {
    const id = draft[index]
    setDraft((ids) => movePin(ids, index, direction))
    // At either end its own button is off.
    focusNext.current = [`quick-balance-move-${direction}-${id}`, `quick-balance-move-${direction === 'earlier' ? 'later' : 'earlier'}-${id}`]
  }
  const remove = (index: number) => {
    const next = draft[index + 1] ?? draft[index - 1]
    setDraft((ids) => ids.filter((_, i) => i !== index))
    focusNext.current = [`quick-balance-remove-${next}`, 'quick-balances-add']
  }
  const add = (id: number) => {
    setDraft((ids) => (canAddPin(ids.length) && !ids.includes(id) ? [...ids, id] : ids))
    setAdding(false)
    focusNext.current = ['quick-balances-add', `quick-balance-remove-${id}`]
  }
  const submit = (what: 'save' | 'reset') =>
    void save(async () => {
      setPressed(what)
      setError(null)
      try {
        await put(what === 'reset' ? [] : draft).unwrap()
        onClose()
      } catch (err) {
        setError(saveError(err))
      }
    })

  const choices = () => {
    if (accountsView.data === undefined && (accountsView.failed || accountsView.refused)) {
      return (
        <PanelMessage
          failed
          icon="warning"
          title="Couldn't load accounts"
          note={FAILED_NOTE}
          action={{ label: 'Try again', variant: 'secondary', onClick: accountsView.retry, pending: accountsView.retrying, testId: 'quick-balances-accounts-retry' }}
          testId="quick-balances-accounts-failed"
        />
      )
    }
    if (accountsView.data === undefined) return <Outline label="Loading accounts" testId="quick-balances-accounts-pending" />
    return (
      <>
        <RefreshNotice of={[accountsView]} />
        {groupOptionCount(groups) === 0 ? <p className="text-sm text-muted">No other accounts to add.</p> : <AddGroups groups={groups} onPick={add} />}
      </>
    )
  }

  return (
    <Dialog values={held} busy={saving} aria-labelledby={titleId} className="dialog-fit flex flex-col" data-testid="quick-balances-editor">
      <DialogHead className="flex items-center justify-between gap-4 px-4 py-3 sm:px-6">
        <h2 id={titleId} className="text-lg font-semibold text-ink">Quick balances</h2>
        <Button variant="secondary" onClick={held.close} disabled={saving} className="min-h-11" data-testid="quick-balances-close">Close</Button>
      </DialogHead>
      {/* While it saves, the draft can't be changed. */}
      <div ref={panel} className="min-h-0 flex-1 space-y-4 overflow-y-auto overscroll-contain px-4 pb-4 sm:px-6" inert={saving}>
        <p className="text-sm text-muted">Choose up to 6 accounts and put them in order.</p>
        <ul className="divide-y divide-line" data-testid="quick-balances-draft">
          {draft.map((id, index) => {
            const account = info.get(id)
            const name = account?.name ?? `Account ${id}`
            return (
              <li key={id} data-testid="quick-balance-edit-row" data-account-id={id} className="flex items-center gap-1 py-2">
                <div className="min-w-0 flex-1">
                  <p className="line-clamp-2 text-sm font-medium wrap-anywhere text-ink" data-testid="quick-balance-edit-name">{name}</p>
                  {account && (
                    <p className="flex flex-wrap items-center gap-x-2 text-xs text-muted" data-account-name-line>
                      {ACCOUNT_TYPE_LABELS[account.account_type]}
                      <AccountMark account={account} size="meta" />
                    </p>
                  )}
                </div>
                <Button variant="quiet" data-testid={`quick-balance-move-earlier-${id}`} aria-label={`Move ${name} earlier`} disabled={index === 0} onClick={() => move(index, 'earlier')} className="size-11 shrink-0 px-0">
                  <Icon name="caret-up" />
                </Button>
                <Button variant="quiet" data-testid={`quick-balance-move-later-${id}`} aria-label={`Move ${name} later`} disabled={index === draft.length - 1} onClick={() => move(index, 'later')} className="size-11 shrink-0 px-0">
                  <Icon name="caret-down" />
                </Button>
                <Button variant="quiet" data-testid={`quick-balance-remove-${id}`} aria-label={`Remove ${name}`} onClick={() => remove(index)} className="size-11 shrink-0 px-0">
                  <Icon name="close" />
                </Button>
              </li>
            )
          })}
        </ul>
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" data-testid="quick-balances-add" disabled={!canAdd} aria-expanded={adding && canAdd} onClick={() => setAdding((open) => !open)} className="min-h-11">
            <Icon name="add" />
            Add account
          </Button>
          <span className="text-sm text-muted" data-testid="quick-balances-count">
            {draft.length} of 6{canAdd ? '' : ' (the most you can pin)'}
          </span>
        </div>
        {adding && canAdd && <div className="space-y-3 border-t border-line pt-3" data-testid="quick-balances-add-panel">{choices()}</div>}
      </div>
      <div className="space-y-2 border-t border-line px-4 py-3 sm:px-6">
        {error !== null && <p className="text-sm text-danger" role="alert" data-testid="quick-balances-save-error">{error}</p>}
        <div className="flex gap-3">
          {pinned && (
            <Button variant="secondary" className="min-h-11" data-testid="quick-balances-reset" disabled={saving && pressed !== 'reset'} pending={saving && pressed === 'reset'} onClick={() => submit('reset')}>
              Reset to defaults
            </Button>
          )}
          <Button variant="primary" className="min-h-11 flex-1" data-testid="quick-balances-save" disabled={saving && pressed !== 'save'} pending={saving && pressed === 'save'} onClick={() => submit('save')}>
            Save
          </Button>
        </div>
      </div>
    </Dialog>
  )
}
