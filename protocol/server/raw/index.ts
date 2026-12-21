import {
  AttributeKey,
  ChannelGroup,
  DelimiterBasedFrameDecoder,
  InboundHandlerAdapter,
  LengthFieldBasedFrameDecoder,
  LineBasedFrameDecoder,
  ServerBootstrap,
  type ByteBuf,
  type Channel,
  type ChannelHandler,
  type HandlerContext,
} from '@netifyjs/netify'
import { XML } from 'bun'

import type { FormatName } from '../../formats/index.ts'
import type { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'

const { MessagePackReader, MessagePackWriter } = (await import(
  `${Source.root}/src/format/msgpack/index.ts`
)) as typeof import('../../../../protocol/src/format/msgpack/index.ts')

/**
 * One packet as the parser hands it back
 */
type Message = {
  /**
   * Packet name
   */
  readonly type: string

  /**
   * Room it's for
   */
  readonly room: number

  /**
   * Line said, or undefined
   */
  readonly text?: string
}

/**
 * A format with nothing but its parser and writer
 */
type Wire = {
  /**
   * A framer for one connection
   */
  framer(): ChannelHandler

  /**
   * The packet in a frame, or null
   * @param frame one whole frame
   */
  read(frame: ByteBuf): Message | null

  /**
   * A packet's bytes, framed
   * @param message what's sent
   */
  write(message: Message): Uint8Array

  /**
   * The reply to a join
   * @param id the new member
   */
  seated(id: number): Uint8Array
}

/**
 * JSON lines through JSON.parse and JSON.stringify
 * @class
 */
class JsonWire implements Wire {
  /**
   * A line framer
   */
  public framer(): ChannelHandler {
    return new LineBasedFrameDecoder({ maxLength: 8192 })
  }

  /**
   * Parses the line
   * @param frame one line
   */
  public read(frame: ByteBuf): Message | null {
    return JSON.parse(frame.toString()) as Message
  }

  /**
   * Stringifies it with a newline
   * @param message what's sent
   */
  public write(message: Message): Uint8Array {
    return Buffer.from(`${JSON.stringify(message)}\n`)
  }

  /**
   * The seat number as JSON
   * @param id the new member
   */
  public seated(id: number): Uint8Array {
    return Buffer.from(`{"type":"seated","id":${String(id)}}\n`)
  }
}

/**
 * XML documents through Bun's parser and a template
 * @class
 */
class XmlWire implements Wire {
  /**
   * Splits on null bytes
   */
  public framer(): ChannelHandler {
    return new DelimiterBasedFrameDecoder({
      /**
       * Far more than a chat line
       */
      maxFrameLength: 8192,
      /**
       * Null ends each document
       */
      delimiters: [Uint8Array.of(0)],
    })
  }

  /**
   * Parses the document
   * @param frame one document
   */
  public read(frame: ByteBuf): Message | null {
    const document = XML.parse(frame.toString()) as Record<
      string,
      Record<string, string>
    >

    for (const type in document) {
      const body = document[type]
      if (body === undefined) return null

      return { type, room: Number(body['room']), text: body['text'] ?? '' }
    }

    return null
  }

  /**
   * Fills in the template
   * @param message what's sent
   */
  public write(message: Message): Uint8Array {
    const text = XmlWire.escape(message.text ?? '')
    return Buffer.from(
      `<${message.type}><room>${String(message.room)}</room><text>${text}</text></${message.type}>\0`,
    )
  }

  /**
   * The seat number as XML
   * @param id the new member
   */
  public seated(id: number): Uint8Array {
    return Buffer.from(`<seated><id>${String(id)}</id></seated>\0`)
  }

  /**
   * Text safe inside an element
   * @param text any string
   */
  private static escape(text: string): string {
    if (!/[&<>]/.test(text)) return text

    return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;')
  }
}

/**
 * MessagePack maps through the protocol's own reader and writer
 * @class
 */
class MessagePackWire implements Wire {
  /**
   * Reads maps
   */
  private readonly reader: InstanceType<typeof MessagePackReader>

  /**
   * Writes maps
   */
  private readonly writer: InstanceType<typeof MessagePackWriter>

  /**
   * Starts with a fresh reader and writer
   */
  public constructor() {
    this.reader = new MessagePackReader()
    this.writer = new MessagePackWriter()
  }

  /**
   * A 32 bit length framer
   */
  public framer(): ChannelHandler {
    return new LengthFieldBasedFrameDecoder({
      /**
       * Far more than a chat line
       */
      maxFrameLength: 8192,
      /**
       * A 32 bit length
       */
      lengthFieldLength: 4,
      /**
       * Handlers see the map
       */
      initialBytesToStrip: 4,
    })
  }

  /**
   * Reads the map
   * @param frame one map
   */
  public read(frame: ByteBuf): Message | null {
    return this.reader.read(frame.toUint8Array()) as Message
  }

  /**
   * Writes the map after its length
   * @param message what's sent
   */
  public write(message: Message): Uint8Array {
    return MessagePackWire.framed(this.writer.write(message))
  }

  /**
   * The seat number as a map
   * @param id the new member
   */
  public seated(id: number): Uint8Array {
    return MessagePackWire.framed(this.writer.write({ type: 'seated', id }))
  }

  /**
   * A body after its 32 bit length
   * @param body the map
   */
  private static framed(body: Uint8Array): Uint8Array {
    const bytes = new Uint8Array(4 + body.length)
    new DataView(bytes.buffer).setUint32(0, body.length)
    bytes.set(body, 4)
    return bytes
  }
}

/**
 * Echo and chat straight off the parser, the most a format can do
 * @class
 */
export class RawServer extends InboundHandlerAdapter<ByteBuf> {
  /**
   * Which room a member sits in
   */
  private static readonly room: AttributeKey<number> = new AttributeKey<number>(
    'bench:room',
  )

  /**
   * The format's parser and writer
   */
  private readonly wire: Wire

  /**
   * Members of each room
   */
  private readonly crowds: ChannelGroup[]

  /**
   * Last seat handed out
   */
  private last: number

  /**
   * @param wire the format's parser and writer
   * @param scenario how many rooms there are
   */
  public constructor(wire: Wire, scenario: Scenario) {
    super()

    this.wire = wire
    this.crowds = Array.from(
      { length: scenario.zones * scenario.rooms },
      (): ChannelGroup => new ChannelGroup(),
    )
    this.last = 0
  }

  /**
   * Starts a server for one format
   * @param port where to listen
   * @param scenario rooms and zones
   * @param name which format
   */
  public static async listen(
    port: number,
    scenario: Scenario,
    name: FormatName,
  ): Promise<void> {
    const wire = RawServer.wire(name)
    const server = new RawServer(wire, scenario)

    await new ServerBootstrap()
      .childOptions({
        logger: new SilentLogger(),
      })
      .childHandler((channel: Channel): void => {
        channel.pipeline
          .addLast<ChannelHandler>('framer', wire.framer())
          .addLast<RawServer>('rooms', server)
      })
      .bind({
        hostname: '127.0.0.1',
        port: scenario.listenPort(port, null),
      })
  }

  /**
   * Answers one packet
   * @param context the connection
   * @param frame one whole frame
   */
  public override channelRead(context: HandlerContext, frame: ByteBuf): void {
    const message = this.wire.read(frame)
    if (message === null) return

    const channel = context.channel
    switch (message.type) {
      case 'join':
        this.join(channel, message.room)
        break
      case 'echo':
        channel.send(this.wire.write(message))
        break
      case 'say':
        if (channel.attributes.get<number>(RawServer.room) !== message.room) {
          return
        }

        this.crowds[message.room]?.broadcast(this.wire.write(message), null)
        break
    }
  }

  /**
   * The parser and writer for a format
   * @param name which format
   */
  private static wire(name: FormatName): Wire {
    switch (name) {
      case 'json':
        return new JsonWire()
      case 'xml':
        return new XmlWire()
      case 'msgpack':
        return new MessagePackWire()
    }
  }

  /**
   * Seats a member in a room
   * @param channel the member
   * @param room where they sit
   */
  private join(channel: Channel, room: number): void {
    this.last += 1
    channel.attributes.set<number>(RawServer.room, room)
    this.crowds[room]?.add(channel)
    channel.send(this.wire.seated(this.last))
  }
}
