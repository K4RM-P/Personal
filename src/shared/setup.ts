/** First-run setup: step list and progress logic (pure, shared by main and renderer). */
import {
  calculateRetailPriceCents,
  DEFAULT_PRICING_TIERS,
  type PricingTier
} from './pricingEngine'

export const SETUP_STEPS = [
  { id: 'welcome', title: 'Welcome' },
  { id: 'license', title: 'License key' },
  { id: 'pharmacy', title: 'Your pharmacy' },
  { id: 'owner', title: 'Owner login' },
  { id: 'products', title: 'Products' },
  { id: 'pricing', title: 'Pricing' },
  { id: 'hardware', title: 'Hardware' },
  { id: 'backups', title: 'Backups' },
  { id: 'customers', title: 'Bring your customers' },
  { id: 'practice', title: 'Practice' },
  { id: 'done', title: 'All set' }
] as const

export type SetupStepId = (typeof SETUP_STEPS)[number]['id']
export type StepResult = 'done' | 'skipped'

export interface SetupState {
  completed: boolean
  current: SetupStepId
  steps: Partial<Record<SetupStepId, StepResult>>
}

export interface SetupStatus {
  state: SetupState
  hasUsers: boolean
}

export const initialSetupState = (): SetupState => ({
  completed: false,
  current: 'welcome',
  steps: {}
})

export const stepIndex = (id: SetupStepId): number => SETUP_STEPS.findIndex((s) => s.id === id)

export function previousStep(state: SetupState): SetupState {
  const i = Math.max(0, stepIndex(state.current) - 1)
  return { ...state, current: SETUP_STEPS[i].id }
}

/** Records the outcome of the current step and moves on. A later "skip" never undoes a "done". */
export function advanceStep(state: SetupState, result: StepResult): SetupState {
  const id = state.current
  const next = SETUP_STEPS[Math.min(SETUP_STEPS.length - 1, stepIndex(id) + 1)].id
  const recorded = state.steps[id] === 'done' ? 'done' : result
  return { ...state, current: next, steps: { ...state.steps, [id]: recorded } }
}

/** Tolerates anything stored on disk: unknown steps fall back to the start. */
export function parseSetupState(raw: string | null | undefined): SetupState | null {
  if (!raw) return null
  try {
    const v = JSON.parse(raw) as Partial<SetupState>
    if (typeof v.completed !== 'boolean') return null
    return {
      completed: v.completed,
      current: SETUP_STEPS.some((s) => s.id === v.current) ? v.current! : 'welcome',
      steps: v.steps ?? {}
    }
  } catch {
    return null
  }
}

/** Formats a license key as it is typed or pasted: VNTS-XXXXX-XXXXX-... */
export function formatLicenseKeyTyping(raw: string): string {
  const compact = raw.toUpperCase().replace(/[^0-9A-Z]/g, '')
  if ('VNTS'.startsWith(compact)) return compact
  const body = (compact.startsWith('VNTS') ? compact.slice(4) : compact)
    .replace(/O/g, '0')
    .replace(/[IL]/g, '1')
    .slice(0, 30)
  return ['VNTS', ...(body.match(/.{1,5}/g) ?? [])].join('-')
}

export const isCompleteLicenseKey = (key: string): boolean =>
  /^VNTS(-[0-9A-HJKMNP-TV-Z]{5}){6}$/.test(key)

export const STARTER_PRICING_TIERS: PricingTier[] = DEFAULT_PRICING_TIERS

export type PricingMode = 'tiers' | 'supplier'

export const EXAMPLE_COSTS_CENTS = [250, 800, 2400]

/** Cost to shelf price examples. Supplier retail has no formula, so those show the list price. */
export function priceExamples(
  tiers: PricingTier[],
  costs: number[] = EXAMPLE_COSTS_CENTS
): { costCents: number; priceCents: number }[] {
  return costs.map((costCents) => ({
    costCents,
    priceCents: calculateRetailPriceCents(costCents, tiers)
  }))
}
