/**
 * Builds the browser demo (npm run build:demo) into dist-demo/. Uses plain Vite, so it needs
 * neither the Electron binary nor a generated Prisma client. See docs/demo.md.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import tailwindcss from '@tailwindcss/vite'
import react from '@vitejs/plugin-react'
import { defineConfig, type Plugin } from 'vite'
import { parseSchema } from './src/demo/db/parseSchema'

const root = import.meta.dirname
const main = (p: string): string => resolve(root, 'src/main', p)
const renderer = (p: string): string => resolve(root, 'src/renderer/src', p)
const demo = (p: string): string => resolve(root, 'src/demo', p)

/** App module -> what the demo uses in its place. A replacement may import the original. */
const replacements = new Map([
  [main('ipc/backupHandlers.ts'), demo('stubs/backupHandlers.ts')],
  [main('ipc/dangerZoneHandlers.ts'), demo('stubs/dangerZoneHandlers.ts')],
  [main('ipc/licenseHandlers.ts'), demo('stubs/licenseHandlers.ts')],
  [main('ipc/supportHandlers.ts'), demo('stubs/supportHandlers.ts')],
  [main('receipt/receiptPrinter.ts'), demo('stubs/receiptPrinter.ts')],
  [main('hardware/cashDrawer.ts'), demo('stubs/cashDrawer.ts')],
  [main('payment/registry.ts'), demo('stubs/registry.ts')],
  [main('payment/oauthTokens.ts'), demo('stubs/oauthTokens.ts')],
  [main('backup/backupService.ts'), demo('stubs/backupService.ts')],
  [main('logging/logger.ts'), demo('stubs/logger.ts')],
  [main('reports/reportEmailSender.ts'), demo('stubs/reportEmailSender.ts')],
  [main('reports/reportCsvExporter.ts'), demo('stubs/reportCsvExporter.ts')],
  [main('customerDisplayWindow.ts'), demo('stubs/customerDisplayWindow.ts')],
  [main('customerDisplay/slideMediaStore.ts'), demo('stubs/slideMediaStore.ts')],
  [renderer('context/CurrentUserContext.tsx'), demo('ui/CurrentUserContext.tsx')],
  [renderer('screens/LoginScreen.tsx'), demo('ui/LoginScreen.tsx')],
  [renderer('screens/RefundsScreen.tsx'), demo('ui/RefundsScreen.tsx')],
  [renderer('components/ManagerAuthModal.tsx'), demo('ui/ManagerAuthModal.tsx')]
])

function demoModules(): Plugin {
  const schemaId = 'virtual:demo-schema'
  return {
    name: 'vantis-demo-modules',
    enforce: 'pre',
    async resolveId(source, importer, options) {
      if (source === schemaId) return `\0${schemaId}`
      if (!importer || !source.startsWith('.')) return null
      const found = await this.resolve(source, importer, { ...options, skipSelf: true })
      const replacement = found && replacements.get(found.id)
      return replacement && importer !== replacement ? replacement : null
    },
    load(id) {
      if (id !== `\0${schemaId}`) return null
      const file = resolve(root, 'prisma/schema.prisma')
      this.addWatchFile(file)
      return `export default ${JSON.stringify(parseSchema(readFileSync(file, 'utf8')))}`
    }
  }
}

const { version } = JSON.parse(readFileSync(resolve(root, 'package.json'), 'utf8')) as {
  version: string
}

export default defineConfig({
  root: demo(''),
  base: './',
  publicDir: false,
  envDir: false, // never read .env files into the demo
  plugins: [demoModules(), react(), tailwindcss()],
  define: {
    __DEMO_VERSION__: JSON.stringify(version),
    'process.env.REPORTS_CACHE_TTL_MS': '"0"', // reports show a new sale straight away
    'process.contextIsolated': 'true'
  },
  resolve: {
    alias: [
      { find: '@renderer', replacement: renderer('') },
      { find: '@shared', replacement: resolve(root, 'src/shared') },
      { find: /^electron$/, replacement: demo('shims/electron.ts') },
      { find: /^@prisma\/client$/, replacement: demo('shims/prisma.ts') },
      { find: /^(node:)?fs(\/promises)?$/, replacement: demo('shims/fs.ts') },
      { find: /^(node:)?path$/, replacement: demo('shims/path.ts') },
      { find: /^(node:)?(crypto|os|readline|zlib)$/, replacement: demo('shims/node.ts') }
    ]
  },
  build: {
    outDir: resolve(root, 'dist-demo'),
    emptyOutDir: true,
    sourcemap: false,
    chunkSizeWarningLimit: 1500
  }
})
