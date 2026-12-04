import {
  AuthenticateRequest,
  AuthenticateResponse,
  ClientConnection,
  type ClientOptions,
  CreateGameRequest,
  CreateGameResponse,
  ErrorCode,
  JoinGameRequest,
  JoinGameResponse,
  PhotonClient,
  PhotonHashtable,
  PhotonValue,
  RaiseEventRequest,
  RoomOptions,
  ServerEndpoint,
  ServerRole,
  SetPropertiesRequest,
  Subprotocol,
} from '../../../../protocol/src/photon/index.ts'
import { Scenario, type Workload } from '../../scenario/index.ts'
import { type Place, Seat } from '../seat/index.ts'
import { Tap } from '../tap/index.ts'

/**
 * Seats members on a Photon Game Server
 * @class
 */
export class PhotonLoad {
  /**
   * Logs a member in at the Name Server, then enters its room on the Game Server
   * @param port where the Name Server listens
   * @param place where the member sits
   * @param workload what the member will send
   * @param transport what the member connects over
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
    transport: 'tcp' | 'udp',
  ): Promise<Seat> {
    const options: ClientOptions = {
      /**
       * Loopback only
       */
      hostname: '127.0.0.1',
      /**
       * Where the Name Server listens
       */
      port,
      /**
       * A stream or ENet datagrams
       */
      transport,
      /**
       * Any application id works on a server without a list
       */
      application: 'bench',
      /**
       * Players only meet others on the same version
       */
      version: '1.0',
      /**
       * Who the member is
       */
      userId: place.name,
      /**
       * Logins go out in the clear
       */
      encrypt: false,
    }

    const client = await PhotonClient.of(options).connect()
    const token = client.token
    await client.disconnect()
    if (token === null) throw new Error('Token is missing')

    const game = await ClientConnection.open(
      ServerEndpoint.of('127.0.0.1', port + 2),
      ServerRole.GAME,
      options,
      {
        /**
         * The binary protocol current clients speak
         */
        protocol: Subprotocol.GP_BINARY_V18,
        /**
         * The same application as the login
         */
        application: 'bench',
        /**
         * Loopback is IPv4
         */
        ipv6: false,
      },
    )
    const admitted = await game.ask<AuthenticateResponse>(
      AuthenticateRequest.token(token),
      AuthenticateResponse,
    )
    if (admitted.returnCode !== ErrorCode.OK) throw new Error('Login failed')

    const room = `zone${String(place.zone)}room${String(place.room)}`
    const entered =
      place.member === 0
        ? await game.ask<CreateGameResponse>(
            CreateGameRequest.game(room, RoomOptions.of(null)),
            CreateGameResponse,
          )
        : await game.ask<JoinGameResponse>(
            JoinGameRequest.game(room, RoomOptions.of(null)),
            JoinGameResponse,
          )
    if (entered.returnCode !== ErrorCode.OK || entered.entry === null) {
      throw new Error('Room refused the member')
    }

    const request =
      workload === 'chat'
        ? RaiseEventRequest.of(1, PhotonValue.string(Scenario.line()))
        : SetPropertiesRequest.of(
            PhotonHashtable.of().set(
              PhotonValue.string('text'),
              PhotonValue.string(Scenario.line()),
            ),
            entered.entry.actorNumber,
          )

    return transport === 'udp'
      ? Seat.encoding(game.channel, request)
      : Seat.of(game.channel, Tap.encode(game.channel, request))
  }
}
