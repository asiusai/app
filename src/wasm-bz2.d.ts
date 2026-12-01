declare module '@commaai/wasm-bz2' {
  export type Stream = {
    onData(callback: (chunk: Uint8Array) => void): void
  }

  export function start(): Promise<Stream>
  export function sendNextChunk(stream: Stream, chunk: Uint8Array): void
  export function flush(stream: Stream): void
  export function finish(stream: Stream): Promise<void>
}
