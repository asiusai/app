// Writes the demo drive in the clear, as the demo device opens it: fcamera.mp4, ecamera.mp4, dcamera.mp4, qcamera.mp4, rlog.zst, qlog.zst.
// The stored files in public/demo/ are encrypted. Usage: bun scripts/demo-files.ts <out-dir>
import { mkdir, writeFile } from 'node:fs/promises'
import { resolve } from 'node:path'
import { demoPublicFiles } from '../src/demo/public-files.ts'

const out = resolve(process.argv[2] ?? '')
if (!process.argv[2]) throw new Error('Usage: bun scripts/demo-files.ts <out-dir>')
await mkdir(out, { recursive: true })
for (const name of ['fcamera.mp4', 'ecamera.mp4', 'dcamera.mp4', 'qcamera.mp4']) await writeFile(resolve(out, name), new Uint8Array(await (await demoPublicFiles.video(`0/${name}`)).arrayBuffer()))
for (const name of ['rlog.zst', 'qlog.zst']) await writeFile(resolve(out, name), await demoPublicFiles.bytes(`0/${name}`))
console.log(`Wrote the clear demo drive to ${out}`)
