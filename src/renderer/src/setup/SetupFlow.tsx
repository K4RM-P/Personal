/** First-run setup: one step per screen, progress saved after every move. */
import * as React from 'react'
import {
  advanceStep,
  previousStep,
  SETUP_STEPS,
  type SetupState,
  type SetupStepId,
  type StepResult
} from '@shared/setup'
import type { HelpSlug } from '@shared/help'
import { BookCallLink } from '../components/BookCallLink'
import { CustomerImport } from '../components/CustomerImport'
import { PracticeToggle } from '../components/PracticeMode'
import { Card } from '../components/ui/Card'
import { LicenseStep, OwnerStep, PharmacyStep, WelcomeStep } from './accountSteps'
import { BackupStep, HardwareStep, PricingStep, ProductsStep } from './storeSteps'
import { StepFrame, secondaryButton, type StepNav } from './ui'

function CustomersStep({ nav }: { nav: StepNav }): React.JSX.Element {
  const [imported, setImported] = React.useState(false)
  React.useEffect(() => {
    void window.api.customerImport.last().then((l) => setImported(!!l))
  }, [])
  return (
    <StepFrame
      nav={nav}
      title="Bring your customers"
      help="import-customers"
      nextDisabled={!imported}
      skippable
    >
      <p>Optional. Import your customer list and what each person owes on their tab.</p>
      <CustomerImport
        onImported={() => void window.api.customerImport.last().then((l) => setImported(!!l))}
      />
    </StepFrame>
  )
}

function PracticeStep({ nav }: { nav: StepNav }): React.JSX.Element {
  return (
    <StepFrame nav={nav} title="Practise first" help="practice-mode">
      <p>
        Turn on Practice mode to ring up pretend sales. Receipts say PRACTICE and nothing is counted.
        Turn it off in Settings when you are ready to sell.
      </p>
      <Card>
        <PracticeToggle />
      </Card>
    </StepFrame>
  )
}

const STEP_HELP: Partial<Record<SetupStepId, HelpSlug>> = {
  done: 'get-help'
}

function DoneStep({
  nav,
  state,
  open
}: {
  nav: StepNav
  state: SetupState
  open: (id: SetupStepId) => void
}): React.JSX.Element {
  const listed = SETUP_STEPS.filter((s) => s.id !== 'welcome' && s.id !== 'done')
  return (
    <StepFrame nav={nav} title="You are ready" help={STEP_HELP.done!} nextLabel="Start selling">
      <ul className="space-y-2">
        {listed.map((s) => {
          const done = state.steps[s.id] === 'done'
          return (
            <li
              key={s.id}
              className="flex items-center justify-between gap-3 rounded-[var(--radius)] border border-[var(--border)] bg-[var(--card)] px-4 py-2"
            >
              <span>
                <strong>{s.title}</strong>: {done ? 'set up' : 'skipped'}
              </span>
              {!done && (
                <button type="button" className={secondaryButton} onClick={() => open(s.id)}>
                  Finish it
                </button>
              )}
            </li>
          )
        })}
      </ul>
      <p className="text-sm text-[var(--muted-foreground)]">
        You can run any of these again from Settings.
      </p>
      <BookCallLink />
    </StepFrame>
  )
}

function Step({
  nav,
  state,
  open
}: {
  nav: StepNav
  state: SetupState
  open: (id: SetupStepId) => void
}): React.JSX.Element {
  switch (nav.stepId) {
    case 'welcome':
      return <WelcomeStep nav={nav} />
    case 'license':
      return <LicenseStep nav={nav} />
    case 'pharmacy':
      return <PharmacyStep nav={nav} />
    case 'owner':
      return <OwnerStep nav={nav} />
    case 'products':
      return <ProductsStep nav={nav} />
    case 'pricing':
      return <PricingStep nav={nav} />
    case 'hardware':
      return <HardwareStep nav={nav} />
    case 'backups':
      return <BackupStep nav={nav} />
    case 'customers':
      return <CustomersStep nav={nav} />
    case 'practice':
      return <PracticeStep nav={nav} />
    case 'done':
      return <DoneStep nav={nav} state={state} open={open} />
  }
}

export function SetupFlow({ onFinished }: { onFinished: () => void }): React.JSX.Element | null {
  const [state, setState] = React.useState<SetupState | null>(null)
  /** A skipped step opened from the summary; it returns there afterwards. */
  const [revisit, setRevisit] = React.useState<SetupStepId | null>(null)

  React.useEffect(() => {
    void window.api.setup.getStatus().then((s) => setState(s.state))
  }, [])

  const save = (next: SetupState): void => {
    setState(next)
    void window.api.setup.saveState(next).catch(() => undefined)
  }

  if (!state) return null
  const current = revisit ?? state.current

  const finishStep = (result: StepResult): void => {
    if (revisit) {
      if (result === 'done') save({ ...state, steps: { ...state.steps, [revisit]: 'done' } })
      setRevisit(null)
      return
    }
    if (current === 'done') {
      void window.api.setup.saveState({ ...state, completed: true }).then(onFinished)
      return
    }
    save(advanceStep(state, result))
  }

  const nav: StepNav = {
    stepId: current,
    single: !!revisit,
    back: revisit
      ? () => setRevisit(null)
      : current === 'welcome'
        ? undefined
        : () => save(previousStep(state)),
    done: () => finishStep('done'),
    skip: () => finishStep('skipped')
  }
  return <Step key={current} nav={nav} state={state} open={setRevisit} />
}

/** One step on its own, for "Run setup again" in Settings. */
export function SingleStep({
  stepId,
  onClose
}: {
  stepId: SetupStepId
  onClose: () => void
}): React.JSX.Element {
  const nav: StepNav = { stepId, single: true, back: onClose, done: onClose, skip: onClose }
  return <Step nav={nav} state={{ completed: true, current: stepId, steps: {} }} open={() => {}} />
}
