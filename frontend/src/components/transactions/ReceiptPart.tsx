import { isOwnerFull } from '@tally-trace/shared'
import { Button } from '../Button'
import type { Transaction } from '../../store/api'
import type { TransactionDialogs } from './useTransactionDialogs'

// A receipt or invoice given as an external link: an http(s) URL only, so a stored
// upload (shown as `/api/...`) or any other scheme is never rendered as a link.
const externalLink = (value: string | null | undefined): string | null => {
  if (!value) return null
  try {
    const url = new URL(value)
    return url.protocol === 'https:' || url.protocol === 'http:' ? url.href : null
  } catch {
    return null
  }
}

/** An entry's receipt: the links it was given, seeing and downloading the stored one, and adding or replacing it. */
export function ReceiptPart({ transaction, dialogs }: { transaction: Transaction; dialogs: TransactionDialogs }) {
  const {
    isReceiptLoading,
    receipt,
    receiptError,
    isReceiptUploading,
    receiptFile,
    setReceiptFile,
    receiptUploadError,
    setReceiptUploadError,
    receiptUploaded,
    setReceiptUploaded,
    receiptInputKey,
    actionBusy,
    actionPermissions,
    handleUploadReceipt,
    handleViewReceipt,
  } = dialogs
  if (!isOwnerFull(transaction)) return null
  return (
    <>
      {externalLink(transaction.receipt_url) && (
        <a
          href={externalLink(transaction.receipt_url) ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="receipt-link"
          className="block text-sm text-ink underline break-all"
        >
          Open receipt link
        </a>
      )}
      {externalLink(transaction.invoice_url) && (
        <a
          href={externalLink(transaction.invoice_url) ?? undefined}
          target="_blank"
          rel="noopener noreferrer"
          data-testid="invoice-link"
          className="block text-sm text-ink underline break-all"
        >
          Open invoice link
        </a>
      )}
      {actionPermissions.can_edit && (
        <div className="space-y-2">
          <label htmlFor="receipt-file" className="block text-sm font-medium text-body">
            {transaction.receipt_url ? 'Replace receipt' : 'Add a receipt'}
          </label>
          <div className="flex flex-col gap-2 sm:flex-row sm:items-center">
            <input
              key={receiptInputKey}
              id="receipt-file"
              type="file"
              accept=".jpg,.jpeg,.png,.pdf,.doc,.docx"
              data-testid="receipt-file"
              aria-invalid={receiptUploadError ? true : undefined}
              aria-describedby={receiptUploadError ? 'receipt-upload-error' : undefined}
              onChange={(event) => {
                setReceiptFile(event.target.files?.[0] ?? null)
                setReceiptUploadError(null)
                setReceiptUploaded(false)
              }}
              className="w-full min-w-0 text-sm text-muted file:mr-3 file:rounded file:border file:border-solid file:border-accent file:bg-transparent file:px-4 file:py-2 file:text-sm file:font-medium file:text-ink pointer-coarse:min-h-11 pointer-coarse:file:min-h-11"
            />
            <Button
              variant="secondary"
              onClick={() => handleUploadReceipt(transaction.id)}
              disabled={actionBusy || !receiptFile}
              data-testid="upload-receipt"
              className="shrink-0"
            >
              {isReceiptUploading ? 'Uploading…' : 'Upload receipt'}
            </Button>
          </div>
        </div>
      )}
      {transaction.receipt_url?.startsWith('/api/') && (
        <Button
          variant="secondary"
          onClick={() => handleViewReceipt(transaction.id)}
          disabled={isReceiptLoading}
          data-testid="view-receipt"
        >
          {isReceiptLoading ? 'Loading receipt…' : 'View receipt'}
        </Button>
      )}
      {/* What a reply brings is last, so it moves nothing. */}
      {receiptUploadError && (
        <p id="receipt-upload-error" role="alert" data-testid="receipt-upload-error" className="text-sm text-danger">
          {receiptUploadError}
        </p>
      )}
      {receiptUploaded && (
        <p role="status" data-testid="receipt-upload-done" className="text-sm text-ok">Receipt uploaded.</p>
      )}
      {receiptError && <p className="text-sm text-danger">{receiptError}</p>}
      {receipt && receipt.transactionId === transaction.id && (
        receipt.type.startsWith('image/') ? (
          <img src={receipt.url} alt="Receipt" data-testid="receipt-preview" className="max-h-80 rounded border border-line" />
        ) : (
          <a href={receipt.url} download={`receipt-${transaction.id}`} data-testid="receipt-download" className="tap-target text-sm text-ink underline pointer-coarse:inline-flex pointer-coarse:items-center">
            Download receipt
          </a>
        )
      )}
    </>
  )
}
