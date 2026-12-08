import { Cluster, ServerBootstrap, type Channel } from '@netifyjs/netify'

import type {
  BinaryCodec,
  PacketDispatcher as Dispatcher,
  PacketGroup,
  Session,
} from '../../../../protocol/src/index.ts'
import type { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'
import { BareOperation } from '../bare/index.ts'

const { BinaryProtocol, Field, Packet, PacketDispatcher, on } =
  await Source.packets()

/**
 * A member asking to sit in a room
 * @class
 */
class Join extends Packet.of({ room: Field.uint16() }) {}

/**
 * The seat number a join got
 * @class
 */
class Seated extends Packet.of({ id: Field.uint32() }) {}

/**
 * A line the member wants back
 * @class
 */
class Echo extends Packet.of({
  room: Field.uint16(),
  bytes: Field.bytes({ prefix: 0 }),
}) {}

/**
 * A line the whole room hears
 * @class
 */
class Say extends Packet.of({
  room: Field.uint16(),
  bytes: Field.bytes({ prefix: 0 }),
}) {}

/**
 * The bare benchmark's wire as a binary protocol
 */
const protocol = BinaryProtocol.of({ length: 4, opcode: 1 })
  .add<Join>(BareOperation.JOIN, Join, 'client')
  .add<Seated>(BareOperation.JOIN, Seated, 'server')
  .add<Echo>(BareOperation.ECHO, Echo)
  .add<Say>(BareOperation.SAY, Say)

/**
 * Seats members and answers their lines
 * @class
 */
class Rooms {
  /**
   * Members of each room
   */
  private readonly crowds: PacketGroup<number>[]

  /**
   * Last seat number given out
   */
  private last: number

  /**
   * @param scenario sizes of the run
   */
  public constructor(scenario: Scenario) {
    this.crowds = Array.from(
      { length: scenario.zones * scenario.rooms },
      (): PacketGroup<number> => protocol.group<number>(),
    )
    this.last = (Cluster.workerId ?? 0) * 1_000_000
  }

  /**
   * Seats a member
   * @param session the connection
   * @param packet which room
   */
  @on<Join>(Join)
  public join(session: Session<number>, packet: Join): void {
    this.last += 1
    session.user = packet.room
    this.crowds[packet.room]?.add(session)
    session.send(Seated.of({ id: this.last }))
  }

  /**
   * Sends a line straight back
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
 * The bare benchmark's rooms on the built-in binary protocol
 * @class
 */
export class BinaryServer {
  /**
   * Starts listening
   * @param port where to listen
   * @param scenario sizes of the run
   */
  public static async listen(port: number, scenario: Scenario): Promise<void> {
    const dispatcher = PacketDispatcher.of<number>().add<Rooms>(
      new Rooms(scenario),
    )

    await new ServerBootstrap()
      .options({
        /**
         * Shares the port across workers
         */
        reusePort: Cluster.workerId !== null,
      })
      .childOptions({
        /**
         * Keeps logs out of the results
         */
        logger: new SilentLogger(),
      })
      .childHandler((channel: Channel): void => {
        channel.pipeline
          .addLast<BinaryCodec>('binary', protocol.codec())
          .addLast<Dispatcher<number>>('rooms', dispatcher)
      })
      .bind({
        /**
         * Loopback only
         */
        hostname: '127.0.0.1',
        /**
         * The port the load connects to
         */
        port: scenario.listenPort(port, Cluster.workerId),
      })
  }
}
