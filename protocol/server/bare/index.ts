import {
  Cluster,
  AttributeKey,
  ChannelGroup,
  InboundHandlerAdapter,
  LengthFieldBasedFrameDecoder,
  ServerBootstrap,
  ByteBuf,
  type Channel,
  type Gateway,
  type HandlerContext,
  type ShardLink,
} from '@netifyjs/netify'

import { Scenario } from '../../scenario/index.ts'
import { SilentLogger } from '../../../support/index.ts'

/**
 * What a bare message asks for, in its first byte
 */
export const BareOperation = {
  /**
   * Enter a room
   */
  JOIN: 1,
  /**
   * A chat line for everyone in the room
   */
  SAY: 2,
  /**
   * Send the same bytes back
   */
  ECHO: 3,
  /**
   * A chat line for the rest of the room
   */
  SHOUT: 4,
} as const

/**
 * Who a connection is once it joined a room
 * @class
 */
class Seat {
  /**
   * Number the server gave the member
   */
  public readonly id: number

  /**
   * Room the member sits in
   */
  public readonly room: number

  /**
   * @param id number the server gave the member
   * @param room room the member sits in
   */
  private constructor(id: number, room: number) {
    this.id = id
    this.room = room
  }

  /**
   * A member's place
   * @param id number the server gave the member
   * @param room room the member sits in
   */
  public static of(id: number, room: number): Seat {
    return new Seat(id, room)
  }
}

/**
 * Rooms of length-prefixed chat with nothing else on top of Netify
 * @class
 */
export class BareServer extends InboundHandlerAdapter<ByteBuf> {
  /**
   * Where a connection keeps its seat
   */
  private static readonly seat: AttributeKey<Seat> = new AttributeKey<Seat>(
    'bench:seat',
  )

  /**
   * Topic chat lines travel to a room's worker on
   */
  private static readonly inward: string = 'in'

  /**
   * Bytes in front of a delivered chat line
   */
  private static readonly head: number = 11

  /**
   * Bytes in front of an echoed text
   */
  private static readonly lead: number = 7

  /**
   * Local members by room
   */
  private readonly crowds: ChannelGroup[]

  /**
   * Gateway topic of each room
   */
  private readonly topics: string[]

  /**
   * Rooms in each zone
   */
  private readonly rooms: number

  /**
   * Connects the workers, or null
   */
  private readonly link: ShardLink | null

  /**
   * Publishes to every worker's sockets, or null
   */
  private readonly gateway: Gateway | null

  /**
   * Every worker but this one
   */
  private readonly others: number[]

  /**
   * Last member number handed out
   */
  private last: number

  /**
   * @param scenario how many rooms there are
   * @param link connects the workers, or null
   * @param gateway publishes to every worker's sockets, or null
   */
  private constructor(
    scenario: Scenario,
    link: ShardLink | null,
    gateway: Gateway | null,
  ) {
    super()

    const total = scenario.zones * scenario.rooms

    this.crowds = Array.from(
      { length: total },
      (): ChannelGroup => new ChannelGroup(),
    )
    this.topics = Array.from(
      { length: total },
      (_: unknown, room: number): string => `o${String(room)}`,
    )
    this.rooms = scenario.rooms
    this.link = link
    this.gateway = gateway
    this.others = Array.from(
      { length: link?.members.count ?? 0 },
      (_: unknown, shard: number): number => shard,
    ).filter((shard: number): boolean => shard !== link?.id)
    this.last = (link?.id ?? 0) * 1_000_000

    if (link !== null && gateway === null) link.bytes.onRelay(this.relayed)
    link?.on(BareServer.inward, this.forwarded)
  }

  /**
   * Starts listening
   * @param port where clients connect
   * @param scenario how many rooms there are
   * @param link connects the workers, or null
   * @param gateway publishes to every worker's sockets, or null
   */
  public static async listen(
    port: number,
    scenario: Scenario,
    link: ShardLink | null,
    gateway: Gateway | null,
  ): Promise<void> {
    const server = new BareServer(scenario, link, gateway)

    await new ServerBootstrap()
      .options({
        /**
         * Workers share the port
         */
        reusePort: Cluster.workerId !== null,
      })
      .childOptions({
        /**
         * Keeps logging out of the numbers
         */
        logger: new SilentLogger(),
      })
      .childHandler((channel: Channel): void => {
        channel.pipeline
          .addLast<LengthFieldBasedFrameDecoder>(
            'framer',
            new LengthFieldBasedFrameDecoder({
              /**
               * Far more than a chat line
               */
              maxFrameLength: 4096,
              /**
               * A 32 bit length
               */
              lengthFieldLength: 4,
              /**
               * Handlers see the body
               */
              initialBytesToStrip: 4,
            }),
          )
          .addLast<BareServer>('rooms', server)
      })
      .bind({
        /**
         * Loopback only
         */
        hostname: '127.0.0.1',
        /**
         * Where clients connect
         */
        port,
      })
  }

  /**
   * Does what one message asks
   * @param context the connection
   * @param frame the message without its length
   */
  public override channelRead(context: HandlerContext, frame: ByteBuf): void {
    const channel = context.channel
    const operation = frame.readUint8()
    const room = frame.readUint16()

    switch (operation) {
      case BareOperation.JOIN:
        this.join(channel, room)
        break
      case BareOperation.SAY:
      case BareOperation.SHOUT:
        this.say(channel, room, frame, operation === BareOperation.SHOUT)
        break
      case BareOperation.ECHO:
        this.echo(channel, room, frame)
        break
    }
  }

  /**
   * Seats a connection in a room and tells it its number
   * @param channel who's joining
   * @param room which room
   */
  private join(channel: Channel, room: number): void {
    const crowd = this.crowds[room]
    const topic = this.topics[room]
    if (crowd === undefined || topic === undefined) return

    this.last += 1
    channel.attributes.set<Seat>(BareServer.seat, Seat.of(this.last, room))
    crowd.add(channel)
    this.gateway?.subscribe(channel, topic)

    const reply = new Uint8Array(9)
    const view = new DataView(reply.buffer)
    view.setUint32(0, 5)
    view.setUint8(4, BareOperation.JOIN)
    view.setUint32(5, this.last)
    channel.send(reply)
  }

  /**
   * Passes a chat line to its room, here or on the worker that runs it
   * @param channel who spoke
   * @param room where they spoke
   * @param frame the rest of the message
   * @param apart whether the speaker is left out
   */
  private say(
    channel: Channel,
    room: number,
    frame: ByteBuf,
    apart: boolean,
  ): void {
    const seat = channel.attributes.get<Seat>(BareServer.seat)
    if (seat?.room !== room) return

    const size = frame.readableBytes
    const length = BareServer.head - 4 + size
    const id = seat.id
    const line = new Uint8Array(BareServer.head + size)
    line[0] = length >>> 24
    line[1] = length >>> 16
    line[2] = length >>> 8
    line[3] = length
    line[4] = BareOperation.SAY
    line[5] = room >>> 8
    line[6] = room
    line[7] = id >>> 24
    line[8] = id >>> 16
    line[9] = id >>> 8
    line[10] = id
    ByteBuf.copyBytes(
      frame.array,
      frame.arrayOffset + frame.readerIndex,
      line,
      BareServer.head,
      size,
    )

    const link = this.link
    const owner =
      link === null ? 0 : Math.floor(room / this.rooms) % link.members.count
    if (link !== null && owner !== link.id) {
      link.send(owner, BareServer.inward, line)
      return
    }

    this.tell(room, line, apart ? channel : null)
  }

  /**
   * Sends a message's bytes back to whoever sent it
   * @param channel who asked
   * @param room the room field of the request
   * @param frame the rest of the message
   */
  private echo(channel: Channel, room: number, frame: ByteBuf): void {
    const size = frame.readableBytes
    const from = frame.arrayOffset + frame.readerIndex
    const at = channel.reserve(BareServer.lead + size)
    if (at < 0) {
      const reply = new Uint8Array(BareServer.lead + size)

      BareServer.header(reply, 0, size, room)
      reply.set(frame.array.subarray(from, from + size), BareServer.lead)
      channel.send(reply)
      return
    }

    const staging = channel.stagingBuffer

    BareServer.header(staging, at, size, room)
    ByteBuf.copyBytes(frame.array, from, staging, at + BareServer.lead, size)
    channel.commit()
    channel.flush()
  }

  /**
   * Writes the length, operation and room in front of an echo
   * @param bytes where it goes
   * @param at its first byte
   * @param size how long the text is
   * @param room which room it's for
   */
  private static header(
    bytes: Uint8Array,
    at: number,
    size: number,
    room: number,
  ): void {
    const length = 3 + size

    bytes[at] = length >>> 24
    bytes[at + 1] = length >>> 16
    bytes[at + 2] = length >>> 8
    bytes[at + 3] = length
    bytes[at + 4] = BareOperation.ECHO
    bytes[at + 5] = room >>> 8
    bytes[at + 6] = room
  }

  /**
   * Writes a finished chat line to every member of a room on any worker
   * @param room which room
   * @param line the line as it goes on the wire
   * @param except a connection to leave out, or null
   */
  private tell(room: number, line: Uint8Array, except: Channel | null): void {
    const topic = this.topics[room]
    if (topic === undefined) return

    if (this.gateway !== null) {
      this.gateway.publish(topic, line)
      return
    }

    this.crowds[room]?.broadcast(
      line,
      except === null ? null : ChannelGroup.except(except),
    )
    if (this.link !== null) this.link.bytes.relay(this.others, topic, line)
  }

  /**
   * Takes a chat line another worker passed on for a room that lives here
   * @param data the line as it goes on the wire
   */
  private readonly forwarded = (data: unknown): void => {
    if (!(data instanceof Uint8Array)) return

    this.tell(((data[5] ?? 0) << 8) | (data[6] ?? 0), data, null)
  }

  /**
   * Writes a line another worker relayed to the members connected here
   * @param topic which room it's for
   * @param bytes the line as it goes on the wire
   */
  private readonly relayed = (topic: string, bytes: Uint8Array): void => {
    this.crowds[Number(topic.slice(1))]?.broadcast(bytes)
  }
}
