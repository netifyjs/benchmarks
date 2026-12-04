import {
  DatagramBootstrap,
  type DatagramChannel,
  DatagramPacket,
  type HandlerContext,
  InboundHandlerAdapter,
  type PacketAddress,
} from '@netifyjs/netify'

import type { Scenario } from '../../scenario/index.ts'

/**
 * Rooms on plain datagrams, with no acks, order or resends
 * @class
 */
export class BareDatagrams extends InboundHandlerAdapter<DatagramPacket> {
  /**
   * Who's in each room
   */
  private readonly crowds: PacketAddress[][]

  /**
   * @param scenario how many rooms there are
   */
  private constructor(scenario: Scenario) {
    super()

    this.crowds = Array.from(
      { length: scenario.zones * scenario.rooms },
      (): PacketAddress[] => [],
    )
  }

  /**
   * Binds the UDP port
   * @param port where to listen
   * @param scenario how many rooms there are
   */
  public static async listen(port: number, scenario: Scenario): Promise<void> {
    const rooms = new BareDatagrams(scenario)

    await new DatagramBootstrap()
      .handler((channel: DatagramChannel): void => {
        channel.pipeline.addLast<BareDatagrams>('rooms', rooms)
      })
      .bind({
        /**
         * Loopback only
         */
        hostname: '127.0.0.1',
        /**
         * The same number as the stream port
         */
        port,
      })
  }

  /**
   * Joins a room, echoes, or passes a datagram to the rest of the room
   * @param context the socket
   * @param packet one datagram and who sent it
   */
  public override channelRead(
    context: HandlerContext,
    packet: DatagramPacket,
  ): void {
    const sender = packet.sender
    const content = packet.content
    if (sender === null || content.readableBytes < 3) return

    const bytes = content.toUint8Array().slice()
    const operation = bytes[0]
    const crowd = this.crowds[((bytes[1] ?? 0) << 8) | (bytes[2] ?? 0)]
    if (crowd === undefined) return

    if (operation === 1) crowd.push(sender)
    if (operation !== 4) {
      context.channel.writeAndFlushSync(new DatagramPacket(bytes, sender))
      return
    }

    for (const member of crowd) {
      if (member.port === sender.port) continue
      context.channel.writeAndFlushSync(new DatagramPacket(bytes, member))
    }
  }
}
