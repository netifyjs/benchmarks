import {
  JoinAccepted,
  JoinRoomRequest,
  JsonRequest,
  LoginAccepted,
  LoginRequest,
  PublicMessageRequest,
  RawRequest,
  RoomList,
  RoomListRequest,
  SmartFoxPro,
} from '../../../../protocol/src/smartfox/pro/index.ts'
import { Scenario, type Workload } from '../../scenario/index.ts'
import { Inbox } from '../inbox/index.ts'
import { type Place, Seat } from '../seat/index.ts'

/**
 * Seats members on a SmartFoxServer Pro server
 * @class
 */
export class ProLoad {
  /**
   * The protocol as a client speaks it
   */
  private static readonly protocol: SmartFoxPro = SmartFoxPro.client()

  /**
   * Logs a member in, joins its room and builds its request
   * @param port where the server listens
   * @param place where the member sits
   * @param workload what the member will send
   * @param structured whether echoes go out as JSON
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
    structured: boolean,
  ): Promise<Seat> {
    const protocol = ProLoad.protocol
    const inbox = new Inbox()
    const channel = await Inbox.connect(port, protocol.codec(), inbox)

    channel.writeAndFlushSync(
      LoginRequest.of(Scenario.zone(place.zone), place.name),
    )
    await inbox.next<LoginAccepted>(LoginAccepted)

    channel.writeAndFlushSync(RoomListRequest.of())
    const list = await inbox.next<RoomList>(RoomList)
    const name = Scenario.room(place.room)
    const room = list.rooms.find(
      (listed: RoomList['rooms'][number]): boolean => listed.name === name,
    )
    if (room === undefined) throw new Error('Room is missing')

    channel.writeAndFlushSync(
      JoinRoomRequest.of(-1, room.id, '', false, false, -1),
    )
    await inbox.next<JoinAccepted>(JoinAccepted)

    const request = protocol.encode(ProLoad.request(room.id, workload, structured))
    if (request === null) throw new Error('Request has no encoding')

    return Seat.of(channel, request)
  }

  /**
   * The packet a member repeats
   * @param room id of the member's room
   * @param workload what the member will send
   * @param structured whether echoes go out as JSON
   */
  private static request(
    room: number,
    workload: Workload,
    structured: boolean,
  ): object {
    if (workload === 'chat') return PublicMessageRequest.of(room, Scenario.line())

    return structured
      ? JsonRequest.of('bench', 'echo', room, { text: Scenario.line(), turn: 1 })
      : RawRequest.of('bench', 'echo', room, [Scenario.line(), '1'])
  }
}
