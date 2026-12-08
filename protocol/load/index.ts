import type { ChannelHandler } from '@netifyjs/netify'

import { Scenario, type Workload } from '../scenario/index.ts'
import { type Armed, type Gauge, Meter, Tally } from './meter/index.ts'
import { Place, Seat } from './seat/index.ts'

/**
 * Holds the members of some rooms, keeps their requests in flight and counts deliveries
 * @class
 */
class Load {
  /**
   * Which server the members talk to
   */
  private readonly variant: string

  /**
   * What the members send
   */
  private readonly workload: Workload

  /**
   * Where the server listens
   */
  private readonly port: number

  /**
   * Sizes of the run
   */
  private readonly scenario: Scenario

  /**
   * Shared count of deliveries
   */
  private readonly tally: Tally

  /**
   * One per member
   */
  private readonly meters: Gauge[]

  /**
   * @param variant which server the members talk to
   * @param workload what the members send
   * @param port where the server listens
   */
  public constructor(variant: string, workload: Workload, port: number) {
    this.variant = variant
    this.workload = workload
    this.port = port
    this.scenario = Scenario.inherited()
    this.tally = new Tally()
    this.meters = []
  }

  /**
   * Deliveries that pay for one more request
   */
  private get fan(): number {
    if (this.workload === 'echo') return 1

    return this.variant === 'bare-others' || this.variant === 'bare-udp'
      ? this.scenario.members - 1
      : this.scenario.members
  }

  /**
   * Seats the members of every room this process was given
   * @param share which of the load processes this is
   * @param shares how many load processes there are
   */
  public async fill(share: number, shares: number): Promise<void> {
    const { zones, rooms, members, depth } = this.scenario
    const seats: (Seat | Armed)[] = []

    for (let zone = 0; zone < zones; zone++) {
      for (let room = 0; room < rooms; room++) {
        if ((zone * rooms + room) % shares !== share) continue

        seats.push(await this.sit(Place.of(zone, room, 0, rooms)))
        seats.push(
          ...(await Promise.all(
            Array.from(
              { length: members - 1 },
              (_: unknown, member: number): Promise<Seat | Armed> =>
                this.sit(Place.of(zone, room, member + 1, rooms)),
            ),
          )),
        )
      }
    }

    await Bun.sleep(1500)
    let counted = false
    for (const seat of seats) {
      if (seat instanceof Seat) {
        this.meters.push(this.meter(seat, depth))
      } else {
        counted = true
        this.meters.push(seat.arm(this.tally, this.fan))
      }
    }

    await this.size(counted)
  }

  /**
   * Swaps a member's handlers for one that counts bytes
   * @param seat the member
   * @param depth requests kept in flight
   */
  private meter(seat: Seat, depth: number): Meter {
    const meter = new Meter(
      this.tally,
      seat.channel,
      seat.request,
      depth,
      this.fan,
    )
    for (const name of seat.channel.pipeline.names()) {
      seat.channel.pipeline.remove(name)
    }

    seat.channel.pipeline.addLast<Meter>('meter', meter)
    return meter
  }

  /**
   * Sends one request each and works out how big a delivery is
   * @param counted whether members count messages
   */
  private async size(counted: boolean): Promise<void> {
    if (this.meters.length === 0) return

    for (const meter of this.meters) meter.send(1)

    let total = -1
    for (let quiet = 0; quiet < 6; quiet++) {
      await Bun.sleep(100)
      const seen = this.meters.reduce(
        (sum: number, meter: Gauge): number => sum + meter.seen,
        0,
      )
      if (seen !== total) quiet = 0
      total = seen
    }

    const frame = (this.meters[0]?.seen ?? 0) / this.fan
    const even = this.meters.every(
      (meter: Gauge): boolean => meter.seen === frame * this.fan,
    )
    if (!even || !Number.isInteger(frame) || frame === 0) {
      throw new Error('Deliveries are uneven')
    }

    if (counted && frame !== 1) throw new Error('Deliveries are uneven')
    for (const meter of this.meters) meter.measure(frame)
  }

  /**
   * Fills every member's window
   */
  public start(): void {
    for (const meter of this.meters) meter.send(this.scenario.depth)
  }

  /**
   * Deliveries so far, the clock and the processor time used
   */
  public report(): string {
    const usage = process.cpuUsage()

    return [
      this.tally.frames,
      performance.now(),
      (usage.user + usage.system) / 1000,
    ].join(' ')
  }

  /**
   * Seats one member on the server under test
   * @param place where the member sits
   */
  private async sit(place: Place): Promise<Seat | Armed> {
    switch (this.variant) {
      case 'bare-udp': {
        const { UdpLoad } = await import('./udp/index.ts')
        return UdpLoad.sit(this.port, place, this.workload)
      }

      case 'json':
      case 'xml':
      case 'msgpack': {
        const { FormatLoad } = await import('./format/index.ts')
        return FormatLoad.sit(
          this.scenario.portOf(this.port, place.zone),
          place,
          this.workload,
          this.variant,
        )
      }

      case 'rawjson':
      case 'rawxml':
      case 'rawmsgpack': {
        const { FormatLoad } = await import('./format/index.ts')
        const name = this.variant.slice(3)
        if (name !== 'json' && name !== 'xml' && name !== 'msgpack') {
          throw new Error('Format is unknown')
        }

        return FormatLoad.sit(
          this.scenario.portOf(this.port, place.zone),
          place,
          this.workload,
          name,
        )
      }

      case 'binary':
      case 'kit':
      case 'kitplain': {
        const { BareLoad } = await import('./bare/index.ts')
        return BareLoad.sit(
          this.scenario.portOf(this.port, place.zone),
          place,
          this.workload,
          false,
        )
      }

      default: {
        const { BareLoad } = await import('./bare/index.ts')
        return BareLoad.sit(
          this.port,
          place,
          this.workload,
          this.variant === 'bare-others',
        )
      }
    }
  }
}

const load = new Load(
  Bun.argv[2] ?? 'bare',
  Bun.argv[3] === 'echo' ? 'echo' : 'chat',
  Number(Bun.argv[4]),
)

await load.fill(Number(Bun.argv[5] ?? 0), Number(Bun.argv[6] ?? 1))
console.log('connected')

for await (const line of console) {
  if (line.trim() === 'go') load.start()
  if (line.trim() === 'report') console.log(load.report())
}
