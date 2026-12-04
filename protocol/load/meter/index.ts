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
 * Counts decoded messages on a connection that keeps its own handlers
 * @class
 */
export class Counter extends InboundHandlerAdapter implements Gauge {
  /**
   * Messages received before counting started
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
   * The request every send repeats
   */
  private readonly packet: object

  /**
   * Deliveries that pay for one more request
   */
  private readonly fan: number

  /**
   * Whether counting has started
   */
  private measuring: boolean

  /**
   * Deliveries not yet paid back with a request
   */
  private credit: number

  /**
   * @param tally shared count of deliveries
   * @param channel the connection requests go out on
   * @param packet the request every send repeats
   * @param fan deliveries that pay for one more request
   */
  public constructor(
    tally: Tally,
    channel: Channel,
    packet: object,
    fan: number,
  ) {
    super()

    this.seen = 0
    this.tally = tally
    this.channel = channel
    this.packet = packet
    this.fan = fan
    this.measuring = false
    this.credit = 0
  }

  /**
   * Counts one delivery and sends the requests it pays for
   * @param _context the connection
   * @param message a decoded packet
   */
  public override channelRead(_context: HandlerContext, message: unknown): void {
    if (typeof message !== 'object' || message === null) return

    if (!this.measuring) {
      this.seen += 1
      return
    }

    this.tally.frames += 1
    this.credit += 1
    if (this.credit < this.fan) return

    this.credit -= this.fan
    this.send(1)
  }

  /**
   * Starts counting
   */
  public measure(): void {
    this.measuring = true
  }

  /**
   * Sends requests through the connection's handlers
   * @param count how many requests
   */
  public send(count: number): void {
    for (let sent = 0; sent < count; sent++) {
      this.channel.writeAndFlushSync(this.packet)
    }
  }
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
   * Whether deliveries end in a zero byte
   */
  private readonly delimited: boolean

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
   * @param delimited whether deliveries end in a zero byte
   */
  public constructor(
    tally: Tally,
    channel: Channel,
    request: Uint8Array,
    depth: number,
    fan: number,
    delimited: boolean,
  ) {
    super()

    this.seen = 0
    this.tally = tally
    this.channel = channel
    this.size = request.length
    this.copies = Math.max(depth, 16)
    this.requests = new Uint8Array(this.size * this.copies)
    this.fan = fan
    this.delimited = delimited
    this.frame = 0
    this.partial = 0
    this.credit = 0

    for (let copy = 0; copy < this.copies; copy++) {
      this.requests.set(request, copy * this.size)
    }
  }

  /**
   * Zero bytes in a chunk
   * @param chunk what arrived
   */
  private static zeros(chunk: ByteBuf): number {
    const bytes = chunk.array.subarray(
      chunk.arrayOffset + chunk.readerIndex,
      chunk.arrayOffset + chunk.writerIndex,
    )
    let count = 0
    for (let at = bytes.indexOf(0); at !== -1; at = bytes.indexOf(0, at + 1)) {
      count += 1
    }

    return count
  }

  /**
   * Counts the deliveries in a chunk and sends the requests they pay for
   * @param _context the connection
   * @param message bytes off the socket
   */
  public override channelRead(_context: HandlerContext, message: unknown): void {
    if (!(message instanceof ByteBuf)) return

    if (this.frame === 0) {
      this.seen += this.delimited ? Meter.zeros(message) : message.readableBytes
      return
    }

    const frames = this.delimited
      ? Meter.zeros(message)
      : this.whole(message.readableBytes)
    this.tally.frames += frames
    this.credit += frames
    if (this.credit < this.fan) return

    const owed = Math.floor(this.credit / this.fan)
    this.credit -= owed * this.fan
    this.send(owed)
  }

  /**
   * Fixes the delivery size and starts counting
   * @param frame bytes in one delivery, 1 for delimited ones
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
      this.channel.writeAndFlushEncodedSync(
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
