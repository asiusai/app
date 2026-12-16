import { DEVICE_METHODS, type DeviceMethod, type DeviceMethodParams, type DeviceMethodResult } from '../device-methods.ts'
import type { TransportClient } from './transport.ts'
import { rpcError } from '../device-errors.ts'

type CallArgs<M extends DeviceMethod> = undefined extends DeviceMethodParams<M> ? [params?: DeviceMethodParams<M>, timeout?: number] : [params: DeviceMethodParams<M>, timeout?: number]
type Pending = { method: DeviceMethod; resolve: (result: never) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }

export const deviceRpc = (client: TransportClient, device: string) => {
  const pending = new Map<string, Pending>()
  const previousOnMessage = client.onmessage

  const onmessage = (text: string, from: string) => {
    let message: any
    try {
      message = JSON.parse(text)
    } catch {
      return previousOnMessage?.(text, from)
    }

    const request = from === device && message?.jsonrpc === '2.0' && typeof message.id === 'string' ? pending.get(message.id) : undefined
    if (!request) return previousOnMessage?.(text, from)

    clearTimeout(request.timer)
    pending.delete(message.id)
    if (message.error) return request.reject(rpcError(message.error) ?? new Error('Device method failed'))

    try {
      request.resolve(DEVICE_METHODS[request.method].result.parse(message.result) as never)
    } catch (error) {
      request.reject(error instanceof Error ? error : new Error(String(error)))
    }
  }
  client.onmessage = onmessage

  const call = <M extends DeviceMethod>(method: M, ...[params, timeout = 10_000]: CallArgs<M>): Promise<DeviceMethodResult<M>> => {
    // Tabs sharing an app identity receive the same device replies.
    const id = crypto.randomUUID()
    const body = JSON.stringify({ jsonrpc: '2.0', id, method, params: DEVICE_METHODS[method].params.parse(params) })

    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        pending.delete(id)
        reject(new Error(`${method} timed out`))
      }, timeout)
      pending.set(id, { method, resolve: resolve as (result: never) => void, reject, timer })

      const fail = (error: unknown) => {
        if (!pending.has(id)) return
        clearTimeout(timer)
        pending.delete(id)
        reject(error instanceof Error ? error : new Error(String(error)))
      }
      void client.sendText(device, body).then((sent) => !sent && fail(`Failed to send ${method}`), fail)
    })
  }

  const close = () => {
    if (client.onmessage === onmessage) client.onmessage = previousOnMessage
    for (const request of pending.values()) {
      clearTimeout(request.timer)
      request.reject(new Error('Device client closed'))
    }
    pending.clear()
  }

  return { call, close }
}
