import { demoFiles } from './files.ts'

/** The demo drive in the clear, opened as the demo device does, from the stored files in `public/`. For tests and tools (Bun). */
export const demoPublicFiles = demoFiles(async (input) => {
  const file = Bun.file(new URL(`../../public${new URL(input, 'https://app.asius.ai').pathname}`, import.meta.url))
  return (await file.exists()) ? new Response(file) : new Response(null, { status: 404 })
})
