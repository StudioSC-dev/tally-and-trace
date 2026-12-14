import { createFileRoute, Link, useNavigate } from '@tanstack/react-router'
import { useEffect, useState } from 'react'
import { useAuth } from '../contexts/AuthContext'
import { autoArchivePreview, categoryKindOf, dayAfter, formatTagDay, isPinnableAccount, queryPhase, splitArchivedTags, tagFormBody } from '@tally-trace/shared'
import type { TagArchiveMode, TagFormValues } from '@tally-trace/shared'
import {
  useGetAccountsQuery,
  useGetCategoriesQuery,
  useCreateCategoryMutation,
  useUpdateCategoryMutation,
  useDeleteCategoryMutation,
  useGetTagsQuery,
  useCreateTagMutation,
  useUpdateTagMutation,
  useDeleteTagMutation,
  useArchiveTagMutation,
  useUnarchiveTagMutation,
} from '../store/api'
import type { Category, Tag } from '../store/api'
import { downloadAuthed } from '../utils/download'
import { HouseholdShares } from '../components/HouseholdShares'
import { SkeletonRows } from '../components/Loading'
import { Segment, Swatch } from '../components/SegmentedControl'
import { TagKindBadge } from '../components/TagKindBadge'
import { CustomColourInput } from '../components/CustomColourInput'
import { useConfirm } from '../hooks/useConfirm'
import { localToday } from '@tally-trace/shared'
import { accountPickerGroups } from '@tally-trace/shared'
import { AccountSelect } from '../components/AccountSelect'
import { PageHeader } from '../components/PageHeader'
import { DEFAULT_SWATCH_COLOR, displayColor, NO_COLOR, SWATCHES, swatchOf, tokenColor } from '../utils/palette'
import { Button, buttonClass } from '../components/Button'

/**
 * The export buttons and a category or tag row's Edit and Delete. They had no border; a Button carries a 1px border,
 * so they take 2px less padding and a 32px floor to keep their height until STU-682 sizes buttons.
 */
const COMPACT_ACTION = 'min-h-8 px-2.5 py-1'

export const Route = createFileRoute('/settings')({
  component: SettingsPage,
})

// The kind badge on each category row. Transfer has its own, so a transfer and an
// income category of the same name read differently.
const CATEGORY_KIND_BADGE = {
  expense: { label: 'Expense', text: 'text-danger', dot: 'bg-danger' },
  income: { label: 'Income', text: 'text-ok', dot: 'bg-ok' },
  transfer: { label: 'Transfer', text: 'text-info', dot: 'bg-info' },
} as const

// The API's reason for a refused request (e.g. a duplicate tag name), or a fallback.
const apiErrorMessage = (error: unknown, fallback: string) => {
  const detail = (error as { data?: { detail?: unknown } } | undefined)?.data?.detail
  if (typeof detail === 'string') return detail
  if (Array.isArray(detail)) {
    const msg = detail.map((item) => (item as { msg?: string })?.msg).filter(Boolean).join('; ')
    if (msg) return msg
  }
  return fallback
}

function SettingsPage() {
  const { isAuthenticated, isLoading: authLoading, user, updateUser } = useAuth()
  const navigate = useNavigate()

  useEffect(() => {
    if (!authLoading && !isAuthenticated) navigate({ to: '/login', search: { message: undefined } })
  }, [authLoading, isAuthenticated, navigate])

  // The cash-flow timeline's main account: active cash accounts held directly (the API checks too).
  const { data: accountsPage } = useGetAccountsQuery({ is_active: true, limit: 1000 }, { skip: !isAuthenticated })
  const pinnable = (accountsPage?.items ?? []).filter(isPinnableAccount)
  const mainAccountId = user?.main_account_id ?? null
  const [savingMain, setSavingMain] = useState(false)
  const [mainError, setMainError] = useState<string | null>(null)

  const categoriesQuery = useGetCategoriesQuery({}, { skip: !isAuthenticated })
  const categories = categoriesQuery.data
  const categoriesPhase = queryPhase(categories, categoriesQuery, !isAuthenticated)
  const [createCategory] = useCreateCategoryMutation()
  const [updateCategory] = useUpdateCategoryMutation()
  const [deleteCategory] = useDeleteCategoryMutation()

  // Category modal
  const emptyCategory = { name: '', description: '', color: DEFAULT_SWATCH_COLOR, is_expense: true }
  const [categoryModal, setCategoryModal] = useState(false)
  const [editingCategory, setEditingCategory] = useState<Category | null>(null)
  const [categoryForm, setCategoryForm] = useState(emptyCategory)

  const tagsQuery = useGetTagsQuery(undefined, { skip: !isAuthenticated })
  const tags = tagsQuery.data
  const tagsPhase = queryPhase(tags, tagsQuery, !isAuthenticated)
  const [createTag] = useCreateTagMutation()
  const [updateTag] = useUpdateTagMutation()
  const [deleteTag] = useDeleteTagMutation()
  const [archiveTag] = useArchiveTagMutation()
  const [unarchiveTag] = useUnarchiveTagMutation()

  // Tag modal
  const emptyTag: TagFormValues = { name: '', color: DEFAULT_SWATCH_COLOR, kind: 'long_lived', mode: 'manual', starts_on: '', ends_on: '' }
  const [tagModal, setTagModal] = useState(false)
  const [editingTag, setEditingTag] = useState<Tag | null>(null)
  const [tagForm, setTagForm] = useState<TagFormValues>(emptyTag)
  const [archivedOpen, setArchivedOpen] = useState(false)
  const [tagError, setTagError] = useState<string | null>(null)
  const [tagListError, setTagListError] = useState<string | null>(null)

  const [downloading, setDownloading] = useState<string | null>(null)
  const [downloadError, setDownloadError] = useState<string | null>(null)
  const askConfirm = useConfirm()

  if (!isAuthenticated) return null

  const saveMainAccount = async (value: string) => {
    setMainError(null)
    setSavingMain(true)
    try {
      await updateUser({ main_account_id: value === '' ? null : Number(value) })
    } catch (err) {
      setMainError(apiErrorMessage(err, 'Could not save the main account.'))
    } finally {
      setSavingMain(false)
    }
  }

  const openCreateCategory = () => { setEditingCategory(null); setCategoryForm(emptyCategory); setCategoryModal(true) }
  const openEditCategory = (c: Category) => {
    setEditingCategory(c)
    setCategoryForm({ name: c.name, description: c.description || '', color: c.color || DEFAULT_SWATCH_COLOR, is_expense: c.is_expense })
    setCategoryModal(true)
  }
  const submitCategory = async (ev: React.FormEvent) => {
    ev.preventDefault()
    try {
      if (editingCategory) await updateCategory({ id: editingCategory.id, data: categoryForm }).unwrap()
      else await createCategory(categoryForm).unwrap()
      setCategoryModal(false)
    } catch (err) { console.error('Error saving category:', err) }
  }
  // The delete runs from the dialog, so a refusal stays there with the server's reason.
  const removeCategory = async (c: Category) => {
    await askConfirm({
      title: 'Delete category?',
      message: `Delete category "${c.name}"?`,
      confirmLabel: 'Delete category',
      action: () => deleteCategory(c.id).unwrap(),
      errorFallback: 'Could not delete the category.',
    })
  }

  const openCreateTag = () => { setEditingTag(null); setTagForm(emptyTag); setTagError(null); setTagModal(true) }
  const openEditTag = (t: Tag) => {
    setEditingTag(t)
    const mode: TagArchiveMode = t.ends_on ? 'end_date' : 'manual'
    setTagForm({
      name: t.name,
      color: t.color || DEFAULT_SWATCH_COLOR,
      kind: t.kind,
      mode,
      starts_on: t.starts_on ?? '',
      ends_on: t.ends_on ?? '',
    })
    setTagError(null)
    setTagModal(true)
  }
  const submitTag = async (ev: React.FormEvent) => {
    ev.preventDefault()
    setTagError(null)
    try {
      // The system tag keeps its name and its kind, so only its colour is sent. A long-lived tag's body is only
      // its name and colour; the kind and the dates are sent when they change.
      if (editingTag) await updateTag({ id: editingTag.id, data: tagFormBody(editingTag, tagForm) }).unwrap()
      else await createTag(tagFormBody(null, tagForm)).unwrap()
      setTagModal(false)
    } catch (err) {
      setTagError(apiErrorMessage(err, 'Could not save the tag.'))
    }
  }
  const removeTag = async (t: Tag) => {
    const accepted = await askConfirm({
      title: 'Delete tag?',
      message: `Delete tag "${t.name}"? It is removed from every record that has it.`,
      confirmLabel: 'Delete tag',
    })
    if (!accepted) return
    setTagListError(null)
    try { await deleteTag(t.id).unwrap() } catch (err) { setTagListError(apiErrorMessage(err, 'Could not delete the tag.')) }
  }

  // Archive and Unarchive run from the row. A refusal (a stale click after midnight) shows in the list's alert,
  // the row stays where it is and the same button can be tried again.
  const archiveTagRow = async (t: Tag) => {
    setTagListError(null)
    try { await archiveTag(t.id).unwrap() } catch (err) { setTagListError(apiErrorMessage(err, 'Could not archive the tag.')) }
  }
  const unarchiveTagRow = async (t: Tag) => {
    setTagListError(null)
    try { await unarchiveTag(t.id).unwrap() } catch (err) { setTagListError(apiErrorMessage(err, 'Could not unarchive the tag.')) }
  }

  const archivePreview = autoArchivePreview(editingTag, tagForm)

  const renderTagRow = (t: Tag) => (
    <li key={t.id} className="p-4 sm:px-6 flex flex-wrap items-center justify-between gap-x-4 gap-y-2" data-testid="tag-row">
      <div className="flex min-w-0 flex-1 basis-60 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="h-4 w-4 rounded-full flex-shrink-0 border border-line" style={{ backgroundColor: displayColor(t.color, NO_COLOR) }} />
        <span className="min-w-0 max-w-full truncate font-medium text-ink">{t.name}</span>
        <TagKindBadge tag={t} />
        {/* The dates wrap onto their own lines when the row is narrow, so they never run under the actions. */}
        <span className="flex min-w-0 flex-wrap items-center gap-x-3 text-xs text-muted" data-testid="tag-meta">
        {t.ends_on && (
          <span data-testid="tag-dates">
            {t.starts_on ? `Starts ${formatTagDay(t.starts_on)} \u00B7 Ends ${formatTagDay(t.ends_on)}` : `Ends ${formatTagDay(t.ends_on)}`}
          </span>
        )}
        {!t.archived && t.ends_on && t.archive_state === null && (
          <span data-testid="tag-auto-archive">
            archives itself {formatTagDay(dayAfter(t.ends_on))}
          </span>
        )}
        {t.archived && t.archived_on && (
          <span data-testid="tag-archived-on">
            archived {formatTagDay(t.archived_on)}
          </span>
        )}
        </span>
      </div>
      <div className="flex items-center gap-2 flex-shrink-0">
        <Link
          to="/tags/$tagId"
          params={{ tagId: String(t.id) }}
          className={buttonClass('quiet', COMPACT_ACTION)}
          data-variant="quiet"
          data-testid="tag-summary-link"
          aria-label={`Summary for tag ${t.name}`}
        >
          Summary
        </Link>
        {t.kind === 'temporary' && !t.archived && (
          <Button variant="quiet" onClick={() => archiveTagRow(t)} className={COMPACT_ACTION} data-testid="tag-archive" aria-label={`Archive tag ${t.name}`}>
            Archive now
          </Button>
        )}
        {t.archived && (
          <Button variant="quiet" onClick={() => unarchiveTagRow(t)} className={COMPACT_ACTION} data-testid="tag-unarchive" aria-label={`Unarchive tag ${t.name}`}>
            Unarchive
          </Button>
        )}
        <Button
          variant="quiet"
          onClick={() => openEditTag(t)}
          className={COMPACT_ACTION}
          aria-label={`${t.is_system ? 'Recolour' : 'Edit'} tag ${t.name}`}
        >
          {t.is_system ? 'Recolour' : 'Edit'}
        </Button>
        <Button
          variant="danger"
          onClick={() => removeTag(t)}
          disabled={t.is_system}
          title={t.is_system ? 'The Household tag cannot be deleted' : undefined}
          aria-label={`Delete tag ${t.name}`}
          className={COMPACT_ACTION}
        >
          Delete
        </Button>
      </div>
    </li>
  )

  const exportData = async (kind: 'json' | 'zip') => {
    setDownloading(kind)
    setDownloadError(null)
    try {
      const date = localToday()
      if (kind === 'json') await downloadAuthed('data/export.json', `tally_trace_export_${date}.json`)
      else await downloadAuthed('data/export.csv', `tally_trace_export_${date}.zip`)
    } catch (err) {
      setDownloadError(err instanceof Error ? err.message : 'Download failed')
    } finally {
      setDownloading(null)
    }
  }

  return (
    <div className="page">
      <PageHeader title="Settings" />
      <p className="text-sm text-muted">Choose your cash-flow timeline's main account, manage categories and tags, and export your data.</p>

      {/* Cash-flow timeline */}
      <section className="bg-surface border border-line" data-testid="timeline-settings">
        <div className="p-4 sm:p-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Cash-flow timeline</h2>
            <p className="text-sm text-muted">The timeline opens on your main account's own running balance. You can still switch to all cash accounts there.</p>
          </div>
          <div className="md:w-72">
            <label className="label" id="main-account-label" htmlFor="main-account">Main account</label>
            <AccountSelect
              id="main-account"
              groups={accountPickerGroups(pinnable)}
              value={mainAccountId ?? undefined}
              onChange={(id) => void saveMainAccount(id === undefined ? '' : String(id))}
              disabled={savingMain}
              label="Main account"
              labelledBy="main-account-label"
              testId="main-account"
              leading={{ label: 'None (all cash accounts)' }}
              stored={
                mainAccountId !== null && !pinnable.some((a) => a.id === mainAccountId)
                  ? { label: accountsPage === undefined ? 'Loading…' : 'Unavailable account', disabled: true }
                  : undefined
              }
            />
          </div>
        </div>
        {mainError && <p role="alert" className="px-4 sm:px-6 pb-3 text-sm text-danger">{mainError}</p>}
      </section>

      {/* Export */}
      <section className="bg-surface border border-line">
        <div className="p-4 sm:p-6 flex flex-col gap-3 md:flex-row md:items-center md:justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Export your data</h2>
            <p className="text-sm text-muted">Download everything you own as one JSON file, or as a ZIP of CSV files (one per table). Accounts shared with you and other people's records on your accounts are included with limited details.</p>
          </div>
          <div className="flex flex-wrap items-center gap-2">
            <Button variant="secondary" onClick={() => exportData('json')} disabled={downloading !== null} className={COMPACT_ACTION}>
              {downloading === 'json' ? '…' : 'JSON'}
            </Button>
            <Button variant="secondary" onClick={() => exportData('zip')} disabled={downloading !== null} className={COMPACT_ACTION}>
              {downloading === 'zip' ? '…' : 'CSV (ZIP)'}
            </Button>
          </div>
        </div>
        {downloadError && <p className="px-4 sm:px-6 pb-3 text-sm text-danger">{downloadError}</p>}
      </section>

      {/* Categories */}
      <section className="bg-surface border border-line">
        <div className="p-4 sm:p-6 border-b border-line flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Categories</h2>
            <p className="text-sm text-muted">Colour-coded labels for transactions and budgets.</p>
          </div>
          <Button variant="primary" onClick={openCreateCategory}>Add category</Button>
        </div>
        {categories === undefined ? (
          categoriesPhase === 'error' ? (
            <p role="alert" data-testid="categories-error" className="p-4 sm:p-6 text-sm text-danger">Could not load categories.</p>
          ) : (
            <div data-testid="categories-pending" aria-busy="true" className="p-4 sm:p-6">
              <SkeletonRows rows={3} />
              <span role="status" className="sr-only">Loading categories</span>
            </div>
          )
        ) : categories.length === 0 ? (
          <p className="p-4 sm:p-6 text-sm text-muted">No categories yet.</p>
        ) : (
          <ul className="divide-y divide-line/50">
            {categories.map((c) => (
              <li key={c.id} className="p-4 sm:px-6 flex items-center justify-between gap-4">
                <div className="flex items-center gap-3 min-w-0">
                  <span className="h-4 w-4 rounded-full flex-shrink-0 border border-line" style={{ backgroundColor: displayColor(c.color, NO_COLOR) }} />
                  <span className="font-medium text-ink truncate">{c.name}</span>
                  <span className={`inline-flex items-center gap-1.5 whitespace-nowrap text-xs font-medium ${CATEGORY_KIND_BADGE[categoryKindOf(c)].text}`}>
                    <span aria-hidden className={`h-1.5 w-1.5 shrink-0 rounded-full ${CATEGORY_KIND_BADGE[categoryKindOf(c)].dot}`} />
                    {CATEGORY_KIND_BADGE[categoryKindOf(c)].label}
                  </span>
                </div>
                <div className="flex items-center gap-2 flex-shrink-0">
                  <Button variant="quiet" onClick={() => openEditCategory(c)} className={COMPACT_ACTION}>Edit</Button>
                  <Button variant="danger" onClick={() => removeCategory(c)} className={COMPACT_ACTION}>Delete</Button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </section>

      {/* Tags */}
      <section className="bg-surface border border-line" data-testid="tags-section">
        <div className="p-4 sm:p-6 border-b border-line flex items-center justify-between">
          <div>
            <h2 className="text-lg font-semibold text-ink">Tags</h2>
            <p className="text-sm text-muted">Label accounts, transactions and recurring entries, then filter by tag.</p>
          </div>
          <Button variant="primary" onClick={openCreateTag}>Add tag</Button>
        </div>
        {tagListError && <p role="alert" className="px-4 sm:px-6 pt-3 text-sm text-danger">{tagListError}</p>}
        {tags === undefined ? (
          tagsPhase === 'error' ? (
            <p role="alert" data-testid="tags-error" className="p-4 sm:p-6 text-sm text-danger">Could not load tags.</p>
          ) : (
            <div data-testid="tags-pending" aria-busy="true" className="p-4 sm:p-6">
              <SkeletonRows rows={3} />
              <span role="status" className="sr-only">Loading tags</span>
            </div>
          )
        ) : tags.length === 0 ? (
          <p className="p-4 sm:p-6 text-sm text-muted">No tags yet.</p>
        ) : (
          <>
            <ul className="divide-y divide-line/50" data-testid="tags-list">
              {splitArchivedTags(tags).active.map((t) => renderTagRow(t))}
            </ul>
            {splitArchivedTags(tags).archived.length > 0 && (
              <div className="border-t border-line/50 p-4 sm:px-6 space-y-3" data-testid="tags-archived">
                <button
                  type="button"
                  className="focus-ring inline-flex items-center gap-1.5 text-sm text-body hover:text-ink"
                  aria-expanded={archivedOpen}
                  aria-controls={archivedOpen ? 'tags-archived-list' : undefined}
                  data-testid="tags-archived-toggle"
                  onClick={() => setArchivedOpen(!archivedOpen)}
                >
                  <span aria-hidden="true">{archivedOpen ? '\u25BE' : '\u25B8'}</span>
                  Archived ({splitArchivedTags(tags).archived.length})
                </button>
                {archivedOpen && (
                  <ul id="tags-archived-list" className="divide-y divide-line/50" data-testid="tags-archived-list">
                    {splitArchivedTags(tags).archived.map((t) => renderTagRow(t))}
                  </ul>
                )}
              </div>
            )}
          </>
        )}
      </section>

      <HouseholdShares />

      {/* Tag modal */}
      {tagModal && (
        <div className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60" onClick={() => setTagModal(false)}>
          <div className="min-h-full flex items-center justify-center">
            <div className="bg-surface p-6 w-full max-w-md border border-line" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-xl font-semibold text-ink mb-6">{editingTag ? (editingTag.is_system ? 'Recolour tag' : 'Edit tag') : 'Add tag'}</h2>
              <form onSubmit={submitTag} className="space-y-5">
                <div>
                  <label className="label" htmlFor="tag-name">Name</label>
                  <input
                    id="tag-name"
                    type="text"
                    value={tagForm.name}
                    maxLength={50}
                    disabled={editingTag?.is_system === true}
                    onChange={(e) => setTagForm({ ...tagForm, name: e.target.value })}
                    className="input-field focus-ring disabled:opacity-60"
                    required
                  />
                  {editingTag?.is_system && <p className="mt-1 text-xs text-muted">The Household tag keeps its name. You can change its colour.</p>}
                </div>
                <div>
                  <label className="label">Colour</label>
                  <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Colour">
                    {SWATCHES.map(({ n, stored }) => (
                      <Swatch key={n} selected={swatchOf(tagForm.color) === n} color={tokenColor(`swatch-${n}`)} onClick={() => setTagForm({ ...tagForm, color: stored })} aria-label={`Colour ${stored}`} />
                    ))}
                    <CustomColourInput value={tagForm.color} onChange={(color) => setTagForm({ ...tagForm, color })} />
                  </div>
                </div>
                {!editingTag?.is_system && (
                  <div>
                    <label className="label" id="tag-kind-label">Kind</label>
                    <div className="flex items-center gap-2 flex-wrap" role="group" aria-labelledby="tag-kind-label">
                      <Segment selected={tagForm.kind === 'long_lived'} className="px-3 py-2 text-sm" onClick={() => setTagForm({ ...tagForm, kind: 'long_lived' })}>Long-lived</Segment>
                      <Segment selected={tagForm.kind === 'temporary'} className="px-3 py-2 text-sm" onClick={() => setTagForm({ ...tagForm, kind: 'temporary' })}>Temporary</Segment>
                    </div>
                  </div>
                )}
                {!editingTag?.is_system && tagForm.kind === 'temporary' && (
                  <div className="space-y-4">
                    <div>
                      <label className="label" id="tag-archive-label">Archive</label>
                      <div className="flex items-center gap-2 flex-wrap" role="group" aria-labelledby="tag-archive-label">
                        <Segment selected={tagForm.mode === 'manual'} className="px-3 py-2 text-sm" onClick={() => setTagForm({ ...tagForm, mode: 'manual' })}>When I archive it</Segment>
                        <Segment selected={tagForm.mode === 'end_date'} className="px-3 py-2 text-sm" onClick={() => setTagForm({ ...tagForm, mode: 'end_date' })}>After an end date</Segment>
                      </div>
                    </div>
                    {tagForm.mode === 'end_date' && (
                      <>
                        <div className="grid grid-cols-2 gap-3">
                          <div>
                            <label className="label" htmlFor="tag-ends-on">Ends</label>
                            <input id="tag-ends-on" type="date" value={tagForm.ends_on} onChange={(e) => setTagForm({ ...tagForm, ends_on: e.target.value })} className="input-field focus-ring" required />
                          </div>
                          <div>
                            <label className="label" htmlFor="tag-starts-on">Starts (optional)</label>
                            <input id="tag-starts-on" type="date" value={tagForm.starts_on} onChange={(e) => setTagForm({ ...tagForm, starts_on: e.target.value })} className="input-field focus-ring" />
                          </div>
                        </div>
                        {archivePreview && (
                          <p className="text-xs text-muted" data-testid="tag-archive-preview">
                            Archives itself {formatTagDay(archivePreview)}
                          </p>
                        )}
                      </>
                    )}
                  </div>
                )}
                {tagError && <p role="alert" className="text-sm text-danger">{tagError}</p>}
                <div className="flex space-x-3 pt-6 border-t border-line">
                  <Button variant="primary" type="submit" className="flex-1 py-3">{editingTag ? 'Update' : 'Create'}</Button>
                  <Button variant="quiet" onClick={() => setTagModal(false)} className="flex-1 py-3">Cancel</Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}

      {/* Category modal */}
      {categoryModal && (
        <div className="modal-backdrop fixed inset-0 z-50 overflow-y-auto bg-scrim/60" onClick={() => setCategoryModal(false)}>
          <div className="min-h-full flex items-center justify-center">
            <div className="bg-surface p-6 w-full max-w-md border border-line" onClick={(e) => e.stopPropagation()}>
              <h2 className="text-xl font-semibold text-ink mb-6">{editingCategory ? 'Edit category' : 'Add category'}</h2>
              <form onSubmit={submitCategory} className="space-y-5">
                <div>
                  <label className="label">Name</label>
                  <input type="text" value={categoryForm.name} onChange={(e) => setCategoryForm({ ...categoryForm, name: e.target.value })} className="input-field focus-ring" required />
                </div>
                <div>
                  <label className="label">Type</label>
                  <select value={categoryForm.is_expense ? 'expense' : 'income'} onChange={(e) => setCategoryForm({ ...categoryForm, is_expense: e.target.value === 'expense' })} className="select-field focus-ring">
                    <option value="expense">Expense</option>
                    <option value="income">Income</option>
                  </select>
                </div>
                <div>
                  <label className="label">Colour</label>
                  <div className="flex items-center gap-2 flex-wrap" role="group" aria-label="Colour">
                    {SWATCHES.map(({ n, stored }) => (
                      <Swatch key={n} selected={swatchOf(categoryForm.color) === n} color={tokenColor(`swatch-${n}`)} onClick={() => setCategoryForm({ ...categoryForm, color: stored })} aria-label={`Colour ${stored}`} />
                    ))}
                    <CustomColourInput value={categoryForm.color} onChange={(color) => setCategoryForm({ ...categoryForm, color })} />
                  </div>
                </div>
                <div>
                  <label className="label">Description (optional)</label>
                  <input type="text" value={categoryForm.description} onChange={(e) => setCategoryForm({ ...categoryForm, description: e.target.value })} className="input-field focus-ring" />
                </div>
                <div className="flex space-x-3 pt-6 border-t border-line">
                  <Button variant="primary" type="submit" className="flex-1 py-3">{editingCategory ? 'Update' : 'Create'}</Button>
                  <Button variant="quiet" onClick={() => setCategoryModal(false)} className="flex-1 py-3">Cancel</Button>
                </div>
              </form>
            </div>
          </div>
        </div>
      )}
    </div>
  )
}
