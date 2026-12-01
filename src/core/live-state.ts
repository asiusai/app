type State = Record<string, any>
const object = (value: unknown): value is State => !!value && typeof value === 'object' && !Array.isArray(value)
function merge(old: State, patch: State): State {
  const next = { ...old }
  for (const [key, value] of Object.entries(patch)) {
    if (['__proto__', 'constructor', 'prototype'].includes(key)) continue
    if (value === null) delete next[key]
    else next[key] = object(value) ? merge(object(old[key]) ? old[key] : {}, value) : value
  }
  return next
}

/** Called only after peer authentication and decryption. Keep transport bases separate. */
export class LiveStateDecoder {
  private streams = new Map<string, { stream: string; sequence: number; state: State }>()
  private latest = new Map<string, { boot: string; time: number; retired: Set<string> }>()
  receive(peer: string, kind: string, value: unknown): State | undefined {
    if (!object(value) || typeof value.stream !== 'string' || typeof value.full !== 'boolean' || !Number.isSafeInteger(value.sequence) || value.sequence < 1 || !object(value.changes)) return
    const key = `${peer}:${kind}`
    const old = this.streams.get(key)
    if (old?.stream === value.stream && value.sequence <= old.sequence) return
    if (!value.full && (!old || old.stream !== value.stream || old.sequence !== value.base)) return
    const state = value.full ? merge({}, value.changes) : merge(old!.state, value.changes)
    if (typeof state.bootId !== 'string' || !Number.isFinite(state.sampledAt)) return
    this.streams.set(key, { stream: value.stream, sequence: value.sequence, state })
    const latest = this.latest.get(peer)
    if (latest?.retired.has(state.bootId) || (latest?.boot === state.bootId && state.sampledAt <= latest.time)) return
    const retired = latest?.retired ?? new Set<string>()
    if (latest && latest.boot !== state.bootId) retired.add(latest.boot)
    this.latest.set(peer, { boot: state.bootId, time: state.sampledAt, retired })
    return state
  }
}
