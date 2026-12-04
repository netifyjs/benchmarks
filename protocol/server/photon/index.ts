import type { Gateway, ShardLink } from '@netifyjs/netify'

import type { TransportPorts } from '../../../../protocol/src/photon/index.ts'
import { Source } from '../../source/index.ts'

const { PhotonServer } = await Source.photon()

/**
 * A Photon Name, Master and Game Server on neighbouring ports
 * @class
 */
export class PhotonHost {
  /**
   * Starts listening, with the Name Server on the port and the others above it
   * @param port where the Name Server listens
   * @param link connects the workers, or null
   * @param gateway publishes to every worker's sockets, or null
   */
  public static async listen(
    port: number,
    link: ShardLink | null,
    gateway: Gateway | null,
  ): Promise<void> {
    await PhotonServer.of({
      /**
       * Keys every server seals and reads tokens with
       */
      token: { tokenKey: 'bench token key', hmacKey: 'bench hmac key' },
      /**
       * Loopback only
       */
      bind: '127.0.0.1',
      /**
       * Where clients are sent after each login
       */
      address: '127.0.0.1',
      /**
       * Where clients log in
       */
      name: { ports: PhotonHost.ports(port) },
      /**
       * Where clients find rooms
       */
      master: { ports: PhotonHost.ports(port + 1) },
      /**
       * Where clients play
       */
      games: [{ ports: PhotonHost.ports(port + 2) }],
      ...(link === null
        ? {}
        : {
            /**
             * Workers share the ports
             */
            scaling: {
              /**
               * Connects the workers
               */
              link,
              /**
               * Every worker listens on the same ports
               */
              layout: 'shared',
              /**
               * Publishes room events, or null
               */
              gateway,
              /**
               * Rooms follow the zone in their name
               * @param room name of the room
               */
              rooms: (room: string): number =>
                Number.parseInt(room.slice(4), 10) % link.count,
            },
          }),
    }).bind()
  }

  /**
   * One role's listeners, with the WebSocket ones left out
   * @param port where the role listens on UDP and TCP
   */
  private static ports(port: number): TransportPorts {
    return { udp: port, tcp: port, webSocket: null, secureWebSocket: null }
  }
}
