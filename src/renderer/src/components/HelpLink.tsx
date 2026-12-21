import * as React from 'react'
import { ExternalLink } from 'lucide-react'
import { helpUrl, type HelpSlug } from '@shared/help'

export function openExternal(url: string): void {
  void window.api.system.openExternal(url).catch(() => undefined)
}

export function HelpLink({
  slug,
  children = 'How do I do this?'
}: {
  slug: HelpSlug
  children?: React.ReactNode
}): React.JSX.Element {
  return (
    <button
      type="button"
      onClick={() => openExternal(helpUrl(slug))}
      className="inline-flex min-h-11 items-center gap-1.5 text-sm font-medium text-[var(--primary)] underline underline-offset-4"
    >
      {children} <ExternalLink className="icon-4" aria-hidden="true" />
    </button>
  )
}
