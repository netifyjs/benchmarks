import {
  ByteBuf,
  InboundHandlerAdapter,
  type Channel,
  type HandlerContext,
} from '@netifyjs/netify'

/**
 * Deliveries a load process has counted
 * @class
 */
export class Tally {
  /**
   * Messages received so far
   */
  public frames: number

  /**
   * Starts at zero
   */
  public constructor() {
    this.frames = 0
  }
}

/**
 * What a load process needs from each member
 */
export type Gauge = {
  /**
   * Bytes or messages received before counting started
   */
  readonly seen: number

  /**
   * Starts counting
   * @param frame bytes in one delivery, 1 if messages are counted
   */
  measure(frame: number): void

  /**
   * Sends requests
   * @param count how many requests
   */
  send(count: number): void
}

/**
 * A member that builds its own gauge
 */
export type Armed = {
  /**
   * Starts counting deliveries
   * @param tally where deliveries are counted
   * @param fan deliveries each request causes
   */
  arm(tally: Tally, fan: number): Gauge
}

/**
 * Counts what one connection receives and keeps its requests in flight
 * @class
 */
export class Meter extends InboundHandlerAdapter implements Gauge {
  /**
   * Bytes received before the delivery size was known
   */
  public seen: number

  /**
   * Shared count of deliveries
   */
  private readonly tally: Tally

  /**
   * The connection requests go out on
   */
  private readonly channel: Channel

  /**
   * One request repeated, ready to send in any number
   */
  private readonly requests: Uint8Array

  /**
   * Bytes in one request
   */
  private readonly size: number

  /**
   * Requests the repeated buffer holds
   */
  private readonly copies: number

  /**
   * Deliveries that pay for one more request
   */
  private readonly fan: number

  /**
   * Bytes in one delivery, or 0 before it's known
   */
  private frame: number

  /**
   * Bytes of a delivery that's only half arrived
   */
  private partial: number

  /**
   * Deliveries not yet paid back with a request
   */
  private credit: number

  /**
   * @param tally shared count of deliveries
   * @param channel the connection requests go out on
   * @param request one request as it goes on the wire
   * @param depth requests kept in flight
   * @param fan deliveries that pay for one more request
   */
  public constructor(
    tally: Tally,
    channel: Channel,
    request: Uint8Array,
    depth: number,
    fan: number,
  ) {
    super()

    this.seen = 0
    this.tally = tally
    this.channel = channel
    this.size = request.length
    this.copies = Math.max(depth, 16)
    this.requests = new Uint8Array(this.size * this.copies)
    this.fan = fan
    this.frame = 0
    this.partial = 0
    this.credit = 0

    for (let copy = 0; copy < this.copies; copy++) {
      this.requests.set(request, copy * this.size)
    }
  }

  /**
   * Counts the deliveries in a chunk and sends the requests they pay for
   * @param _context the connection
   * @param message bytes off the socket
   */
  public override channelRead(_context: HandlerContext, message: unknown): void {
    if (!(message instanceof ByteBuf)) return

    if (this.frame === 0) {
      this.seen += message.readableBytes
      return
    }

    const frames = this.whole(message.readableBytes)
    this.tally.frames += frames
    this.credit += frames
    if (this.credit < this.fan) return

    const owed = Math.floor(this.credit / this.fan)
    this.credit -= owed * this.fan
    this.send(owed)
  }

  /**
   * Fixes the delivery size and starts counting
   * @param frame bytes in one delivery
   */
  public measure(frame: number): void {
    this.frame = frame
  }

  /**
   * Sends requests in as few writes as possible
   * @param count how many requests
   */
  public send(count: number): void {
    for (let left = count; left > 0; left -= this.copies) {
      this.channel.send(
        this.requests.subarray(0, Math.min(left, this.copies) * this.size),
      )
    }
  }

  /**
   * Whole deliveries a number of bytes completes
   * @param size bytes that just arrived
   */
  private whole(size: number): number {
    const total = this.partial + size
    const frames = Math.floor(total / this.frame)

    this.partial = total - frames * this.frame
    return frames
  }
}
