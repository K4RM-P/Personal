// End-to-end: launches the real built app (Playwright for Electron).
//   1. Fresh database -> the whole setup wizard, against a fake portal.
//   2. Copy of an existing database -> the wizard never appears.
// Run with: npm run test:e2e
import { _electron as electron } from 'playwright'
import { execSync } from 'node:child_process'
import { copyFileSync, mkdtempSync } from 'node:fs'
import { createServer } from 'node:http'
import { generateKeyPairSync, sign } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import assert from 'node:assert/strict'

const { publicKey, privateKey } = generateKeyPairSync('ed25519')
const publicB64 = publicKey.export({ format: 'der', type: 'spki' }).toString('base64')
const b64u = (b) => Buffer.from(b).toString('base64url')

const portal = createServer((req, res) => {
  let body = ''
  req.on('data', (c) => (body += c))
  req.on('end', () => {
    const { deviceId } = JSON.parse(body || '{}')
    const now = Math.floor(Date.now() / 1000)
    const head = b64u(JSON.stringify({ alg: 'EdDSA', typ: 'JWT', kid: 'v1' }))
    const claims = b64u(
      JSON.stringify({ org: 'o', dev: deviceId, state: 'active', reason: 'ok', iat: now, exp: now + 604800 })
    )
    const sig = b64u(sign(null, Buffer.from(`${head}.${claims}`), privateKey))
    res.setHeader('content-type', 'application/json')
    res.end(JSON.stringify({ token: `${head}.${claims}.${sig}` }))
  })
})
await new Promise((r) => portal.listen(0, '127.0.0.1', r))
const portalUrl = `http://127.0.0.1:${portal.address().port}`

console.log('building app against the fake portal...')
execSync('npx electron-vite build --mode e2e', {
  stdio: 'inherit',
  env: { ...process.env, MAIN_VITE_PORTAL_URL: portalUrl, MAIN_VITE_LICENSE_PUBLIC_KEY: publicB64 }
})

const work = mkdtempSync(join(tmpdir(), 'vantis-e2e-'))
const freshDb = join(work, 'fresh.db')
execSync('npx prisma migrate deploy', { stdio: 'ignore', env: { ...process.env, DATABASE_URL: `file:${freshDb}` } })
const existingDb = join(work, 'existing.db')
copyFileSync(freshDb, existingDb)
execSync(
  `sqlite3 "${existingDb}" "INSERT INTO User (fullName,passwordHash,role) VALUES ('Altona Owner','x','MANAGER'); INSERT INTO Product (sku,name,costCents,priceCents,updatedAt) VALUES ('A','Thing',100,200,CURRENT_TIMESTAMP);"`
)

const launch = (db, name) =>
  electron.launch({
    args: ['.', `--user-data-dir=${join(work, name)}`],
    env: { ...process.env, DATABASE_URL: `file:${db}`, ELECTRON_RENDERER_URL: '' }
  })

// ---- 1. fresh install: the whole wizard ----
{
  const app = await launch(freshDb, 'fresh-profile')
  const page = await app.firstWindow()
  const click = (name) => page.getByRole('button', { name, exact: true }).click()
  await page.getByText('Welcome to Vantis').waitFor()
  await click('Get started')

  await page.getByLabel('License key').fill('vnts7k2qd0m9xr7k2qd0m9xr7k2qd0m9xr')
  assert.equal(await page.getByLabel('License key').inputValue(), 'VNTS-7K2QD-0M9XR-7K2QD-0M9XR-7K2QD-0M9XR')
  await click('Activate')

  await page.getByLabel('Pharmacy name').fill('Test Pharmacy')
  await page.getByLabel('Phone').fill('416-555-0100')
  await page.getByLabel('Address', { exact: true }).fill('1 Main St, Toronto')
  await click('Next')

  await page.getByLabel('Full name').fill('Pat Owner')
  await page.getByLabel('Password (at least 8 characters)').fill('correct-horse')
  await page.getByLabel('Type the password again').fill('correct-horse')
  await click('Create my login')
  await page.getByText('Signed in as Pat Owner').waitFor()

  // Close and reopen halfway: progress must be remembered (owner step is saved on Next).
  await click('Next')
  await page.getByText('Add your products').waitFor()
  await app.close()

  const again = await launch(freshDb, 'fresh-profile')
  const page2 = await again.firstWindow()
  await page2.locator('input').first().fill('Pat Owner') // sign back in first
  await page2.locator('input[type=password]').fill('correct-horse')
  await page2.getByRole('button', { name: 'Sign In', exact: true }).click()
  await page2.getByText('Add your products').waitFor()
  const next = (name) => page2.getByRole('button', { name, exact: true }).click()
  await next('Skip for now') // products
  await page2.getByText('Set your prices').waitFor()
  await next('Next')
  await page2.getByText('Check your hardware').waitFor()
  await next('Skip for now')
  await page2.getByText('Back up your data').waitFor()
  await next('Skip for now')
  await page2.getByText('Bring your customers').waitFor()
  await next('Skip for now')
  await page2.getByText('Practise first').waitFor()
  await next('Next')
  await page2.getByText('You are ready').waitFor()
  await page2.getByText('Products: skipped').waitFor()
  await next('Start selling')
  await page2.getByRole('button', { name: 'Checkout' }).first().waitFor()
  await again.close()
  console.log('PASS fresh install: full wizard, resumed after restart')
}

// ---- 2. existing install: no wizard ----
{
  const app = await launch(existingDb, 'existing-profile')
  const page = await app.firstWindow()
  await page.getByRole('button', { name: 'Sign In', exact: true }).waitFor()
  assert.equal(await page.getByText('Welcome to Vantis').count(), 0)
  assert.equal(await page.getByRole('progressbar').count(), 0)
  await app.close()
  console.log('PASS existing install: wizard never shown')
}
portal.close()
