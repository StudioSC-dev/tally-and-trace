// The closed field of the list, rendered to static markup (the frontend has no DOM test environment): what it says and
// what it carries. The open list is tested in a browser (e2e/pickers.spec.ts).
import { describe, expect, it, vi } from 'vitest'
import { renderToStaticMarkup } from 'react-dom/server'
import { Select } from './Select'

const CHOICES = [{ value: '', label: 'None' }, { heading: 'Banks', choices: [{ value: 'bpi', label: 'BPI' }, { value: 'bdo', label: 'BDO', disabled: true }] }]
type Props = Parameters<typeof Select>[0]
const shown = (over: Partial<Props>) => {
  const html = renderToStaticMarkup(<Select label="Bank" value="" onChange={vi.fn()} choices={CHOICES} className="select-field focus-ring" {...over} />)
  const button = /<button([^>]*)>/.exec(html)![1]
  return {
    html,
    attributes: Object.fromEntries([...button.matchAll(/ ([\w-]+)="([^"]*)"/g)].map((m) => [m[1], m[2]])),
    words: /data-select-words=""[^>]*>([^<]*)</.exec(html)![1],
  }
}

describe('Select', () => {
  it('shows the words of the row that holds the value', () => {
    expect(shown({}).words).toBe('None')
    expect(shown({ value: 'bpi' }).words).toBe('BPI')
    // One that can't be chosen now, and was.
    expect(shown({ value: 'bdo' }).words).toBe('BDO')
  })

  it('says so when no row holds the value, and keeps it', () => {
    const missing = shown({ value: 'gone' })
    expect(missing.words).toBe('Not in this list')
    expect(missing.attributes['data-value']).toBe('gone')
    const waiting = shown({ value: 'gone', loading: true })
    expect(waiting.words).toBe('Loading…')
    expect(waiting.attributes['data-value']).toBe('gone')
    expect(shown({ value: 'bpi', loading: true }).words, 'a row that is here').toBe('BPI')
  })

  it('is named by its label and its words, or by its label with the words read after it', () => {
    const plain = shown({ value: 'bpi' })
    const [name, words] = plain.attributes['aria-labelledby'].split(' ')
    expect(plain.html).toMatch(new RegExp(`id="${name}"[^>]*>Bank<`))
    expect(plain.html).toMatch(new RegExp(`id="${words}"[^>]*>BPI<`))
    const named = shown({ value: 'bpi', shownLabel: 'At', 'aria-describedby': 'hint' })
    expect(named.attributes).not.toHaveProperty('aria-labelledby')
    expect(named.html).toMatch(new RegExp(`<label[^>]* for="${named.attributes.id}"[^>]*>Bank</label>`))
    expect(named.attributes['aria-describedby']).toBe(`${words} hint`)
    expect(named.html).toMatch(/<span aria-hidden="true"[^>]*>At</)
  })

  it('carries what its caller gives the field', () => {
    const { attributes } = shown({ id: 'bank', 'data-testid': 'the-bank', 'data-field': 'bank', invalid: true, 'aria-describedby': 'why', disabled: true })
    expect(attributes).toMatchObject({ id: 'bank', type: 'button', 'data-testid': 'the-bank', 'data-field': 'bank', 'aria-invalid': 'true', 'aria-describedby': 'why', disabled: '' })
    expect(attributes.class).toContain('select-field focus-ring')
    expect(shown({}).attributes).not.toHaveProperty('disabled')
    expect(shown({}).attributes).not.toHaveProperty('aria-invalid')
  })
})
