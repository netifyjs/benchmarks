import { ByteBuf } from '@netifyjs/netify'

import {
  AuthenticateRequest,
  ClientConnection,
  type ClientOptions,
  CreateGameRequest,
  ErrorCode,
  InitRequest,
  JoinGameRequest,
  type OperationResponse,
  ParameterCode,
  PhotonClient,
  PhotonHashtable,
  PhotonValue,
  Protocol18,
  RaiseEventRequest,
  RoomOptions,
  ServerEndpoint,
  ServerRole,
  SetPropertiesRequest,
  Subprotocol,
} from '../../../../protocol/src/photon/index.ts'
import { Scenario, type Workload } from '../../scenario/index.ts'
import { EnetWire } from '../enet/index.ts'
import type { Place } from '../seat/index.ts'
import { Tap } from '../tap/index.ts'

/**
 * Seats members on a Photon Game Server over ENet without the package's client
 * @class
 */
export class RawLoad {
  /**
   * Bytes a TCP frame puts in front of a message
   */
  private static readonly FRAME: number = 7

  /**
   * Reads answers
   */
  private static readonly serialiser: Protocol18 = new Protocol18()

  /**
   * A stream connection used to encode requests, or null
   */
  private static encoder: Promise<ClientConnection> | null = null

  /**
   * Logs a member in at the Name Server, then enters its room on the Game Server
   * @param port where the Name Server listens
   * @param place where the member sits
   * @param workload what the member will send
   */
  public static async sit(
    port: number,
    place: Place,
    workload: Workload,
  ): Promise<EnetWire> {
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
       * The login goes over a stream
       */
      transport: 'tcp',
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

    const encoder = await (RawLoad.encoder ??= RawLoad.dial(port + 2, options))
    const wire = await EnetWire.open(port + 2)
    const init = InitRequest.classic({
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
    }).bytes()
    if (init === null) throw new Error('Init request is empty')

    await wire.ask(init)
    RawLoad.answer(
      await wire.ask(
        RawLoad.message(encoder, AuthenticateRequest.token(token)),
      ),
      'Login failed',
    )

    const room = `zone${String(place.zone)}room${String(place.room)}`
    const entered = RawLoad.answer(
      await wire.ask(
        RawLoad.message(
          encoder,
          place.member === 0
            ? CreateGameRequest.game(room, RoomOptions.of(null))
            : JoinGameRequest.game(room, RoomOptions.of(null)),
        ),
      ),
      'Room refused the member',
    )
    const actor = entered.parameters.get(ParameterCode.ACTOR_NUMBER)?.data
    if (typeof actor !== 'number') throw new Error('Actor number is missing')

    return wire.repeat(
      RawLoad.message(
        encoder,
        workload === 'chat'
          ? RaiseEventRequest.of(1, PhotonValue.string(Scenario.line()))
          : SetPropertiesRequest.of(
              PhotonHashtable.of().set(
                PhotonValue.string('text'),
                PhotonValue.string(Scenario.line()),
              ),
              actor,
            ),
      ),
    )
  }

  /**
   * Opens the stream connection requests are encoded on
   * @param port where the Game Server listens
   * @param options how the client is set up
   */
  private static dial(
    port: number,
    options: ClientOptions,
  ): Promise<ClientConnection> {
    return ClientConnection.open(
      ServerEndpoint.of('127.0.0.1', port),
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
  }

  /**
   * A request as the bytes ENet carries
   * @param encoder a connection that speaks the protocol
   * @param request what to encode
   */
  private static message(
    encoder: ClientConnection,
    request: object,
  ): Uint8Array {
    return Tap.encode(encoder.channel, request).subarray(RawLoad.FRAME)
  }

  /**
   * Reads an answer and makes sure the server said yes
   * @param payload a whole Photon message
   * @param refusal what to say if it didn't
   */
  private static answer(payload: Uint8Array, refusal: string): OperationResponse {
    const response = RawLoad.serialiser.readResponse(
      ByteBuf.wrap(payload.subarray(2)),
    )
    if (response.returnCode !== ErrorCode.OK) throw new Error(refusal)

    return response
  }
}
