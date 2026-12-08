import { ByteBuf } from '@netifyjs/netify'

import { Echo, Formats, Join, Say, type FormatName } from '../../formats/index.ts'
import { Scenario, type Workload } from '../../scenario/index.ts'
import { Inbox } from '../inbox/index.ts'
import { type Place, Seat } from '../seat/index.ts'

/**
 * Seats load connections on a schema format server
 * @class
 */
export class FormatLoad {
  /**
   * Only static helpers
   */
  private constructor() {
    return
  }

  /**
   * Joins a room and builds the line it'll send over and over
   * @param port where the server listens
   * @param place which room and member
   * @param workload echo or chat
   * @param name the format
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
    name: FormatName,
  ): Promise<Seat> {
    const protocol = Formats.protocol(name, 'client')
    const inbox = new Inbox()
    const channel = await Inbox.connect(port, inbox)

    channel.send(FormatLoad.bytes(protocol.encode(Join.of({ room: place.index }))))
    await inbox.next<ByteBuf>(ByteBuf)

    const line = { room: place.index, text: Scenario.line() }
    const request = protocol.encode(
      workload === 'echo' ? Echo.of(line) : Say.of(line),
    )
    return Seat.of(channel, FormatLoad.bytes(request))
  }

  /**
   * Encoded bytes, refusing a packet that didn't encode
   * @param bytes what the protocol gave back
   */
  private static bytes(bytes: Uint8Array | null): Uint8Array {
    if (bytes === null) throw new Error('Packet did not encode')

    return bytes
  }
}
