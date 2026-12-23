import * as React from 'react'
import { AlertTriangle } from 'lucide-react'
import { useDailyBackupStatus, useDriveBackupStatus } from '../hooks/useDriveBackupStatus'

interface BannerProps {
  onOpenSettings: () => void
}

/** Tells a manager that Google Drive backups need attention. */
export function DriveBackupBanner({ onOpenSettings }: BannerProps): React.JSX.Element {
  const { status } = useDriveBackupStatus()
  return <BackupWarningBar warning={status?.warning} onOpenSettings={onOpenSettings} />
}

/** Tells a manager that the daily backup did not run, for example because the drive is missing. */
export function DailyBackupBanner({ onOpenSettings }: BannerProps): React.JSX.Element {
  const { status } = useDailyBackupStatus()
  return <BackupWarningBar warning={status?.warning} onOpenSettings={onOpenSettings} />
}

/** A bar, never a pop-up. */
function BackupWarningBar({
  warning,
  onOpenSettings
}: BannerProps & { warning?: string }): React.JSX.Element | null {
  if (!warning) return null
  return (
    <div
      role="status"
      className="flex items-center justify-between gap-3 border-b border-[var(--error)]/30 bg-[var(--error-bg)] px-4 py-2 text-sm text-[var(--error)]"
    >
      <div className="flex items-start gap-2">
        <AlertTriangle className="icon-4 mt-0.5 shrink-0" aria-hidden="true" />
        <span>{warning}</span>
      </div>
      <button
        type="button"
        onClick={onOpenSettings}
        className="min-h-11 shrink-0 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-4 text-sm font-semibold text-[var(--foreground)] hover:bg-[var(--muted)] focus:outline-none focus-visible:ring-2 focus-visible:ring-[var(--primary)] focus-visible:ring-offset-2"
      >
        Open Settings
      </button>
    </div>
  )
}
