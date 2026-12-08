import type {
  JsonProtocol,
  MessagePackProtocol,
  Role,
  XmlProtocol,
} from '../../../protocol/src/index.ts'
import { Source } from '../source/index.ts'

const { Field, JsonProtocol: Json, MessagePackProtocol: MessagePack, Packet, XmlProtocol: Xml } =
  await Source.packets()

/**
 * Schema formats the bench can speak
 */
export type FormatName = 'json' | 'xml' | 'msgpack'

/**
 * Any schema format's protocol
 */
export type FormatProtocol = JsonProtocol | XmlProtocol | MessagePackProtocol

/**
 * A member asking for a seat
 * @class
 */
export class Join extends Packet.of({ room: Field.uint16() }) {}

/**
 * The server's answer to a join
 * @class
 */
export class Seated extends Packet.of({ id: Field.uint32() }) {}

/**
 * A line the member wants back
 * @class
 */
export class Echo extends Packet.of({
  room: Field.uint16(),
  text: Field.string({ max: 4096 }),
}) {}

/**
 * A line the whole room hears
 * @class
 */
export class Say extends Packet.of({
  room: Field.uint16(),
  text: Field.string({ max: 4096 }),
}) {}

/**
 * The bench's packets in each schema format
 * @class
 */
export class Formats {
  /**
   * Only static helpers
   */
  private constructor() {
    return
  }

  /**
   * Whether a variant names a schema format
   * @param name a variant
   */
  public static is(name: string): name is FormatName {
    return name === 'json' || name === 'xml' || name === 'msgpack'
  }

  /**
   * The bench's packets in a format, for one end
   * @param name the format
   * @param role which end speaks it
   */
  public static protocol(name: FormatName, role: Role): FormatProtocol {
    switch (name) {
      case 'json':
        return Json.of({ role, maxFrameLength: 8192 })
          .add<Join>('join', Join, 'client')
          .add<Seated>('seated', Seated, 'server')
          .add<Echo>('echo', Echo)
          .add<Say>('say', Say)
      case 'xml':
        return Xml.of({ role, maxFrameLength: 8192 })
          .add<Join>('join', Join, 'client')
          .add<Seated>('seated', Seated, 'server')
          .add<Echo>('echo', Echo)
          .add<Say>('say', Say)
      case 'msgpack':
        return MessagePack.of({ role, maxFrameLength: 8192 })
          .add<Join>('join', Join, 'client')
          .add<Seated>('seated', Seated, 'server')
          .add<Echo>('echo', Echo)
          .add<Say>('say', Say)
    }
  }
}
