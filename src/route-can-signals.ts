import { canSampleIndex, type RouteCanSample } from './route-can-data.ts'
import { decodeSignals, type DbcMessage } from './route-dbc.ts'

type SignalValue = ReturnType<typeof decodeSignals>[number] & { time: number }

// A multiplexed packet updates one group. Retain each group's latest recorded
// values without changing the signal list or borrowing values from future frames.
export class CanSignalTimeline {
  private index = -1
  private values = new Map<string, SignalValue>()

  constructor(
    private samples: RouteCanSample[],
    private definition: DbcMessage,
  ) {}

  at(time: number) {
    const target = canSampleIndex(this.samples, time)
    if (target < this.index) {
      this.index = -1
      this.values.clear()
    }
    while (this.index < target) {
      const sample = this.samples[++this.index]!
      for (const value of decodeSignals(this.definition, sample.hex)) this.values.set(value.name, { ...value, time: sample.time })
    }
    return this.values
  }
}
