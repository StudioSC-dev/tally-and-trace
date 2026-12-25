// The shared Button, rendered to static markup (the frontend has no DOM test environment): what callers write reaches
// the element, including the attributes React Aria leaves out (STU-989).
import { describe, expect, it } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Button, buttonClass } from './Button'

const attributesOf = (html: string): Record<string, string> =>
  Object.fromEntries([...(/^<button([^>]*)>/.exec(html)?.[1] ?? '').matchAll(/ ([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]]))

describe('Button', () => {
  it('puts title, aria-busy and aria-disabled on the button', () => {
    const got = attributesOf(renderToStaticMarkup(<Button variant="quiet" title="Not yet" aria-busy="true" aria-disabled="true">Save</Button>))
    expect(got).toMatchObject({ title: 'Not yet', 'aria-busy': 'true', 'aria-disabled': 'true' })
    expect(got).not.toHaveProperty('disabled')
  })

  it('is type button and carries its variant, class and data attributes', () => {
    const got = attributesOf(renderToStaticMarkup(<Button variant="danger" className="flex-1" data-testid="remove">Delete</Button>))
    expect(got).toMatchObject({ type: 'button', 'data-variant': 'danger', class: buttonClass('danger', 'flex-1'), 'data-testid': 'remove' })
    for (const name of ['title', 'aria-busy', 'aria-disabled', 'disabled']) expect(got).not.toHaveProperty(name)
  })

  it('is disabled when the caller says so', () => {
    expect(attributesOf(renderToStaticMarkup(<Button variant="primary" type="submit" disabled>Save</Button>))).toMatchObject({ type: 'submit', disabled: '' })
  })

  it('keeps the pending attributes when the caller passes none, and stays enabled', () => {
    const got = attributesOf(renderToStaticMarkup(<Button variant="primary" type="submit" pending>Save</Button>))
    // No longer a submit, so a press sends nothing.
    expect(got).toMatchObject({ type: 'button', 'aria-disabled': 'true', 'data-pending': 'true' })
    expect(got).not.toHaveProperty('disabled')
  })

  it('reads the words it is given while pending, over its own', () => {
    const html = renderToStaticMarkup(<Button variant="primary" pending pendingLabel="Sharing...">Share</Button>)
    expect(html).toContain('gap-[inherit]">Share</span>')
    expect(html).toContain('>Sharing...</span>')
    expect(renderToStaticMarkup(<Button variant="primary" pending>Save</Button>)).toContain('>Saving…</span>')
  })

  it('says what was saved in the words it is given', () => {
    expect(renderToStaticMarkup(<Button variant="secondary" saved>Save</Button>)).toContain('>Saved</span>')
    expect(renderToStaticMarkup(<Button variant="secondary" saved savedLabel="Paid">Mark paid</Button>)).toContain('<span>Paid</span>')
  })

  it('shows a spinner and a check where it has only an icon, with the words for a screen reader', () => {
    const button = (props: { pending?: boolean; saved?: boolean }) =>
      renderToStaticMarkup(<Button variant="quiet" iconOnly aria-label="Mark paid: Rent" savedLabel="Paid" {...props} />)
    expect(button({})).toContain('aria-label="Mark paid: Rent"')
    expect(button({ pending: true })).toMatch(/data-testid="spinner".*<span class="sr-only">Saving…<\/span>/)
    expect(button({ saved: true })).toMatch(/data-icon="check".*<span class="sr-only">Paid<\/span>/)
    expect(button({ saved: true })).not.toContain('Mark paid')
  })
})
