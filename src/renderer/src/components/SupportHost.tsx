import * as React from 'react'
import { ReportProblemModal } from './ReportProblemModal'

export const OPEN_REPORT_PROBLEM_EVENT = 'vantis:open-report-problem'

/** Mounted once at the app root so Help → Report a problem works on every screen (even login). */
export function SupportHost(): React.JSX.Element | null {
  const [open, setOpen] = React.useState(false)
  React.useEffect(() => {
    const show = (): void => setOpen(true)
    window.addEventListener(OPEN_REPORT_PROBLEM_EVENT, show)
    const off = window.api?.support?.onOpenRequested(show)
    return () => {
      window.removeEventListener(OPEN_REPORT_PROBLEM_EVENT, show)
      off?.()
    }
  }, [])
  return open ? <ReportProblemModal onClose={() => setOpen(false)} /> : null
}
