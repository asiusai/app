/** Estimate extra delivery delay without comparing the device and browser wall clocks. */
export class LiveStateTiming {
  private clocks = new Map<string, { boot: string; offset: number }>()

  receivedAt(peer: string, boot: string, sampledAt: number, arrival = performance.now(), wall = Date.now()) {
    if (!boot || !Number.isFinite(sampledAt)) return wall
    const offset = arrival - sampledAt * 1000
    const previous = this.clocks.get(peer)
    const baseline = previous?.boot === boot ? Math.min(previous.offset, offset) : offset
    this.clocks.set(peer, { boot, offset: baseline })
    // The fastest observed delivery is the baseline. Later queueing consumes
    // the existing prediction horizon instead of making old fixes fresh again.
    return wall - Math.max(0, offset - baseline)
  }
}
