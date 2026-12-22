/** Invented wholesale catalogue. Brands, item numbers and barcodes are made up. */
export interface CatalogueRow {
  itemNumber: string
  displayName: string
  description: string
  genericName: string
  strength: string
  dosageForm: string
  packSize: number
  categoryCode: string
  deptCode: string
  vendorCode: string
  din: string | null
  costPriceCents: number
  listPriceCents: number
  gtinPrimary: string
}

type Line = [
  name: string,
  form: string,
  strengths: string[],
  packs: number[],
  baseCostCents: number,
  category: 'OTC' | 'VIT' | 'FA' | 'HBA' | 'RX'
]

// prettier-ignore
const LINES: Line[] = [
  ['Ibuprofen', 'Tablets', ['200 mg', '400 mg'], [24, 50, 100], 310, 'OTC'],
  ['Acetaminophen', 'Tablets', ['325 mg', '500 mg'], [24, 100, 200], 290, 'OTC'],
  ['Acetaminophen Children', 'Suspension', ['160 mg/5 mL'], [100, 250], 480, 'OTC'],
  ['Naproxen Sodium', 'Caplets', ['220 mg'], [24, 80], 560, 'OTC'],
  ['ASA Low Dose', 'Tablets', ['81 mg'], [30, 120, 180], 340, 'OTC'],
  ['Cetirizine', 'Tablets', ['10 mg', '20 mg'], [18, 36, 84], 690, 'OTC'],
  ['Loratadine', 'Tablets', ['10 mg'], [20, 60], 640, 'OTC'],
  ['Diphenhydramine', 'Caplets', ['25 mg', '50 mg'], [20, 48], 420, 'OTC'],
  ['Dimenhydrinate', 'Tablets', ['50 mg'], [10, 30, 100], 310, 'OTC'],
  ['Famotidine', 'Tablets', ['10 mg', '20 mg'], [30, 60], 780, 'OTC'],
  ['Antacid Extra Strength', 'Chewable Tablets', ['750 mg'], [48, 96], 390, 'OTC'],
  ['Loperamide', 'Caplets', ['2 mg'], [12, 24], 520, 'OTC'],
  ['Polyethylene Glycol 3350', 'Powder', ['17 g'], [14, 30], 940, 'OTC'],
  ['Cough Syrup DM', 'Syrup', ['15 mg/5 mL'], [100, 250], 610, 'OTC'],
  ['Cold and Sinus Day', 'Caplets', ['500 mg'], [20, 40], 700, 'OTC'],
  ['Throat Lozenges Honey Lemon', 'Lozenges', ['5 mg'], [18, 36], 280, 'OTC'],
  ['Saline Nasal Spray', 'Spray', ['0.9%'], [30, 125], 470, 'OTC'],
  ['Hydrocortisone', 'Cream', ['0.5%', '1%'], [15, 30], 450, 'OTC'],
  ['Clotrimazole', 'Cream', ['1%'], [15, 30], 620, 'OTC'],
  ['Lubricating Eye Drops', 'Drops', ['0.5%'], [10, 15], 710, 'OTC'],
  ['Vitamin D3', 'Tablets', ['1000 IU', '2500 IU'], [90, 180, 300], 380, 'VIT'],
  ['Vitamin C', 'Chewable Tablets', ['500 mg', '1000 mg'], [60, 120], 460, 'VIT'],
  ['Vitamin B12', 'Tablets', ['250 mcg', '1000 mcg'], [75, 150], 540, 'VIT'],
  ['Magnesium Citrate', 'Capsules', ['150 mg', '300 mg'], [60, 120], 820, 'VIT'],
  ['Calcium with Vitamin D', 'Caplets', ['500 mg', '650 mg'], [60, 150], 590, 'VIT'],
  ['Omega-3 Fish Oil', 'Softgels', ['1000 mg', '1200 mg'], [90, 180], 980, 'VIT'],
  ['Multivitamin Adult', 'Tablets', ['Daily', '50+'], [90, 180], 890, 'VIT'],
  ['Probiotic', 'Capsules', ['10 billion', '30 billion'], [30, 60], 1350, 'VIT'],
  ['Melatonin', 'Tablets', ['3 mg', '5 mg', '10 mg'], [60, 120], 490, 'VIT'],
  ['Iron Ferrous Fumarate', 'Capsules', ['300 mg'], [30, 100], 760, 'VIT'],
  ['Fabric Bandages', 'Strips', ['Assorted', 'Large'], [30, 100], 260, 'FA'],
  ['Sterile Gauze Pads', 'Pads', ['2 in', '4 in'], [10, 25], 330, 'FA'],
  ['Medical Tape', 'Roll', ['1 in', '2 in'], [1, 3], 190, 'FA'],
  ['Elastic Bandage', 'Roll', ['3 in', '4 in'], [1, 2], 370, 'FA'],
  ['Antiseptic Wipes', 'Wipes', ['Individually Wrapped'], [40, 100], 410, 'FA'],
  ['Digital Thermometer', 'Device', ['Oral'], [1], 690, 'FA'],
  ['Blood Pressure Monitor', 'Device', ['Upper Arm'], [1], 4400, 'FA'],
  ['Hand Sanitizer', 'Gel', ['70%'], [60, 250, 500], 170, 'HBA'],
  ['Moisturizing Lotion', 'Lotion', ['Unscented'], [250, 500], 640, 'HBA'],
  ['Sunscreen', 'Lotion', ['SPF 30', 'SPF 50'], [90, 200], 870, 'HBA'],
  ['Toothpaste Sensitive', 'Paste', ['Mint'], [75, 100], 350, 'HBA'],
  ['Mouthwash', 'Rinse', ['Fresh Mint'], [500, 1000], 420, 'HBA'],
  ['Petroleum Jelly', 'Ointment', ['100%'], [100, 375], 240, 'HBA'],
  ['Amoxicillin', 'Capsules', ['250 mg', '500 mg'], [21, 100], 720, 'RX'],
  ['Atorvastatin', 'Tablets', ['10 mg', '20 mg', '40 mg'], [30, 90], 940, 'RX'],
  ['Metformin', 'Tablets', ['500 mg', '850 mg'], [60, 100], 510, 'RX'],
  ['Amlodipine', 'Tablets', ['5 mg', '10 mg'], [30, 100], 680, 'RX'],
  ['Levothyroxine', 'Tablets', ['50 mcg', '75 mcg', '100 mcg'], [30, 90], 630, 'RX'],
  ['Ramipril', 'Capsules', ['5 mg', '10 mg'], [30, 100], 740, 'RX'],
  ['Pantoprazole', 'Tablets', ['20 mg', '40 mg'], [30, 100], 810, 'RX'],
  ['Salbutamol', 'Inhaler', ['100 mcg'], [200], 560, 'RX'],
  ['Sertraline', 'Capsules', ['50 mg', '100 mg'], [30, 100], 770, 'RX']
]

const BRANDS = [
  { name: 'Northbay', code: 'NBY', factor: 1 },
  { name: 'Maple Lane', code: 'MPL', factor: 1.18 }
]
const DEPT = { OTC: '010', VIT: '020', FA: '030', HBA: '040', RX: '100' } as const

/** Barcodes start with 2, the range reserved for in-store codes, so none match a real product. */
function barcode(n: number): string {
  const body = `2${String(5_000_000_000 + n * 137)}`
  const sum = [...body].reduce((s, d, i) => s + Number(d) * (i % 2 === 0 ? 3 : 1), 0)
  return `${body}${(10 - (sum % 10)) % 10}`.padStart(14, '0')
}

const unitFor = (form: string): string =>
  /Syrup|Suspension|Spray|Lotion|Gel|Rinse|Drops/.test(form)
    ? 'mL'
    : /Cream|Paste|Ointment/.test(form)
      ? 'g'
      : /Inhaler/.test(form)
        ? 'doses'
        : 'ct'

export function buildCatalogue(): CatalogueRow[] {
  const rows: CatalogueRow[] = []
  for (const [name, form, strengths, packs, base, category] of LINES) {
    for (const brand of BRANDS) {
      strengths.forEach((strength, s) => {
        packs.forEach((pack, p) => {
          const n = rows.length + 1
          const cost = Math.round(base * brand.factor * (1 + s * 0.22) * (1 + p * 0.75))
          const displayName = `${brand.name} ${name} ${strength} ${form} ${pack} ${unitFor(form)}`
          rows.push({
            itemNumber: String(400_000 + n * 7),
            displayName,
            description: displayName.toUpperCase().slice(0, 50),
            genericName: name.toUpperCase().slice(0, 30),
            strength: strength.slice(0, 10),
            dosageForm: form.toUpperCase().slice(0, 15),
            packSize: pack,
            categoryCode: category,
            deptCode: DEPT[category],
            vendorCode: brand.code,
            din: category === 'RX' ? String(99_000_000 + n) : null,
            costPriceCents: cost,
            listPriceCents: Math.round(cost * 1.75),
            gtinPrimary: barcode(n)
          })
        })
      })
    }
  }
  return rows
}

/** Shelf products: one popular size of each front-shop line, from the first brand. */
export function isStocked(row: CatalogueRow, seen: Set<string>): boolean {
  if (row.categoryCode === 'RX' || row.vendorCode !== 'NBY' || seen.has(row.genericName))
    return false
  seen.add(row.genericName)
  return true
}
