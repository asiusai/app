// Car brand marks live in public/car-brands. See LICENSE.md there for sources.
// Unknown brands use the Asius mark.
const BRANDS = new Set([
  'acura',
  'audi',
  'buick',
  'cadillac',
  'chevrolet',
  'chrysler',
  'citroen',
  'dodge',
  'ford',
  'genesis',
  'gmc',
  'honda',
  'hyundai',
  'infiniti',
  'jeep',
  'kia',
  'lexus',
  'lincoln',
  'mazda',
  'nissan',
  'opel',
  'peugeot',
  'ram',
  'rivian',
  'seat',
  'skoda',
  'subaru',
  'tesla',
  'toyota',
  'volkswagen',
])

// openpilot platform names that differ from the brand shown on the car.
const PLATFORM_BRANDS: Record<string, string> = { gm: 'chevrolet' }
export type DeviceCar = { brand?: string; fingerprint?: string }

const text = (value: unknown) => typeof value === 'string' ? value.trim() : ''

export function identifiedCar(brand: unknown, fingerprint: unknown): DeviceCar | undefined {
  const make = text(brand)
  const model = text(fingerprint)
  if ((!make && !model) || make.toLowerCase() === 'mock' || model.toLowerCase() === 'mock') return undefined
  return { brand: make || undefined, fingerprint: model || undefined }
}

export function carBrand(car?: DeviceCar): string | undefined {
  const make = car?.fingerprint?.toLowerCase().split(/[\s_./-]+/).find(token => BRANDS.has(token))
  if (make) return make
  const platform = car?.brand?.toLowerCase()
  const brand = platform && (PLATFORM_BRANDS[platform] ?? platform)
  return brand && BRANDS.has(brand) ? brand : undefined
}

export function carDisplayName(car?: DeviceCar) {
  const name = car?.fingerprint || car?.brand
  if (!name) return undefined
  return name.replaceAll('_', ' ').split(/\s+/).map((word, index) => {
    if (index === 0 && ['GMC', 'BMW', 'BYD', 'GM'].includes(word.toUpperCase())) return word.toUpperCase()
    if ((index > 0 && word.length <= 3) || /\d/.test(word)) return word
    return word[0].toUpperCase() + word.slice(1).toLowerCase()
  }).join(' ')
}

export const brandLogo = (brand: string | undefined) => (brand && BRANDS.has(brand) ? `/car-brands/${brand}.svg` : undefined)

const cacheKey = (device: string) => `asius:car:${device}`
const savedCarCache = new Map<string, { raw: string | null; parsed: DeviceCar | undefined }>()

export function savedCar(device: string): DeviceCar | undefined {
  try {
    const key = cacheKey(device)
    const raw = localStorage.getItem(key)
    const cached = savedCarCache.get(key)
    if (cached && cached.raw === raw) return cached.parsed
    const value = JSON.parse(raw ?? 'null')
    const parsed = identifiedCar(value?.brand, value?.fingerprint)
    savedCarCache.set(key, { raw, parsed })
    return parsed
  } catch {
    return undefined
  }
}

export function saveCar(device: string, car: DeviceCar) {
  try {
    const key = cacheKey(device)
    const value = JSON.stringify(car)
    if (localStorage.getItem(key) !== value) localStorage.setItem(key, value)
    savedCarCache.set(key, { raw: value, parsed: identifiedCar(car.brand, car.fingerprint) })
  } catch {
    // The live report still supplies the identity when storage is unavailable.
  }
}
