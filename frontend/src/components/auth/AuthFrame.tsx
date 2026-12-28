import type { ReactNode, Ref } from 'react'
import { Link } from '@tanstack/react-router'

/** The frame of the sign-in page: the brand, the heading, the way back to sign in and one card. */
interface AuthFrameProps {
  heading: string
  headingRef?: Ref<HTMLHeadingElement>
  /** A line under the heading. */
  note?: string
  children: ReactNode
}

export function AuthFrame({ heading, headingRef, note, children }: AuthFrameProps) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md">
        <header className="mb-8">
          <p className="label mb-3">Tally &amp; Trace</p>
          <h1 ref={headingRef} tabIndex={-1} className="font-serif text-4xl leading-[1.05] text-ink focus:outline-hidden">
            {heading}
          </h1>
          {note && <p className="mt-3 text-sm text-body">{note}</p>}
          <p className="mt-3 text-sm text-body">
            <Link
              to="/login"
              search={{ message: undefined }}
              className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink"
            >
              Back to sign in
            </Link>
          </p>
        </header>

        <div className="card p-8">{children}</div>
      </div>
    </div>
  )
}
