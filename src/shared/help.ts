/** Help pages on the Vantis website. The one place these addresses live. */
export const HELP_BASE_URL = 'https://vantispos.vercel.app/help/'

export const HELP_PAGES = {
  'getting-started': 'Getting started',
  'system-requirements': 'What your computer needs',
  'install-windows': 'Installing on Windows',
  'windows-warning': 'The Windows warning when you install',
  'license-key': 'Your license key',
  'catalogue-file': 'Getting your supplier catalogue file',
  'pricing-setup': 'Setting your prices',
  'hardware-setup': 'Printers, scanners and other hardware',
  backups: 'Backups',
  'import-customers': 'Bringing your customers and tab balances',
  'practice-mode': 'Practice mode',
  'get-help': 'Getting help'
} as const

export type HelpSlug = keyof typeof HELP_PAGES

export const helpUrl = (slug: HelpSlug): string => `${HELP_BASE_URL}${slug}`
