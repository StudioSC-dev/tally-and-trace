// The installment review's first render, with its data hooks stubbed: the frontend has no DOM
// test environment, so it is rendered to static markup, as in MarkPaidDialog.test.tsx.
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import type { InstallmentNotRecorded, InstallmentReview } from '@tally-trace/shared'

let review: InstallmentReview

vi.mock('./Dialog', () => ({ Dialog: ({ children }: { children: unknown }) => children }))
vi.mock('./EntryEditForm', () => ({ EntryEditForm: () => null }))
vi.mock('./unsaved', () => ({ useUnsaved: () => ({ close: () => undefined, ask: () => undefined }) }))
vi.mock('../store/api', () => ({
  useGetInstallmentReviewQuery: () => ({ currentData: review, error: undefined, refetch: () => undefined }),
  useReviewInstallmentMutation: () => [vi.fn(), { isLoading: false }],
}))

const { InstallmentReviewDialog } = await import('./InstallmentReviewDialog')

/** What the dialog says of due months from August on, given why each isn't recorded. */
function render(reasons: Array<InstallmentNotRecorded | null>, extra: Partial<InstallmentReview> = {}) {
  review = {
    entry_id: 7, name: 'Water', account_name: 'Joint card', currency: 'PHP', amount: 1000, reviewed: false,
    auto_post_enabled: false, block: null, candidates: [], remaining_after: 5, envelope: null, past_cycles: false,
    entry_version: null, review_token: 'token',
    missed: reasons.map((not_recorded, i) => ({ occurrence_date: `2026-${String(8 + i).padStart(2, '0')}-05`, linked: null, not_recorded })),
    ...extra,
  }
  const html = renderToStaticMarkup(<InstallmentReviewDialog entryId={7} name="Water" onClose={() => undefined} />)
  const text = (at: string) => new RegExp(`data-testid="${at}"[^>]*>(.*?)</(?:div|li|button)>`).exec(html)?.[1].replace(/<[^>]+>/g, '')
  return {
    months: [...html.matchAll(/data-testid="installment-review-month"[^>]*>(.*?)<\/li>/g)].map((found) => found[1]),
    heading: /data-testid="installment-review-missed"[^>]*><p[^>]*>(.*?)<\/p>/.exec(html)?.[1].replace('&#x27;', "'"),
    envelope: text('installment-review-envelope'),
    left: text('installment-review-remaining'),
    submit: text('installment-review-submit'),
  }
}

describe('InstallmentReviewDialog', () => {
  it('months paid from another account', () => {
    const paid = render([null, 'paid_elsewhere', null], { remaining_after: 3 })
    expect(paid.months).toEqual(['Aug 5th, 2026', 'Sep 5th, 2026 · already paid from another account', 'Oct 5th, 2026'])
    expect(paid.heading).toBe('2 of these 3 months will be recorded now:')
    expect(paid.left).toBe('3 payments left after this.')
    expect(paid.submit).toBe('Record 2 months and turn on auto-post')

    const held = render([null, 'planned_payment', 'stays_due'])
    expect(held.months).toEqual(['Aug 5th, 2026', 'Sep 5th, 2026 · waits for your planned payment', 'Oct 5th, 2026 · stays due'])
    expect(held.heading).toBe('1 of these 3 months will be recorded now:')
    expect(held.left).toBe('5 payments left after this.')
    expect(held.submit).toBe('Record 1 month and turn on auto-post')
  })

  it('every month is recorded', () => {
    const all = render([null, null])
    expect(all.months).toEqual(['Aug 5th, 2026', 'Sep 5th, 2026'])
    expect(all.heading).toBe('These 2 months will be recorded now:')
    expect(all.envelope).toBe('Recording past months can change budget figures for those periods.')
  })

  it('no month is recorded', () => {
    const none = render(['planned_payment'])
    expect(none.heading).toBe("This month won't be recorded now:")
    expect(none.envelope).toBeUndefined()
    expect(none.submit).toBe('Turn on auto-post')
    // Auto-post is on already, so there is nothing to accept.
    expect(render(['planned_payment'], { reviewed: true, auto_post_enabled: true }).submit).toBeUndefined()
  })
})
