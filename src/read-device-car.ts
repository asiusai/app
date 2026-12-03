import { Message } from 'capnp-ts'
import type { AppClient } from './app-client.ts'
import { identifiedCar } from './car-brands.ts'
import { CarParams } from './log-reader/capnp/car.capnp.ts'
import { ParamCatalog } from './openpilot-methods.ts'
import { decodeParameterChunk, loadParameterValue } from './parameter-values.ts'

export async function readDeviceCar(client: AppClient, device: string, signal: AbortSignal) {
  const name = 'CarParamsPersistent'
  signal.throwIfAborted()
  const page = ParamCatalog.parse(await client.callMethod(device, 'getParamCatalog', { after: name.slice(0, -1), limit: 1 }))
  const entry = page.params[0]
  if (entry?.name !== name || entry.type !== 'bytes' || !entry.isSet || entry.readOnlyReason || entry.size > 90_000) return
  const encoded = await loadParameterValue(client, device, entry, signal)
  if (!encoded) return
  const params = new Message(decodeParameterChunk(encoded).buffer, false).getRoot(CarParams)
  if (!params.getNotCar()) return identifiedCar(params.getBrand(), params.getCarFingerprint())
}
