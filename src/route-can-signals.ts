import { canSampleIndex, type RouteCanSample } from './route-can-data.ts'
import { decodeSignals, type DbcMessage } from './route-dbc.ts'

type SignalValue = ReturnType<typeof decodeSignals>[number] & { time: number }

// A multiplexed packet updates one group. Retain each group's latest recorded
// values without changing the signal list or borrowing values from future frames.
export class CanSignalTimeline {
  private samples: RouteCanSample[]
  private base = 0
  private index = -1
  private values = new Map<string, SignalValue>()

  constructor(
    samples: RouteCanSample[],
    private definition: DbcMessage,
    pruned = 0,
  ) {
    this.samples = samples
    this.base = pruned
    this.index = pruned - 1
  }

  sync(samples: RouteCanSample[], definition: DbcMessage, pruned = 0) {
    if (definition !== this.definition) {
      this.definition = definition
      this.samples = samples
      this.base = pruned
      this.index = pruned - 1
      this.values.clear()
      return
    }
    if (samples === this.samples && pruned === this.base) return
    const delta = pruned - this.base
    if (delta >= 0 && delta < this.samples.length && samples.length > 0 && samples[0] === this.samples[delta]) {
      this.samples = samples
      this.base = pruned
      if (this.index < pruned - 1) this.index = pruned - 1
      return
    }
    this.samples = samples
    this.base = pruned
    this.index = pruned - 1
    this.values.clear()
  }

  at(time: number) {
    const localTarget = canSampleIndex(this.samples, time)
    const target = localTarget < 0 ? this.base - 1 : this.base + localTarget
    if (target < this.index) {
      this.index = this.base - 1
      this.values.clear()
    }
    while (this.index < target) {
      const sample = this.samples[++this.index - this.base]!
      for (const value of decodeSignals(this.definition, sample.hex)) this.values.set(value.name, { ...value, time: sample.time })
    }
    return this.values
  }
}
