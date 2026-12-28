import { useState } from 'react'
import { useNavigate } from '@tanstack/react-router'
import { useConfirm } from '../../hooks/useConfirm'
import { useDeleteAccountMutation } from '../../store/api'
import type { Account } from '../../store/api'
import { lastChoices } from '../../store/places'
import { isAccountActive } from '../../utils/accountActive'
import { AccountForm } from '../accountForm/AccountForm'
import { Icon } from '../Icon'
import { Menu, MenuAction } from '../Menu'
import { ShareDialog } from '../ShareDialog'

interface AccountActionsProps {
  account: Account
  /** Every account, for the form's own choices. */
  accounts: readonly Account[]
  /** A change of Active is under way. */
  saving: boolean
  onToggleActive: () => void
}

/** What the caller may do with the account, in one menu. Nothing when they may do none of it. */
export function AccountActions({ account, accounts, saving, onToggleActive }: AccountActionsProps) {
  const { can_edit_settings: mayEdit, can_manage_shares: mayShare, can_delete: mayDelete } = account.permissions
  const navigate = useNavigate()
  const askConfirm = useConfirm()
  const [deleteAccount] = useDeleteAccountMutation()
  // As the account was when the form opened, so that a refresh doesn't change it under the person.
  const [editing, setEditing] = useState<Account | null>(null)
  const [sharing, setSharing] = useState(false)

  const remove = async () => {
    // The delete runs from the question, so a refusal stays there with the server's reason.
    const deleted = await askConfirm({
      title: `Delete ${account.name}?`,
      message: `Are you sure you want to delete ${account.name}?`,
      confirmLabel: 'Delete account',
      action: () => deleteAccount(account.id).unwrap(),
      errorFallback: 'Could not delete the account. Please try again.',
    })
    if (deleted) await navigate({ to: '/accounts', search: () => lastChoices('/accounts') })
  }

  return (
    <>
      {(mayEdit || mayShare || mayDelete) && (
        <Menu
          iconOnly
          aria-label="Account actions"
          trigger={<Icon name="more" />}
          triggerClassName="tap-target focus-ring flex size-11 items-center justify-center rounded border border-line text-body hover:bg-sunken hover:text-ink"
          data-testid="account-actions"
        >
          {mayEdit && <MenuAction onAction={() => setEditing(account)}>Edit account</MenuAction>}
          {mayShare && <MenuAction onAction={() => setSharing(true)}>Share account</MenuAction>}
          {mayDelete && <MenuAction onAction={onToggleActive} disabled={saving}>{isAccountActive(account) ? 'Make inactive' : 'Make active'}</MenuAction>}
          {mayDelete && <MenuAction onAction={() => void remove()}>Delete account</MenuAction>}
        </Menu>
      )}
      {/* The page reads the account again after every save, so the form has nothing to ask for. */}
      {editing && <AccountForm account={editing} accounts={accounts} onClose={() => setEditing(null)} onSaved={async () => undefined} />}
      {sharing && <ShareDialog account={account} onClose={() => setSharing(false)} />}
    </>
  )
}
