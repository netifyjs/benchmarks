import {
  ByteBuf,
  OutboundHandlerAdapter,
  type Channel,
  type HandlerContext,
} from '@netifyjs/netify'

/**
 * Catches what a pipeline would have written to the socket
 * @class
 */
export class Tap extends OutboundHandlerAdapter {
  /**
   * Bytes caught so far
   */
  private readonly caught: Uint8Array[]

  /**
   * Starts empty
   */
  private constructor() {
    super()

    this.caught = []
  }

  /**
   * The bytes a packet takes once a connection's handlers have encoded it
   * @param channel the connection whose handlers encode
   * @param packet what to encode
   */
  public static encode(channel: Channel, packet: unknown): Uint8Array {
    const tap = new Tap()

    channel.pipeline.addFirst<Tap>('tap', tap)
    channel.writeAndFlushSync(packet)
    channel.pipeline.remove<Tap>('tap')

    const size = tap.caught.reduce(
      (sum: number, bytes: Uint8Array): number => sum + bytes.length,
      0,
    )
    const joined = new Uint8Array(size)
    let at = 0
    for (const bytes of tap.caught) {
      joined.set(bytes, at)
      at += bytes.length
    }

    if (size === 0) throw new Error('Nothing was encoded')

    return joined
  }

  /**
   * Keeps the bytes and writes nothing
   * @param _context the connection
   * @param message what was heading for the socket
   */
  public override write(_context: HandlerContext, message: unknown): Promise<void> {
    if (message instanceof ByteBuf) {
      this.caught.push(message.toUint8Array().slice())
    } else if (message instanceof Uint8Array) {
      this.caught.push(message.slice())
    }

    return Promise.resolve()
  }
}
