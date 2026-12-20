/* eslint-disable react-refresh/only-export-components, react/prop-types */
import * as React from 'react'
import {
  Ban,
  BadgeCheck,
  CheckCircle2,
  FileEdit,
  FileQuestion,
  HelpCircle,
  KeyRound,
  Loader2,
  PackageCheck,
  PackageOpen,
  Send,
  XCircle
} from 'lucide-react'
import type { PoStatus } from '@shared/ordering'
import type { AdapterStatus } from '@shared/orderingTypes'
import { cn } from '../../lib/utils'

export const FOCUS_RING =
  'focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2'

type BtnVariant = 'primary' | 'secondary' | 'danger'
export function Btn({
  variant = 'secondary',
  busy,
  className,
  children,
  ...rest
}: React.ButtonHTMLAttributes<HTMLButtonElement> & {
  variant?: BtnVariant
  busy?: boolean
}): React.JSX.Element {
  const styles: Record<BtnVariant, string> = {
    primary: 'bg-[var(--primary)] text-[var(--primary-foreground)] hover:bg-[var(--primary-hover)]',
    secondary:
      'border border-[var(--border)] bg-[var(--card)] text-[var(--foreground)] hover:bg-[var(--muted)]',
    danger:
      'border border-[var(--error)]/40 bg-[var(--card)] text-[var(--error)] hover:bg-[var(--error-bg)]'
  }
  return (
    <button
      type="button"
      {...rest}
      disabled={rest.disabled || busy}
      className={cn(
        'inline-flex min-h-11 items-center justify-center gap-2 rounded-[var(--radius)] px-4 text-xs font-semibold disabled:cursor-not-allowed disabled:opacity-50',
        styles[variant],
        FOCUS_RING,
        className
      )}
    >
      {busy && <Loader2 className="icon-4 animate-spin" aria-hidden="true" />}
      {children}
    </button>
  )
}

const PO_BADGE: Record<PoStatus, { icon: React.ElementType; label: string; tone: string }> = {
  DRAFT: { icon: FileEdit, label: 'Draft', tone: 'text-[var(--muted-foreground)]' },
  APPROVED: { icon: CheckCircle2, label: 'Approved', tone: 'text-[var(--primary)]' },
  SENDING: { icon: Loader2, label: 'Sending', tone: 'text-[var(--primary)]' },
  SENT: { icon: Send, label: 'Sent', tone: 'text-[var(--primary)]' },
  ACKNOWLEDGED: { icon: BadgeCheck, label: 'Acknowledged', tone: 'text-[var(--success)]' },
  PARTIALLY_RECEIVED: {
    icon: PackageOpen,
    label: 'Partly received',
    tone: 'text-[var(--warning)]'
  },
  RECEIVED: { icon: PackageCheck, label: 'Received', tone: 'text-[var(--success)]' },
  CANCELLED: { icon: Ban, label: 'Cancelled', tone: 'text-[var(--muted-foreground)]' },
  FAILED: { icon: XCircle, label: 'Failed', tone: 'text-[var(--error)]' },
  UNKNOWN: { icon: HelpCircle, label: 'Check supplier portal', tone: 'text-[var(--warning)]' }
}

export function PoStatusBadge({ status }: { status: PoStatus }): React.JSX.Element {
  const b = PO_BADGE[status]
  const Icon = b.icon
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-semibold', b.tone)}>
      <Icon className="icon-4" aria-hidden="true" />
      {b.label}
    </span>
  )
}

const AD_BADGE: Record<AdapterStatus, { icon: React.ElementType; label: string; tone: string }> = {
  READY: { icon: CheckCircle2, label: 'Ready', tone: 'text-[var(--success)]' },
  NEEDS_CREDENTIALS: { icon: KeyRound, label: 'Needs credentials', tone: 'text-[var(--warning)]' },
  NEEDS_SPEC: {
    icon: FileQuestion,
    label: 'Needs spec from supplier',
    tone: 'text-[var(--warning)]'
  }
}
export function AdapterBadge({ status }: { status: AdapterStatus }): React.JSX.Element {
  const b = AD_BADGE[status]
  const Icon = b.icon
  return (
    <span className={cn('inline-flex items-center gap-1 text-xs font-semibold', b.tone)}>
      <Icon className="icon-4" aria-hidden="true" />
      {b.label}
    </span>
  )
}

export const TH = 'py-2 pr-3 text-left text-xs font-medium text-[var(--muted-foreground)]'
export const TD = 'py-2 pr-3 text-sm'
export const NUM = 'tabular-nums text-right'

export function errText(e: unknown): string {
  const raw = e instanceof Error ? e.message : String(e)
  // Electron prefixes IPC errors: "Error invoking remote method 'x': Error: message"
  return raw.replace(/^Error invoking remote method '[^']+': (Error: )?/, '')
}

export function dollarsToCents(s: string): number | null {
  const t = s.replace(/[$,\s]/g, '')
  if (!/^\d+(\.\d{0,2})?$/.test(t)) return null
  return Math.round(Number(t) * 100)
}
export function centsToDollars(c: number): string {
  return (c / 100).toFixed(2)
}
