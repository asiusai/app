import { join } from 'node:path'

const directory = new URL('../android/app/build/outputs/apk/release/', import.meta.url).pathname
const result = Bun.spawn(['adb', 'shell', 'getprop', 'ro.product.cpu.abilist'], { stdout: 'pipe', stderr: 'inherit' })
const abis = (await new Response(result.stdout).text()).trim().split(',')
if (await result.exited) throw new Error('Connect one Android device, or select it with ANDROID_SERIAL')
const { elements } = await Bun.file(join(directory, 'output-metadata.json')).json()
const apk = abis.flatMap((abi) => elements.filter((element: { filters: { filterType: string; value: string }[] }) => element.filters.some((filter) => filter.filterType === 'ABI' && filter.value === abi)))[0]
if (!apk) throw new Error(`No release APK supports this device: ${abis.join(', ')}`)
const install = Bun.spawn(['adb', 'install', '-r', join(directory, apk.outputFile)], { stdout: 'inherit', stderr: 'inherit' })
process.exit(await install.exited)
