import { expect, test } from 'bun:test'
import { Glob } from 'bun'
import { DEMO_DEVICE_PUBLIC_KEY } from './identity.ts'
import { demoDeviceIdentity } from './keys.ts'
import { demoFileUrl, demoPosition, demoRecording } from './recording.ts'

test('the demo device owns the stored demo drive, and every stored object is in public/', async () => {
  expect(demoRecording.owner).toBe(DEMO_DEVICE_PUBLIC_KEY)
  expect(demoRecording.access.owner).toBe(DEMO_DEVICE_PUBLIC_KEY)
  for (const file of demoRecording.files) {
    expect(file.path).toBe(`recordings/${demoRecording.routeId}/files/${file.file}`)
    expect(Bun.file(new URL(`../../public${demoFileUrl(file.file)}`, import.meta.url)).size).toBe(file.storedLength)
  }
})

test('the demo device identity owns the drive, and its grant is the only one in the stored access document', async () => {
  expect((await demoDeviceIdentity()).publicKey).toBe(DEMO_DEVICE_PUBLIC_KEY)
  expect(demoRecording.recording.encryptedSummary).toBeDefined()
  expect(demoRecording.access.keys.flatMap((key) => key.grants.map((grant) => grant.to))).toEqual([DEMO_DEVICE_PUBLIC_KEY])
})

test('the device position follows the recorded GPS fixes', () => {
  const start = demoPosition(0)
  expect(start.latitude).toBeCloseTo(58.36414, 4)
  expect(start.longitude).toBeCloseTo(26.7405, 4)
  const middle = demoPosition(30)
  expect(middle.speed).toBeGreaterThan(5)
  // The drive repeats.
  expect(demoPosition(60)).toEqual(start)
})

test('app code reaches the demo only through its entry points', async () => {
  // The demo device is the demo folder. The app may start it and tell it apart from real devices, nothing else.
  const allowed: Record<string, RegExp> = {
    'index.tsx': /^\.\/demo\/(identity|client)\.ts$/,
    'app-shell.tsx': /^\.\/demo\/identity\.ts$/,
    'pairing-page.tsx': /^\.\/demo\/identity\.ts$/,
  }
  const offenders: string[] = []
  for await (const path of new Glob('**/*.{ts,tsx}').scan(new URL('..', import.meta.url).pathname)) {
    if (path.startsWith('demo/') || /\.test\.tsx?$/.test(path)) continue
    const source = await Bun.file(new URL(`../${path}`, import.meta.url)).text()
    for (const [, specifier] of source.matchAll(/(?:from|import\()\s*'(\.\/demo\/[^']+)'/g)) if (!allowed[path]?.test(specifier)) offenders.push(`${path}: ${specifier}`)
  }
  expect(offenders).toEqual([])
})
