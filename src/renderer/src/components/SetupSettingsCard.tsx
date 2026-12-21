import * as React from 'react'
import { SETUP_STEPS, type SetupStepId } from '@shared/setup'
import { SingleStep } from '../setup/SetupFlow'
import { Card, CardDescription, CardHeader, CardTitle } from './ui/Card'

export function SetupSettingsCard(): React.JSX.Element {
  const [open, setOpen] = React.useState<SetupStepId | null>(null)
  return (
    <Card>
      <CardHeader>
        <CardTitle>Run setup again</CardTitle>
        <CardDescription>Open any single setup step.</CardDescription>
      </CardHeader>
      <div className="flex flex-wrap gap-2">
        {SETUP_STEPS.filter((s) => s.id !== 'welcome' && s.id !== 'done').map((s) => (
          <button
            key={s.id}
            type="button"
            onClick={() => setOpen(s.id)}
            className="min-h-11 rounded-[var(--radius)] border border-[var(--border)] px-4 text-sm font-medium hover:bg-[var(--muted)]"
          >
            {s.title}
          </button>
        ))}
      </div>
      {open && <SingleStep stepId={open} onClose={() => setOpen(null)} />}
    </Card>
  )
}
