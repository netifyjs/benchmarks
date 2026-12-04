import { Scenario, type Workload } from '../../scenario/index.ts'
import type { Armed, Gauge, Tally } from '../meter/index.ts'
import type { Place } from '../seat/index.ts'

/**
 * A member of a room on the plain UDP server, on a socket of its own
 * @class
 */
export class UdpLoad implements Gauge, Armed {
  /**
   * Milliseconds of silence before the requests in flight go again
   */
  private static readonly PATIENCE: number = 250

  /**
   * Every member, for the sweep that makes up for lost datagrams
   */
  private static readonly members: UdpLoad[] = []

  /**
   * Deliveries seen while sizing
   */
  public seen: number

  /**
   * The socket, or null
   */
  private socket: Bun.udp.ConnectedSocket<'buffer'> | null

  /**
   * The request sent over and over
   */
  private readonly request: Uint8Array

  /**
   * Called with the answer to the join
   */
  private joined: (() => void) | null

  /**
   * Where deliveries are counted, or null
   */
  private tally: Tally | null

  /**
   * Deliveries each request causes
   */
  private fan: number

  /**
   * Deliveries not yet answered with a request
   */
  private credit: number

  /**
   * Set once deliveries count
   */
  private measuring: boolean

  /**
   * Requests kept in flight
   */
  private depth: number

  /**
   * Datagrams since the last sweep
   */
  private heard: number

  /**
   * @param request the request sent over and over
   */
  private constructor(request: Uint8Array) {
    this.seen = 0
    this.socket = null
    this.request = request
    this.joined = null
    this.tally = null
    this.fan = 1
    this.credit = 0
    this.measuring = false
    this.depth = 0
    this.heard = 0
  }

  /**
   * Opens a socket and joins a room
   * @param port where the server listens
   * @param place where the member sits
   * @param workload what the member will send
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
  ): Promise<UdpLoad> {
    const member = new UdpLoad(
      UdpLoad.datagram(workload === 'echo' ? 3 : 4, place.index, Scenario.line()),
    )
    const joined = new Promise<void>((resolve: () => void): void => {
      member.joined = resolve
    })

    member.socket = await Bun.udpSocket<'buffer'>({
      /**
       * Loopback only
       */
      connect: { hostname: '127.0.0.1', port },
      /**
       * Hands every datagram to the member
       */
      socket: {
        /**
         * Counts one datagram
         */
        data: (): void => {
          member.receive()
        },
      },
    })

    if (UdpLoad.members.length === 0) {
      setInterval(UdpLoad.sweep, UdpLoad.PATIENCE).unref()
    }

    UdpLoad.members.push(member)
    member.socket.send(UdpLoad.datagram(1, place.index, ''))
    await joined

    return member
  }

  /**
   * Sends again for every member that's heard nothing
   */
  private static sweep(this: void): void {
    for (const member of UdpLoad.members) member.retry()
  }

  /**
   * One request as a datagram
   * @param operation what it asks for
   * @param room which room it's for
   * @param text what it carries
   */
  private static datagram(
    operation: number,
    room: number,
    text: string,
  ): Uint8Array {
    const body = new TextEncoder().encode(text)
    const datagram = new Uint8Array(3 + body.length)

    datagram[0] = operation
    datagram[1] = room >>> 8
    datagram[2] = room
    datagram.set(body, 3)
    return datagram
  }

  /**
   * Starts counting deliveries
   * @param tally where deliveries are counted
   * @param fan deliveries each request causes
   */
  public arm(tally: Tally, fan: number): Gauge {
    this.tally = tally
    this.fan = fan

    return this
  }

  /**
   * Switches from sizing to measuring
   */
  public measure(): void {
    this.measuring = true
  }

  /**
   * Sends the request a number of times
   * @param count how many
   */
  public send(count: number): void {
    if (this.measuring && count > this.depth) this.depth = count

    for (let sent = 0; sent < count; sent++) {
      this.socket?.send(this.request)
    }
  }

  /**
   * Puts the requests back in flight after a silence
   */
  private retry(): void {
    const quiet = this.heard === 0
    this.heard = 0
    if (!quiet || this.depth === 0) return

    this.credit = 0
    this.send(this.depth)
  }

  /**
   * Counts a datagram and sends the next request once enough came
   */
  private receive(): void {
    this.heard += 1

    const tally = this.tally
    if (tally === null) {
      this.joined?.()
      this.joined = null
      return
    }

    if (!this.measuring) {
      this.seen += 1
      return
    }

    tally.frames += 1
    this.credit += 1
    if (this.credit < this.fan) return

    this.credit -= this.fan
    this.send(1)
  }
}
