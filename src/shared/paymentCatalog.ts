/**
 * Static catalog of terminal providers, shared by main and renderer (no Electron/DOM APIs).
 * The Settings > Payments UI is generated from this, so adding a provider never needs UI branching on names.
 */
export type TerminalProviderId =
  | 'manual'
  | 'stripe'
  | 'square'
  | 'helcim'
  | 'clover'
  | 'moneris_go'
  | 'moneris_core'
  | 'global_payments'
  | 'chase'
  | 'td'
  | 'simulator'

export interface ConfigField {
  key: string
  label: string
  /** Stored with Electron safeStorage, never in plain text, never sent to the renderer after saving. */
  secret?: boolean
  help?: string
  placeholder?: string
  required?: boolean
}

export type PairingKind =
  'none' | 'registration-code' | 'device-code' | 'api-mode' | 'oauth-device' | 'credentials'

export interface ProviderInfo {
  id: TerminalProviderId
  label: string
  phase: 0 | 1 | 2
  /** live = built to the public docs, awaiting a real device run; sandbox-tested; waiting-on-spec = placeholder. */
  status: 'default' | 'built' | 'waiting-on-spec' | 'demo'
  hardware: string[]
  integration: string
  pairing: PairingKind
  /** OAuth is brokered by the Vantis portal for these. */
  oauth?: 'square' | 'clover'
  /** Fields the Manager fills in (non-secret + secret). */
  fields: ConfigField[]
  comingSoon?: boolean
  waitingOn?: string
}

export const PROVIDER_CATALOG: ProviderInfo[] = [
  {
    id: 'manual',
    label: 'Manual / standalone terminal',
    phase: 0,
    status: 'default',
    hardware: ['Any standalone card terminal'],
    integration: 'Cashier keys the amount into the terminal and confirms Approved or Declined',
    pairing: 'none',
    fields: []
  },
  {
    id: 'stripe',
    label: 'Stripe Terminal',
    phase: 1,
    status: 'built',
    hardware: ['BBPOS WisePOS E', 'Stripe Reader S700', 'Stripe Reader S710'],
    integration: 'Server-driven Stripe API (card_present + interac_present, CAD)',
    pairing: 'registration-code',
    fields: [
      {
        key: 'apiKey',
        label: 'Restricted API key',
        secret: true,
        required: true,
        placeholder: 'rk_live_...',
        help: 'Restricted key with Terminal and PaymentIntents write access only.'
      }
    ]
  },
  {
    id: 'square',
    label: 'Square Terminal',
    phase: 1,
    status: 'built',
    hardware: ['Square Terminal'],
    integration: 'Square Terminal API with device-code pairing; OAuth via the Vantis portal',
    pairing: 'device-code',
    oauth: 'square',
    fields: [{ key: 'locationId', label: 'Square location ID', required: true }]
  },
  {
    id: 'helcim',
    label: 'Helcim Smart Terminal',
    phase: 1,
    status: 'built',
    hardware: ['Helcim Smart Terminal', 'Helcim Card Reader'],
    integration: 'Payment Hardware API ("API mode")',
    pairing: 'api-mode',
    fields: [
      {
        key: 'apiToken',
        label: 'Helcim API token',
        secret: true,
        required: true,
        help: 'Needs Processing (Transaction), Transaction Processing admin for refunds, General and Settings read.'
      },
      {
        key: 'deviceCode',
        label: 'Terminal code (4 characters)',
        required: true,
        placeholder: 'DY6L'
      }
    ]
  },
  {
    id: 'clover',
    label: 'Clover',
    phase: 1,
    status: 'built',
    hardware: ['Clover Flex', 'Clover Mini'],
    integration: 'REST Pay Display (cloud or local); OAuth via the Vantis portal',
    pairing: 'oauth-device',
    oauth: 'clover',
    fields: [
      {
        key: 'deviceSerial',
        label: 'Device serial number',
        required: true,
        help: 'Clover Setup app > Devices.'
      },
      { key: 'connection', label: 'Connection (cloud or local)', placeholder: 'cloud' },
      { key: 'localHost', label: 'Local device IP (local only)', placeholder: '192.168.1.50' }
    ]
  },
  {
    id: 'moneris_go',
    label: 'Moneris Go',
    phase: 1,
    status: 'built',
    hardware: ['Moneris Go Terminal', 'Moneris Go PIN Pad'],
    integration: 'Moneris Go Cloud API',
    pairing: 'credentials',
    fields: [
      { key: 'storeId', label: 'Store ID', required: true },
      { key: 'apiToken', label: 'API token', secret: true, required: true },
      {
        key: 'istConfigCode',
        label: 'Integration config code',
        required: true,
        help: 'Provided by Moneris.'
      },
      { key: 'terminalId', label: 'Terminal ID (ECR number)', required: true }
    ]
  },
  {
    id: 'moneris_core',
    label: 'Moneris Core (V400c, Desk/5000, Move/5000)',
    phase: 2,
    status: 'waiting-on-spec',
    hardware: ['Verifone V400c', 'Moneris Desk/5000', 'Moneris Move/5000'],
    integration: 'Core semi-integrated, Direct over Ethernet',
    pairing: 'none',
    comingSoon: true,
    waitingOn: 'Moneris Core semi-integrated Direct ECR spec',
    fields: [
      { key: 'terminalIp', label: 'Terminal IP address' },
      { key: 'terminalPort', label: 'Listening port' }
    ]
  },
  {
    id: 'global_payments',
    label: 'Global Payments Canada',
    phase: 2,
    status: 'waiting-on-spec',
    hardware: ['Desk 5000 Flex', 'Other Global Payments terminals'],
    integration: 'Global Payments developer program or middleware partner',
    pairing: 'none',
    comingSoon: true,
    waitingOn: 'Global Payments developer program or a middleware partner',
    fields: [{ key: 'terminalId', label: 'Terminal ID' }]
  },
  {
    id: 'chase',
    label: 'Chase Canada (Scotiabank merchants)',
    phase: 2,
    status: 'waiting-on-spec',
    hardware: [
      'Ingenico Desk/Move (semi-integrated TSI app)',
      'Chase Payment Terminal Application (WebSocket API)'
    ],
    integration: 'Semi-integrated TSI app or Payment Terminal Application',
    pairing: 'none',
    comingSoon: true,
    waitingOn: 'Chase partnership (possibly via middleware)',
    fields: [{ key: 'terminalId', label: 'Terminal ID' }]
  },
  {
    id: 'td',
    label: 'TD Merchant Solutions (legacy Ingenico)',
    phase: 2,
    status: 'waiting-on-spec',
    hardware: ['Legacy TD Ingenico devices (TD Clover devices use the Clover adapter)'],
    integration: 'Fiserv / TD partnership',
    pairing: 'none',
    comingSoon: true,
    waitingOn: 'Fiserv / TD partnership for legacy devices',
    fields: [{ key: 'terminalId', label: 'Terminal ID' }]
  },
  {
    id: 'simulator',
    label: 'SIMULATOR (demo and training only)',
    phase: 0,
    status: 'demo',
    hardware: ['No hardware. Fake approvals. NOT REAL PAYMENTS.'],
    integration: 'In-app simulator, development builds only',
    pairing: 'none',
    fields: []
  }
]

export function providerInfo(id: string): ProviderInfo | undefined {
  return PROVIDER_CATALOG.find((p) => p.id === id)
}
