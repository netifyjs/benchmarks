import { ByteBuf } from '@netifyjs/netify'

import { Scenario, type Workload } from '../../scenario/index.ts'
import { Inbox } from '../inbox/index.ts'
import { type Place, Seat } from '../seat/index.ts'

/**
 * Seats members on the bare Netify server
 * @class
 */
export class BareLoad {
  /**
   * Connects a member, joins its room and builds its request
   * @param port where the server listens
   * @param place where the member sits
   * @param workload what the member will send
   * @param apart whether chat lines skip their sender
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
    apart: boolean,
  ): Promise<Seat> {
    const inbox = new Inbox()
    const channel = await Inbox.connect(port, null, inbox)

    channel.writeAndFlushEncodedSync(BareLoad.frame(1, place.index, ''))
    await inbox.next<ByteBuf>(ByteBuf)

    const operation = workload === 'echo' ? 3 : apart ? 4 : 2
    return Seat.of(
      channel,
      BareLoad.frame(operation, place.index, Scenario.line()),
    )
  }

  /**
   * One length-prefixed message
   * @param operation what it asks for
   * @param room the room it's about
   * @param text what it carries
   */
  private static frame(
    operation: number,
    room: number,
    text: string,
  ): Uint8Array {
    const body = new TextEncoder().encode(text)
    const frame = new Uint8Array(7 + body.length)
    const view = new DataView(frame.buffer)

    view.setUint32(0, 3 + body.length)
    view.setUint8(4, operation)
    view.setUint16(5, room)
    frame.set(body, 7)
    return frame
  }
}
