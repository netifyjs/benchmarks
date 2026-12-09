import { SharedRingBuffer } from '@netifyjs/netify'

import type {
  DoneReply,
  StartPostCommand,
  StartRingCommand,
  WorkerReply,
} from './worker.ts'

/**
 * One payload size scenario to benchmark
 */
type RingScenario = {
  /**
   * Size of each payload in bytes
   */
  readonly payloadBytes: number

  /**
   * Warm-up message count
   */
  readonly warmupCount: number

  /**
   * Measured message count per run
   */
  readonly measuredCount: number
}

/**
 * Throughput numbers from a single run
 */
type RunMeasurement = {
  /**
   * Messages delivered per second
   */
  readonly messagesPerSecond: number

  /**
   * Megabytes delivered per second
   */
  readonly megabytesPerSecond: number

  /**
   * Elapsed duration in milliseconds
   */
  readonly milliseconds: number
}

/**
 * Paired median results for one payload size
 */
type PairedSummary = {
  /**
   * Size of each payload in bytes
   */
  readonly payloadBytes: number

  /**
   * Median SharedRingBuffer measurement
   */
  readonly ring: RunMeasurement

  /**
   * Median postMessage measurement
   */
  readonly post: RunMeasurement

  /**
   * Ratio of ring throughput to postMessage throughput
   */
  readonly speedup: number
}

/**
 * Runs paired SharedRingBuffer and postMessage benchmarks across a worker thread
 * @class
 */
class RingBenchmark {
  /**
   * Shared ring data capacity in bytes
   */
  private static readonly ringCapacity: number = 1024 * 1024

  /**
   * Number of measured runs per scenario
   */
  private static readonly measuredRuns: number = 3

  /**
   * Payload scenarios evaluated in order
   */
  private static readonly scenarios: readonly RingScenario[] = [
    {
      payloadBytes: 64,
      warmupCount: 20_000,
      measuredCount: 400_000,
    },
    {
      payloadBytes: 1024,
      warmupCount: 10_000,
      measuredCount: 150_000,
    },
  ]

  /**
   * Background worker thread under test
   */
  private readonly worker: Worker

  /**
   * Pending resolver for the next worker reply, or null
   */
  private waiting: ((reply: WorkerReply) => void) | null

  /**
   * Buffered worker replies not yet consumed
   */
  private readonly queued: WorkerReply[]

  /**
   * Spawns the worker thread and wires reply handling
   */
  public constructor() {
    this.worker = new Worker(new URL('./worker.ts', import.meta.url).href)
    this.waiting = null
    this.queued = []

    this.worker.addEventListener(
      'message',
      (event: MessageEvent<WorkerReply>): void => {
        const resolver = this.waiting
        if (resolver !== null) {
          this.waiting = null
          resolver(event.data)
          return
        }

        this.queued.push(event.data)
      },
    )
  }

  /**
   * Executes all scenarios and prints a summary table
   */
  public async run(): Promise<void> {
    const summaries: PairedSummary[] = []

    try {
      for (const scenario of RingBenchmark.scenarios) {
        const summary = await this.measureScenario(scenario)
        summaries.push(summary)
      }
    } finally {
      this.worker.terminate()
    }

    RingBenchmark.print(summaries)
  }

  /**
   * Warms up and collects paired median results for one payload size
   * @param scenario payload size and counts
   */
  private async measureScenario(
    scenario: RingScenario,
  ): Promise<PairedSummary> {
    const payload = RingBenchmark.buildPayload(scenario.payloadBytes)

    await this.measureRing(payload, scenario.warmupCount)
    await this.measurePost(payload, scenario.warmupCount)

    const ringRuns: RunMeasurement[] = []
    const postRuns: RunMeasurement[] = []

    for (let run = 0; run < RingBenchmark.measuredRuns; run += 1) {
      ringRuns.push(await this.measureRing(payload, scenario.measuredCount))
      postRuns.push(await this.measurePost(payload, scenario.measuredCount))
    }

    const ring = RingBenchmark.median(ringRuns)
    const post = RingBenchmark.median(postRuns)

    return {
      payloadBytes: scenario.payloadBytes,
      ring,
      post,
      speedup: ring.messagesPerSecond / post.messagesPerSecond,
    }
  }

  /**
   * Measures one SharedRingBuffer streaming transfer
   * @param payload frame bytes to send repeatedly
   * @param count number of frames to transfer
   */
  private async measureRing(
    payload: Uint8Array,
    count: number,
  ): Promise<RunMeasurement> {
    const ring = SharedRingBuffer.create({
      /**
       * Ring data size in bytes
       */
      capacity: RingBenchmark.ringCapacity,
    })
    const command: StartRingCommand = {
      kind: 'start-ring',
      buffer: ring.buffer,
      payloadBytes: payload.byteLength,
      count,
    }

    this.worker.postMessage(command)
    await this.expectReady()

    const started = Bun.nanoseconds()

    for (let index = 0; index < count; index += 1) {
      let written = ring.write(payload)
      if (!written) {
        ring.notify(1)
        while (!written) {
          written = ring.write(payload)
        }
      }

      if (index === 0 || (index & 4095) === 4095) ring.notify(1)
    }

    ring.notify(1)

    const done = await this.expectDone()
    const elapsedNanoseconds = Bun.nanoseconds() - started

    RingBenchmark.verify(done, payload, count)
    return RingBenchmark.measurement(
      count,
      payload.byteLength,
      elapsedNanoseconds,
    )
  }

  /**
   * Measures one postMessage structured-clone transfer
   * @param payload frame bytes to post repeatedly
   * @param count number of frames to transfer
   */
  private async measurePost(
    payload: Uint8Array,
    count: number,
  ): Promise<RunMeasurement> {
    const command: StartPostCommand = {
      kind: 'start-post',
      payloadBytes: payload.byteLength,
      count,
    }

    this.worker.postMessage(command)
    await this.expectReady()

    const started = Bun.nanoseconds()

    for (let index = 0; index < count; index += 1) {
      this.worker.postMessage(payload)
    }

    const done = await this.expectDone()
    const elapsedNanoseconds = Bun.nanoseconds() - started

    RingBenchmark.verify(done, payload, count)
    return RingBenchmark.measurement(
      count,
      payload.byteLength,
      elapsedNanoseconds,
    )
  }

  /**
   * Waits for the next reply from the worker
   */
  private nextReply(): Promise<WorkerReply> {
    const queued = this.queued.shift()
    if (queued !== undefined) return Promise.resolve<WorkerReply>(queued)

    return new Promise<WorkerReply>((resolve: (reply: WorkerReply) => void): void => {
      this.waiting = resolve
    })
  }

  /**
   * Waits for a ready confirmation from the worker
   */
  private async expectReady(): Promise<void> {
    const reply = await this.nextReply()
    if (reply.kind !== 'ready') throw new Error('Expected ready reply')
  }

  /**
   * Waits for a completion report from the worker
   */
  private async expectDone(): Promise<DoneReply> {
    const reply = await this.nextReply()
    if (reply.kind !== 'done') throw new Error('Expected done reply')

    return reply
  }

  /**
   * Builds a deterministic payload buffer of the requested size
   * @param size payload length in bytes
   */
  private static buildPayload(size: number): Uint8Array {
    const payload = new Uint8Array(size)

    for (let index = 0; index < size; index += 1) {
      payload[index] = (index * 31 + 7) & 0xff
    }

    return payload
  }

  /**
   * Checks that every frame and byte reached the worker intact
   * @param done worker completion report
   * @param payload expected frame bytes
   * @param count expected frame count
   */
  private static verify(
    done: DoneReply,
    payload: Uint8Array,
    count: number,
  ): void {
    const expectedBytes = count * payload.byteLength
    const expectedChecksum = ((payload[0] ?? 0) * count) | 0

    if (done.received !== count || done.totalBytes !== expectedBytes) {
      throw new Error('Transferred byte count does not match')
    }

    if (done.checksum !== expectedChecksum) {
      throw new Error('Transferred payload checksum does not match')
    }
  }

  /**
   * Converts raw timing into throughput metrics
   * @param count frames transferred
   * @param payloadBytes size of each frame
   * @param elapsedNanoseconds duration in nanoseconds
   */
  private static measurement(
    count: number,
    payloadBytes: number,
    elapsedNanoseconds: number,
  ): RunMeasurement {
    const seconds = elapsedNanoseconds / 1e9
    const totalBytes = count * payloadBytes

    return {
      messagesPerSecond: count / seconds,
      megabytesPerSecond: totalBytes / 1e6 / seconds,
      milliseconds: elapsedNanoseconds / 1e6,
    }
  }

  /**
   * Picks the median run by message throughput
   * @param runs measurements from one series
   */
  private static median(runs: readonly RunMeasurement[]): RunMeasurement {
    const sorted = [...runs].sort(
      (left: RunMeasurement, right: RunMeasurement): number =>
        left.messagesPerSecond - right.messagesPerSecond,
    )
    const middle = sorted[Math.floor(sorted.length / 2)]
    if (middle === undefined) throw new Error('Run list is empty')

    return middle
  }

  /**
   * Prints the formatted paired benchmark results
   * @param summaries median results per payload size
   */
  private static print(summaries: readonly PairedSummary[]): void {
    console.log(
      `Cross-thread worker transport (Bun ${Bun.version}, median of ${String(RingBenchmark.measuredRuns)} paired runs)`,
    )
    console.log(
      `${'Payload'.padEnd(10)}  ${'Transport'.padEnd(20)}  ${'msg/s'.padStart(14)}  ${'MB/s'.padStart(10)}  ${'Speedup'.padStart(8)}`,
    )

    for (const summary of summaries) {
      const payloadLabel = `${String(summary.payloadBytes)} B`
      const ringRate = Math.round(summary.ring.messagesPerSecond).toLocaleString(
        'en-GB',
      )
      const postRate = Math.round(summary.post.messagesPerSecond).toLocaleString(
        'en-GB',
      )
      const ringBandwidth = summary.ring.megabytesPerSecond.toFixed(1)
      const postBandwidth = summary.post.megabytesPerSecond.toFixed(1)
      const speedup = `${summary.speedup.toFixed(2)}x`

      console.log(
        `${payloadLabel.padEnd(10)}  ${'SharedRingBuffer'.padEnd(20)}  ${ringRate.padStart(14)}  ${ringBandwidth.padStart(10)}  ${speedup.padStart(8)}`,
      )
      console.log(
        `${payloadLabel.padEnd(10)}  ${'postMessage'.padEnd(20)}  ${postRate.padStart(14)}  ${postBandwidth.padStart(10)}  ${'1.00x'.padStart(8)}`,
      )
    }
  }
}

await new RingBenchmark().run()
