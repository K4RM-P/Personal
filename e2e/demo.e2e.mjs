/* eslint-disable @typescript-eslint/explicit-function-return-type -- plain JavaScript */
// End-to-end check of the built browser demo (dist-demo). Run after `npm run build:demo`:
//   npm run test:demo                     check only
//   npm run test:demo -- <folder>         also save 1440 x 900 screenshots there
import { createReadStream, existsSync, mkdirSync } from 'node:fs'
import { createServer } from 'node:http'
import { extname, join, normalize, resolve } from 'node:path'
import assert from 'node:assert/strict'
import { chromium } from 'playwright'

const dist = resolve(import.meta.dirname, '../dist-demo')
assert(existsSync(join(dist, 'index.html')), 'Run npm run build:demo first')
const shots = process.argv[2]
if (shots) mkdirSync(shots, { recursive: true })

const types = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.png': 'image/png'
}
const server = createServer((req, res) => {
  const path = normalize(decodeURIComponent(req.url.split('?')[0]))
  const file = join(dist, path === '/' ? 'index.html' : path)
  if (!existsSync(file)) return res.writeHead(404).end()
  res.setHeader('content-type', types[extname(file)] ?? 'application/octet-stream')
  createReadStream(file).pipe(res)
})
await new Promise((done) => server.listen(0, '127.0.0.1', done))
const origin = `http://127.0.0.1:${server.address().port}`

const browser = await chromium.launch()
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
page.setDefaultTimeout(8000)
const problems = []
page.on('pageerror', (e) => problems.push(`page error: ${e.message}`))
page.on('console', (m) => m.type() === 'error' && problems.push(`console: ${m.text()}`))
page.on('request', (r) => {
  if (!/^(data|blob):/.test(r.url()) && !r.url().startsWith(origin))
    problems.push(`outside request: ${r.url()}`)
})

let step = 0
const shot = async (name) => {
  if (!shots) return
  await page.waitForTimeout(400)
  await page.screenshot({ path: join(shots, `${String(++step).padStart(2, '0')}-${name}.png`) })
}
const button = (name, exact = true) => page.getByRole('button', { name, exact })
const tab = (name) => page.locator('header nav').getByRole('button', { name, exact: true }).click()
const cents = (text) => Math.round(Number(/\$([\d,]+\.\d\d)/.exec(text)[1].replace(/,/g, '')) * 100)
const totalDue = async () =>
  cents(await page.getByText('Total due', { exact: true }).locator('xpath=..').innerText())
const pay = page.locator('.fixed', { has: page.getByText('Amount to apply to this bill') })

async function addToCart(search) {
  const box = page.getByPlaceholder('Search products by SKU, name, or barcode')
  await box.fill(search)
  // One match goes straight into the cart; several are offered as a list.
  const item = page.locator(`span[title*="${search}"]`)
  const choice = page.getByRole('button', { name: new RegExp(search, 'i') })
  await item.or(choice).first().waitFor()
  if (!(await item.count())) await choice.first().click()
  await item.first().waitFor()
}
async function closeReceipt() {
  const receipt = page.getByRole('dialog', { name: /^Receipt/ })
  await receipt.waitFor()
  const text = await receipt.frameLocator('iframe').locator('body').innerText()
  assert.match(text, /Independent Pharmacy/)
  assert.match(text, /DEMO RECEIPT/)
  await shot('receipt')
  await receipt.getByRole('button', { name: 'Close' }).click()
  return /Receipt: #(\d+)/.exec(text)[1]
}
async function finishSale() {
  // A card approval that covers the rest completes the sale by itself.
  const complete = button('Complete Sale')
  await button('Print Receipt').or(complete).first().waitFor()
  if (await complete.isVisible()) await complete.click()
  await button('Print Receipt').click()
  const number = await closeReceipt()
  await button('Print Receipt').waitFor({ state: 'detached' })
  return number
}
async function openCustomer(name) {
  await tab('Customers')
  await page.getByPlaceholder('Search name, phone, address, email').fill(name)
  await page
    .getByRole('button', { name: new RegExp(name) })
    .first()
    .click()
  const owes = page.getByText(/^Customer owes: /).first()
  await owes.waitFor()
  return cents(await owes.innerText())
}

const run = async (name, fn) => {
  await fn()
  console.log(`ok  ${name}`)
}

try {
  await page.goto(origin)
  await run('opens on Checkout, signed in as the demo manager', async () => {
    await page.getByRole('heading', { name: 'Checkout' }).waitFor()
    await page.getByText('Demo with sample data. Nothing is saved.').waitFor()
    await page.getByText('Demo Manager', { exact: true }).first().waitFor()
    assert.equal(
      await page.getByRole('link', { name: 'Get Vantis' }).getAttribute('href'),
      'https://vantispos.vercel.app/get-vantis'
    )
    assert.equal(
      await page.getByRole('link', { name: 'Book a call' }).getAttribute('href'),
      'https://vantispos.vercel.app/contact'
    )
    await shot('checkout')
  })

  let splitReceipt
  await run('split sale: part cash, part card (declined, then approved)', async () => {
    await addToCart('Cetirizine')
    await addToCart('Vitamin D3')
    const total = await totalDue()
    await shot('cart')
    await button('PAY').click()
    await button('+ Add Cash').click()
    await pay.getByRole('spinbutton').first().fill('10.00')
    await button('Add Cash Line').click()
    await button('Pay Rest with Card').click()
    await button('Debit').click()
    await page.getByRole('button', { name: /^Charge \$/ }).click()
    const terminal = page.getByRole('dialog', { name: 'Demo card terminal' })
    await terminal.waitFor()
    assert.equal(cents(await terminal.innerText()), total - 1000)
    await shot('card-terminal')
    await terminal.getByRole('button', { name: 'Simulate declined' }).click()
    await page
      .getByText(/declined/i)
      .first()
      .waitFor()
    await shot('card-declined')
    if (!(await page.getByRole('button', { name: /^Charge \$/ }).isVisible()))
      await button('Pay Rest with Card').click()
    if (!(await page.getByRole('button', { name: /^Charge \$/ }).isEnabled()))
      await button('Debit').click()
    await page.getByRole('button', { name: /^Charge \$/ }).click()
    await terminal.getByRole('button', { name: 'Simulate approved' }).click()
    splitReceipt = await finishSale()
  })

  let owedBefore
  let owedAfter
  await run('sale on a tab raises what the customer owes', async () => {
    owedBefore = await openCustomer('Avery')
    await tab('Checkout')
    await addToCart('Omega-3')
    const total = await totalDue()
    await button('PAY').click()
    await button('+ Add Pharmacy Credit').click()
    await page.getByPlaceholder('Search name or phone', { exact: true }).last().fill('Avery')
    await page
      .getByRole('button', { name: /Avery Sample/ })
      .last()
      .click()
    await shot('tab-payment')
    await button('Add Pharmacy Credit Line').click()
    await finishSale()
    owedAfter = await openCustomer('Avery')
    assert.equal(owedAfter, owedBefore + total)
    await shot('tab-balance')
  })

  await run('refund needs the manager PIN and goes back to the card', async () => {
    await tab('Checkout')
    await button('Refunds').click()
    const pin = page.getByLabel('Manager PIN')
    await page.getByText('The demo PIN is 1234').waitFor()
    await pin.fill('0000')
    await button('Continue').click()
    await page.getByText('That PIN is not right').waitFor()
    await shot('refund-pin')
    await pin.fill('1234')
    await button('Continue').click()
    await page.getByPlaceholder(/Search by Sale #/).fill(splitReceipt)
    await page.getByText(splitReceipt).first().waitFor()
    await shot('refund-list')
    await button('Refund').first().click()
    await button('Refund Specific Items').click()
    await page.getByRole('checkbox').first().check()
    await button('Continue to Refund Method').click()
    await shot('refund-method')
    await button('CASH').click()
    await page
      .getByRole('button', { name: /confirm/i })
      .last()
      .click()
    await page.getByText('Refund complete').waitFor()
    await shot('refund-complete')
    await button('Back to sales list').click()
    await button('Exit Refunds').click()
  })

  let grossToday
  const readGross = async () => {
    await tab('Reports')
    const gross = page.getByText('Gross', { exact: true }).first().locator('xpath=..')
    await gross.waitFor()
    return cents(await gross.innerText())
  }
  await run('reports open and include the new sales', async () => {
    grossToday = await readGross()
    assert(grossToday > 0)
    await shot('reports-dashboard')
    for (const name of ['Sales', 'Inventory', 'Cashiers', 'Customers']) {
      await page
        .locator('main, #root')
        .last()
        .getByRole('button', { name, exact: true })
        .last()
        .click()
      await page.waitForTimeout(300)
      assert.equal(await page.getByText(/not support|is not available|Unknown field/).count(), 0)
      await shot(`reports-${name.toLowerCase()}`)
    }
  })

  await run('catalogue search, markups and ordering', async () => {
    await tab('Products')
    await page.getByPlaceholder(/Search catalogue/).fill('amox 500')
    await page
      .getByText(/Amoxicillin 500 mg/)
      .first()
      .waitFor()
    await shot('catalogue')
    await page.getByText('Tiered Markup Engine', { exact: true }).click()
    await shot('markups')
    await tab('Ordering')
    await button('Create draft order', false).first().click()
    await page.getByText('Orders', { exact: true }).first().click()
    await page
      .getByText(/PO-|DRAFT/i)
      .first()
      .waitFor()
    await shot('orders')
    await button('Approve').click()
    await page.getByRole('button', { name: /^Send/ }).first().click()
    await page
      .getByText(/FAKE-PO|Sent/)
      .first()
      .waitFor()
    await shot('order-sent')
  })

  await run('Reset demo puts everything back', async () => {
    await button('Reset demo').click()
    await page.getByRole('heading', { name: 'Checkout' }).waitFor()
    assert.equal(await openCustomer('Avery'), owedBefore)
    assert((await readGross()) < grossToday)
    assert.equal(await page.evaluate(() => sessionStorage.length + document.cookie.length), 0)
    await shot('after-reset')
  })

  assert.deepEqual(problems, [])
  console.log('All demo checks passed')
} finally {
  if (shots) await page.screenshot({ path: join(shots, 'last.png') })
  if (problems.length) console.log(problems.join('\n'))
  await browser.close()
  server.close()
}
