import {
  Bootstrap,
  InboundHandlerAdapter,
  type Channel,
  type ChannelHandler,
  type HandlerContext,
} from '@netifyjs/netify'

import type { PacketType } from '../../../../protocol/src/index.ts'
import { SilentLogger } from '../../../support/index.ts'

/**
 * Keeps the packets a client receives while it logs in and joins
 * @class
 */
export class Inbox extends InboundHandlerAdapter {
  /**
   * What arrived and hasn't been asked for yet
   */
  private readonly packets: object[]

  /**
   * Wakes whoever is waiting for a packet
   */
  private wake: () => void

  /**
   * Starts empty
   */
  public constructor() {
    super()

    this.packets = []
    this.wake = (): void => undefined
  }

  /**
   * Connects to a local server with a codec and an inbox behind it
   * @param port where the server listens
   * @param codec turns bytes into packets
   * @param inbox where the packets are kept
   */
  public static connect(
    port: number,
    codec: ChannelHandler | null,
    inbox: Inbox,
  ): Promise<Channel> {
    return new Bootstrap()
      .options({
        /**
         * Keeps logging out of the numbers
         */
        logger: new SilentLogger(),
      })
      .handler((channel: Channel): void => {
        if (codec !== null) {
          channel.pipeline.addLast<ChannelHandler>('codec', codec)
        }

        channel.pipeline.addLast<Inbox>('inbox', inbox)
      })
      .connect({
        /**
         * Loopback only
         */
        hostname: '127.0.0.1',
        /**
         * Where the server listens
         */
        port,
      })
  }

  /**
   * Keeps one packet
   * @param _context the connection
   * @param message what arrived
   */
  public override channelRead(_context: HandlerContext, message: unknown): void {
    if (typeof message !== 'object' || message === null) return

    this.packets.push(message)
    this.wake()
  }

  /**
   * The oldest unread packet of a class, skipping the others
   * @param type packet class to wait for
   */
  public async next<P>(type: PacketType<P>): Promise<P> {
    for (;;) {
      const index = this.packets.findIndex(
        (packet: object): boolean => packet.constructor === type,
      )
      if (index !== -1) return this.packets.splice(index, 1)[0] as P

      const arrived = Promise.withResolvers<undefined>()
      this.wake = (): void => {
        arrived.resolve(undefined)
      }
      await arrived.promise
    }
  }
}
