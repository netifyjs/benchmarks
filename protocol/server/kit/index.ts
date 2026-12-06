import {
  ByteBuf,
  Cluster,
  ServerBootstrap,
  type Channel,
  type ChannelHandler,
  type Gateway,
  type HandlerContext,
  type ShardLink,
} from '@netifyjs/netify'

import type {
  Closed as ClosedEvent,
  DirectWriter,
  Session,
} from '../../../../protocol/src/index.ts'
import type {
  Mesh as MeshType,
  Portable,
  Reach,
} from '../../../../protocol/src/scale/index.ts'
import { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'
import { BareOperation } from '../bare/index.ts'

const { Closed, PacketCodec, PacketDispatcher, Protocol, on, when } =
  await Source.packets()
const { Mesh } = await Source.scale()

/**
 * A member asking to sit in a room
 * @class
 */
class Join {
  /**
   * Which room
   */
  public readonly room: number

  /**
   * @param room which room
   */
  private constructor(room: number) {
    this.room = room
  }

  /**
   * A join for one room
   * @param room which room
   */
  public static of(room: number): Join {
    return new Join(room)
  }
}

/**
 * Bytes a member wants back, or wants the room to hear
 * @class
 */
class Line {
  /**
   * What the member asked for
   */
  public readonly operation: number

  /**
   * Which room
   */
  public readonly room: number

  /**
   * What they sent
   */
  public readonly bytes: Uint8Array

  /**
   * @param operation what the member asked for
   * @param room which room
   * @param bytes what they sent
   */
  private constructor(operation: number, room: number, bytes: Uint8Array) {
    this.operation = operation
    this.room = room
    this.bytes = bytes
  }

  /**
   * A line of some kind
   * @param operation what the member asked for
   * @param room which room
   * @param bytes what they sent
   */
  public static of(operation: number, room: number, bytes: Uint8Array): Line {
    return new Line(operation, room, bytes)
  }
}

/**
 * The seat number a join got
 * @class
 */
class Seated {
  /**
   * The member's number
   */
  public readonly id: number

  /**
   * @param id the member's number
   */
  private constructor(id: number) {
    this.id = id
  }

  /**
   * A reply to a join
   * @param id the member's number
   */
  public static of(id: number): Seated {
    return new Seated(id)
  }
}

/**
 * The bare benchmark's wire format, built from the protocol kit
 * @class
 */
class KitProtocol extends Protocol implements DirectWriter {
  /**
   * Bytes before an echo's payload
   */
  private static readonly lead: number = 7

  /**
   * Whether echoes skip the encode step
   */
  private readonly direct: boolean

  /**
   * @param direct whether echoes skip the encode step
   */
  public constructor(direct: boolean) {
    super('server')

    this.direct = direct
  }

  /**
   * A codec for one connection
   */
  public codec(): ChannelHandler {
    return new KitCodec(this)
  }

  /**
   * Writes echoes straight into the socket, or null
   */
  public override straight(): DirectWriter | null {
    return this.direct ? this : null
  }

  /**
   * Room an echo takes, or -1 for anything else
   * @param packet what's going out
   */
  public measure(packet: unknown): number {
    return packet instanceof Line ? KitProtocol.lead + packet.bytes.length : -1
  }

  /**
   * Writes an echo into room made for it
   * @param packet what's going out
   * @param target where it goes
   * @param offset where it starts
   */
  public write(packet: unknown, target: Uint8Array, offset: number): number {
    if (!(packet instanceof Line)) return -1

    KitProtocol.header(target, offset, packet)
    target.set(packet.bytes, offset + KitProtocol.lead)

    return KitProtocol.lead + packet.bytes.length
  }

  /**
   * The bytes a packet takes, or null
   * @param packet what's going out
   */
  public encode(packet: unknown): Uint8Array | null {
    if (packet instanceof Join) {
      const bytes = new Uint8Array(7)
      const view = new DataView(bytes.buffer)

      view.setUint32(0, 3)
      view.setUint8(4, BareOperation.JOIN)
      view.setUint16(5, packet.room)

      return bytes
    }

    if (packet instanceof Seated) {
      const bytes = new Uint8Array(9)
      const view = new DataView(bytes.buffer)

      view.setUint32(0, 5)
      view.setUint8(4, BareOperation.JOIN)
      view.setUint32(5, packet.id)

      return bytes
    }

    if (!(packet instanceof Line)) return null

    const bytes = new Uint8Array(KitProtocol.lead + packet.bytes.length)
    KitProtocol.header(bytes, 0, packet)
    bytes.set(packet.bytes, KitProtocol.lead)

    return bytes
  }

  /**
   * Writes the length, operation and room of a line
   * @param target where it goes
   * @param at where it starts
   * @param packet the line
   */
  private static header(target: Uint8Array, at: number, packet: Line): void {
    const length = 3 + packet.bytes.length

    target[at] = length >>> 24
    target[at + 1] = length >>> 16
    target[at + 2] = length >>> 8
    target[at + 3] = length
    target[at + 4] = packet.operation
    target[at + 5] = packet.room >>> 8
    target[at + 6] = packet.room
  }
}

/**
 * Cuts length prefixed frames into packets
 * @class
 */
class KitCodec extends PacketCodec<object> {
  /**
   * @param protocol the wire format
   */
  public constructor(protocol: KitProtocol) {
    super(protocol)
  }

  /**
   * Every whole frame in the buffer
   * @param context the connection
   * @param input bytes so far
   * @param out where packets go
   */
  protected override decode(
    context: HandlerContext,
    input: ByteBuf,
    out: object[],
  ): void {
    for (;;) {
      if (input.readableBytes < 4) return

      const start = input.readerIndex
      const size = input.getUint32(start)
      if (input.readableBytes < 4 + size) return

      input.skipBytes(4)
      const operation = input.readUint8()
      const room = input.readUint16()
      const bytes = input.readBytes(size - 3)

      this.push(
        out,
        operation === BareOperation.JOIN
          ? Join.of(room)
          : Line.of(operation, room, bytes),
        start,
      )
    }
  }
}

/**
 * Lets kit sessions live on the worker that owns their zone
 * @class
 */
class KitPortable implements Portable<null> {
  /**
   * Writes lines as bytes for a broadcast
   */
  private readonly protocol: KitProtocol

  /**
   * @param protocol writes lines as bytes for a broadcast
   */
  public constructor(protocol: KitProtocol) {
    this.protocol = protocol
  }

  /**
   * Nothing is known before the join that moves it
   */
  public carry(): null {
    return null
  }

  /**
   * Nothing to give back
   */
  public adopt(): void {
    return undefined
  }

  /**
   * Whether a handler stops once the session moved
   * @param handler one of the connection's handlers
   */
  public retires(handler: ChannelHandler): boolean {
    return handler instanceof KitCodec || handler instanceof PacketDispatcher
  }

  /**
   * Frames are the same for everyone
   */
  public reach(): Reach {
    return 'socket'
  }

  /**
   * A packet as one frame, or null
   * @param packet what's being broadcast
   */
  public encode(packet: unknown): Uint8Array | null {
    return this.protocol.encode(packet)
  }
}

/**
 * Seats members and answers their lines
 * @class
 */
class KitRooms {
  /**
   * Members of each room
   */
  private readonly crowds: Set<Channel>[]

  /**
   * Gateway topic of each room
   */
  private readonly topics: string[]

  /**
   * Rooms in each zone
   */
  private readonly rooms: number

  /**
   * Spreads sessions over the workers, or null
   */
  private readonly mesh: MeshType<null> | null

  /**
   * Writes lines as bytes for a broadcast
   */
  private readonly protocol: KitProtocol

  /**
   * Last seat number given out
   */
  private last: number

  /**
   * @param scenario sizes of the run
   * @param protocol writes lines as bytes for a broadcast
   * @param mesh spreads sessions over the workers, or null
   */
  public constructor(
    scenario: Scenario,
    protocol: KitProtocol,
    mesh: MeshType<null> | null,
  ) {
    const total = scenario.zones * scenario.rooms

    this.crowds = Array.from(
      { length: total },
      (): Set<Channel> => new Set<Channel>(),
    )
    this.topics = Array.from(
      { length: total },
      (_: unknown, room: number): string => `k${String(room)}`,
    )
    this.rooms = scenario.rooms
    this.protocol = protocol
    this.mesh = mesh
    this.last = (mesh?.link.id ?? 0) * 1_000_000
  }

  /**
   * Seats a member
   * @param session the connection
   * @param packet which room
   */
  @on<Join>(Join)
  public join(session: Session<number>, packet: Join): void {
    const channel = session.channel
    const mesh = this.mesh
    const zone = Scenario.zone(Math.floor(packet.room / this.rooms))
    const bytes = mesh === null ? null : this.protocol.encode(packet)
    if (mesh !== null && bytes !== null && mesh.move(channel, zone, bytes)) {
      return
    }

    const topic = this.topics[packet.room]
    this.last += 1
    session.user = packet.room
    this.crowds[packet.room]?.add(channel)
    if (mesh !== null && topic !== undefined) mesh.fanout.join(channel, topic)
    session.send(Seated.of(this.last))
  }

  /**
   * Takes a member out of their room
   * @param session the connection that went
   */
  @when<ClosedEvent>(Closed)
  public closed(session: Session<number>): void {
    if (session.user === null) return

    this.crowds[session.user]?.delete(session.channel)
  }

  /**
   * Echoes a line or passes it round the room
   * @param session the connection
   * @param packet the line
   */
  @on<Line>(Line)
  public line(session: Session<number>, packet: Line): void {
    if (packet.operation === BareOperation.ECHO) {
      session.send(packet)
      return
    }

    if (session.user !== packet.room) return

    const crowd = this.crowds[packet.room]
    if (crowd === undefined) return

    const line = Line.of(BareOperation.SAY, packet.room, packet.bytes)
    if (this.mesh !== null) {
      this.mesh.fanout.spread(crowd, line)
      return
    }

    const bytes = this.protocol.encode(line)
    if (bytes === null) return

    for (const member of crowd) member.send(bytes)
  }
}

/**
 * The bare benchmark's rooms on the protocol kit
 * @class
 */
export class KitServer {
  /**
   * Starts listening
   * @param port where to listen
   * @param scenario sizes of the run
   * @param direct whether echoes skip the encode step
   * @param link connects the workers, or null
   * @param gateway publishes room broadcasts, or null
   */
  public static async listen(
    port: number,
    scenario: Scenario,
    direct: boolean,
    link: ShardLink | null,
    gateway: Gateway | null,
  ): Promise<void> {
    const protocol = new KitProtocol(direct)
    const dispatcher = PacketDispatcher.of<number>()
    const setup = (channel: Channel): void => {
      channel.pipeline
        .addLast<ChannelHandler>('kit', protocol.codec())
        .addLast<typeof dispatcher>('rooms', dispatcher)
    }

    const mesh =
      link === null
        ? null
        : Mesh.of<null>({
            /**
             * Connects the workers
             */
            link,
            /**
             * Keeps its link topics apart
             */
            topic: 'kit',
            /**
             * The kit's side of a move
             */
            portable: new KitPortable(protocol),
            /**
             * Builds a moved session's pipeline
             */
            setup,
            /**
             * Each zone on the worker its number picks
             */
            placement: (zone: string): number =>
              Number(zone.slice(4)) % link.count,
            /**
             * Publishes room broadcasts, or null
             */
            gateway,
          })
    dispatcher.add<KitRooms>(new KitRooms(scenario, protocol, mesh))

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
      .childHandler(setup)
      .bind({
        /**
         * Loopback only
         */
        hostname: '127.0.0.1',
        /**
         * The port the load connects to
         */
        port: scenario.listenPort(port, link?.id ?? null),
      })
  }
}
