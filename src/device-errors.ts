/** JSON-RPC error codes of the VamOS agent (vamos docs/agent.md). */
export const METHOD_NOT_AVAILABLE = -32601
export const DEVICE_BUSY = -32001

export class DeviceRpcError extends Error {
  constructor(
    message: string,
    readonly code?: number,
  ) {
    super(message)
    this.name = 'DeviceRpcError'
  }
}

const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error ?? ''))
const codeOf = (error: unknown) => (error instanceof DeviceRpcError ? error.code : undefined)

/** Native sessions pass only the message, so the fixed agent messages also identify the error. */
export const methodUnavailable = (error: unknown) => codeOf(error) === METHOD_NOT_AVAILABLE || /^Method not available\b/i.test(messageOf(error))

/** The busy reason, for example "engaged", or undefined for other errors. */
export const busyReason = (error: unknown) => {
  const match = /^Device is busy(?::\s*(.*))?$/is.exec(messageOf(error).trim())
  if (!match && codeOf(error) !== DEVICE_BUSY) return undefined
  return match?.[1]?.trim() || 'busy'
}

export const busyMessage = (reason: string) => `The device is busy (${reason}). Try again when it is free.`

/** A short message for the UI. */
export const deviceErrorMessage = (error: unknown) => {
  const busy = busyReason(error)
  if (busy) return busyMessage(busy)
  if (methodUnavailable(error)) return 'The installed software does not provide this function.'
  return messageOf(error)
}
