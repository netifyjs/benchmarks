import { ServerBootstrap, type Channel, type ChannelHandler } from '@netifyjs/netify'

import type {
  PacketDispatcher as Dispatcher,
  PacketGroup,
  Session,
} from '../../../../protocol/src/index.ts'
import {
  Echo,
  Formats,
  Join,
  Say,
  Seated,
  type FormatName,
  type FormatProtocol,
} from '../../formats/index.ts'
import type { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'

const { PacketDispatcher, on } = await Source.packets()

/**
 * Seats members and answers their lines
 * @class
 */
class Rooms {
  /**
   * Each room's members
   */
  private readonly crowds: PacketGroup<number>[]

  /**
   * Id handed to the newest member
   */
  private last: number

  /**
   * @param protocol encodes each broadcast once
   * @param scenario sizes of the run
   */
  public constructor(protocol: FormatProtocol, scenario: Scenario) {
    this.crowds = Array.from(
      { length: scenario.zones * scenario.rooms },
      (): PacketGroup<number> => protocol.group<number>(),
    )
    this.last = 0
  }

  /**
   * Seats a member in their room
   * @param session the connection
   * @param packet the join
   */
  @on<Join>(Join)
  public join(session: Session<number>, packet: Join): void {
    this.last += 1
    session.user = packet.room
    this.crowds[packet.room]?.add(session)
    session.send(Seated.of({ id: this.last }))
  }

  /**
   * Sends a line back
   * @param session the connection
   * @param packet the line
   */
  @on<Echo>(Echo)
  public echo(session: Session<number>, packet: Echo): void {
    session.send(packet)
  }

  /**
   * Passes a line round the room
   * @param session the connection
   * @param packet the line
   */
  @on<Say>(Say)
  public say(session: Session<number>, packet: Say): void {
    if (session.user !== packet.room) return

    this.crowds[packet.room]?.send(packet)
  }
}

/**
 * The bare benchmark's rooms on a schema format
 * @class
 */
export class FormatServer {
  /**
   * Starts listening
   * @param port where to listen
   * @param scenario sizes of the run
   * @param name the format
   */
  public static async listen(
    port: number,
    scenario: Scenario,
    name: FormatName,
  ): Promise<void> {
    const protocol = Formats.protocol(name, 'server')
    const dispatcher = PacketDispatcher.of<number>().add<Rooms>(
      new Rooms(protocol, scenario),
    )

    await new ServerBootstrap()
      .childOptions({
        logger: new SilentLogger(),
      })
      .childHandler((channel: Channel): void => {
        channel.pipeline
          .addLast<ChannelHandler>('format', protocol.codec())
          .addLast<Dispatcher<number>>('rooms', dispatcher)
      })
      .bind({
        hostname: '127.0.0.1',
        port: scenario.listenPort(port, null),
      })
  }
}
