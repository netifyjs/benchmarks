import {
  ExtensionRequest,
  GenericMessageRequest,
  HandshakeRequest,
  HandshakeResponse,
  JoinRoomRequest,
  JoinRoomResponse,
  LoginRequest,
  LoginResponse,
  SfsObject,
  SmartFox2X,
} from '../../../../protocol/src/smartfox/x2/index.ts'
import { Scenario, type Workload } from '../../scenario/index.ts'
import { Inbox } from '../inbox/index.ts'
import { type Place, Seat } from '../seat/index.ts'

/**
 * Seats members on a SmartFoxServer 2X server
 * @class
 */
export class X2Load {
  /**
   * The protocol as a client speaks it
   */
  private static readonly protocol: SmartFox2X = SmartFox2X.client()

  /**
   * Shakes hands, logs a member in, joins its room and builds its request
   * @param port where the server listens
   * @param place where the member sits
   * @param workload what the member will send
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
  ): Promise<Seat> {
    const protocol = X2Load.protocol
    const inbox = new Inbox()
    const channel = await Inbox.connect(port, protocol.codec(), inbox)

    channel.writeAndFlushSync(HandshakeRequest.of('1.7.5', 'bench', null))
    await inbox.next<HandshakeResponse>(HandshakeResponse)

    channel.writeAndFlushSync(
      LoginRequest.of(Scenario.zone(place.zone), place.name),
    )
    const login = await inbox.next<LoginResponse>(LoginResponse)
    if (login.error !== null) throw new Error('Login was refused')

    channel.writeAndFlushSync(
      JoinRoomRequest.of(null, Scenario.room(place.room)),
    )
    const joined = await inbox.next<JoinRoomResponse>(JoinRoomResponse)
    if (joined.room === null) throw new Error('Join was refused')

    const request = protocol.encode(
      workload === 'chat'
        ? GenericMessageRequest.publicMessage(
            Scenario.line(),
            joined.room.id,
            login.id,
          )
        : ExtensionRequest.of(
            'echo',
            SfsObject.of().putUtfString('text', Scenario.line()).putInt('turn', 1),
          ),
    )
    if (request === null) throw new Error('Request has no encoding')

    return Seat.of(channel, request)
  }
}
