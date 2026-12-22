import * as React from 'react'
import { LifeBuoy } from 'lucide-react'
import { HELP_PAGES, type HelpSlug } from '@shared/help'
import { BookCallLink } from '../components/BookCallLink'
import { HelpLink } from '../components/HelpLink'
import { OPEN_REPORT_PROBLEM_EVENT } from '../components/SupportHost'
import { Card, CardHeader, CardTitle } from '../components/ui/Card'

export function HelpScreen(): React.JSX.Element {
  return (
    <div className="mx-auto max-w-3xl space-y-4">
      <h1 className="text-2xl font-semibold">Help</h1>

      <Card>
        <CardHeader>
          <CardTitle>Guides</CardTitle>
        </CardHeader>
        <div className="grid gap-x-6 md:grid-cols-2">
          {(Object.keys(HELP_PAGES) as HelpSlug[]).map((slug) => (
            <div key={slug}>
              <HelpLink slug={slug}>{HELP_PAGES[slug]}</HelpLink>
            </div>
          ))}
        </div>
      </Card>

      <Card className="space-y-2">
        <CardTitle>Book a call</CardTitle>
        <p className="text-sm">
          Pick a time and Vantis will walk you through it. Opens in your browser.
        </p>
        <BookCallLink>Book a call with Vantis</BookCallLink>
      </Card>

      <Card className="space-y-3">
        <CardTitle>Report a problem</CardTitle>
        <p className="text-sm">Tell Vantis what went wrong. You can attach a screenshot.</p>
        <button
          type="button"
          onClick={() => window.dispatchEvent(new Event(OPEN_REPORT_PROBLEM_EVENT))}
          className="flex min-h-11 items-center gap-2 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm font-semibold hover:bg-[var(--muted)]"
        >
          <LifeBuoy className="icon-4" /> Report a problem
        </button>
      </Card>

      <Card className="space-y-2">
        <CardTitle>Get remote help</CardTitle>
        <p className="text-sm">
          Windows Quick Assist lets Vantis see your screen with your permission.
        </p>
        <ol className="list-decimal space-y-1 pl-6 text-sm">
          <li>Contact Vantis and say you would like remote help.</li>
          <li>
            On this computer, hold the Windows key and Ctrl, then press Q. Or search Start for
            &quot;Quick Assist&quot;.
          </li>
          <li>Vantis will give you a code. Type it into the box and choose Share screen.</li>
          <li>
            Check you are speaking with Vantis before you choose Allow. You can end the session at
            any time.
          </li>
        </ol>
      </Card>
    </div>
  )
}
