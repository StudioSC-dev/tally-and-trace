import type { ReactNode, Ref } from 'react'
import { Link } from '@tanstack/react-router'

/** The frame of the sign-in page: the brand, the heading, a line under it and one card. */
interface AuthFrameProps {
  heading: string
  headingRef?: Ref<HTMLHeadingElement>
  /** A line under the heading. */
  note?: string
  /** The last line under the heading: the way back to sign in, unless the page says otherwise. `null` for none. */
  way?: ReactNode
  children: ReactNode
}

/** The way to sign in, under the heading. */
export function SignInLink({ children }: { children: string }) {
  return (
    <Link to="/login" search={{ message: undefined }} className="text-ink underline decoration-line-strong underline-offset-4 hover:decoration-ink">
      {children}
    </Link>
  )
}

export function AuthFrame({ heading, headingRef, note, way, children }: AuthFrameProps) {
  return (
    <div className="flex min-h-screen items-center justify-center px-4 py-12 sm:px-6 lg:px-8">
      <div className="w-full max-w-md">
        <header className="mb-8">
          <p className="label mb-3">Tally &amp; Trace</p>
          <h1 ref={headingRef} tabIndex={-1} className="font-serif text-4xl leading-[1.05] text-ink focus:outline-hidden">
            {heading}
          </h1>
          {note && <p className="mt-3 text-sm text-body">{note}</p>}
          {way !== null && (
            <p className="mt-3 text-sm text-body">
              {way ?? <SignInLink>Back to sign in</SignInLink>}
            </p>
          )}
        </header>

        <div className="card p-8">{children}</div>
      </div>
    </div>
  )
}
