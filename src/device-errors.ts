/** JSON-RPC error codes of vamosd (vamos docs/vamosd.md). Match on codes only: messages are for people. */
export const METHOD_NOT_AVAILABLE = -32601
export const INVALID_PARAMS = -32602
export const DEVICE_BUSY = -32001
export const NOT_AUTHORIZED = -32002
export const PAIRING_MODE_OFF = -32003
export const PAIRING_NOT_CONFIRMED = -32004
export const NOT_ALLOWED = -32005

export class DeviceRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
    readonly data?: unknown,
  ) {
    super(message)
    this.name = 'DeviceRpcError'
  }
}

/** A JSON-RPC error object from the device, or undefined. */
export const rpcError = (value: unknown) => {
  if (!value || typeof value !== 'object') return undefined
  const { code, message, data } = value as { code?: unknown; message?: unknown; data?: unknown }
  return new DeviceRpcError(typeof message === 'string' && message ? message : 'Device method failed', Number.isInteger(code) ? (code as number) : undefined, data)
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error ?? ''))
export const errorCode = (error: unknown) => (error instanceof DeviceRpcError ? error.code : undefined)

export const methodUnavailable = (error: unknown) => errorCode(error) === METHOD_NOT_AVAILABLE

/** The busy reason, for example "engaged", or undefined for other errors. */
export const busyReason = (error: unknown) => {
  if (errorCode(error) !== DEVICE_BUSY) return undefined
  const reason = ((error as DeviceRpcError).data as { reason?: unknown } | undefined)?.reason
  return typeof reason === 'string' && reason ? reason : 'busy'
}

export const busyMessage = (reason: string) => `The device is busy (${reason}). Try again when it is free.`

/** A short message for the UI. */
export const deviceErrorMessage = (error: unknown) => {
  const busy = busyReason(error)
  if (busy) return busyMessage(busy)
  if (methodUnavailable(error)) return 'The installed software does not provide this function.'
  return messageOf(error)
}
