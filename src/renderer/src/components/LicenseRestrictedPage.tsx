import * as React from 'react'
import { Eye } from 'lucide-react'
import { Card } from './ui/Card'
import { VANTIS_SUPPORT_EMAIL, VANTIS_SUPPORT_PHONE } from '@shared/vantisContact'
import { useLicense } from '../context/LicenseContext'

/** Full explanation shown on Checkout in read-only mode (nothing is hidden or deleted). */
export function LicenseRestrictedPage(): React.JSX.Element {
  const { status } = useLicense()
  const why =
    status?.reason === 'not_activated'
      ? 'This copy of Vantis has not been activated.'
      : status?.reason === 'offline_too_long'
        ? "Vantis hasn't been able to verify your subscription for more than 30 days."
        : "Your Vantis subscription isn't active right now."
  return (
    <div className="mx-auto max-w-2xl space-y-4 p-4">
      <h1 className="text-2xl font-bold text-[var(--foreground)]">Checkout</h1>
      <Card className="space-y-4 p-6">
        <div className="flex items-start gap-3">
          <Eye className="icon-5 mt-1 shrink-0 text-[var(--error)]" aria-hidden="true" />
          <div>
            <h2 className="text-lg font-semibold text-[var(--foreground)]">
              Vantis is in read-only mode
            </h2>
            <p className="text-sm text-[var(--muted-foreground)]">{why}</p>
          </div>
        </div>
        <div className="grid gap-4 text-sm sm:grid-cols-2">
          <div>
            <h3 className="mb-1 font-semibold text-[var(--foreground)]">Paused for now</h3>
            <ul className="list-disc space-y-1 pl-5 text-[var(--secondary-foreground)]">
              <li>Starting new sales and taking payments</li>
              <li>Refunds and voids</li>
              <li>New tab or store-credit charges</li>
              <li>Changing products, prices or importing the catalogue</li>
            </ul>
          </div>
          <div>
            <h3 className="mb-1 font-semibold text-[var(--foreground)]">Still works</h3>
            <ul className="list-disc space-y-1 pl-5 text-[var(--secondary-foreground)]">
              <li>Looking up products, customers and tabs</li>
              <li>Viewing, exporting and printing reports</li>
              <li>Backing up and restoring your data</li>
              <li>Reporting a problem to Vantis (Help menu)</li>
            </ul>
          </div>
        </div>
        <p className="rounded-[var(--radius)] border border-[var(--border)] bg-[var(--muted)] p-3 text-sm text-[var(--foreground)]">
          Your data is safe and nothing has been deleted. To switch back to full access, contact
          Vantis at {VANTIS_SUPPORT_EMAIL} or {VANTIS_SUPPORT_PHONE}. A Manager can also check again
          in Settings → License.
        </p>
      </Card>
    </div>
  )
}
