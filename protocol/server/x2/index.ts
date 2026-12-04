import {
  Cluster,
  ServerBootstrap,
  type Channel,
  type Gateway,
  type ShardLink,
} from '@netifyjs/netify'

import type { Session } from '../../../../protocol/src/index.ts'
import type {
  ExtensionRequest,
  Member,
  RoomConfig,
  ZoneConfig,
} from '../../../../protocol/src/smartfox/x2/index.ts'
import { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'

const { PacketDispatcher } = await Source.packets()
const { ExtensionResponse, SmartFox2X, Zones, extension } = await Source.x2()

/**
 * Answers extension requests with what they carried
 * @class
 */
class EchoExtension {
  /**
   * Sends a request's object back
   * @param session who asked
   * @param packet the request
   */
  @extension('echo')
  public echo(session: Session<Member>, packet: ExtensionRequest): void {
    session.send(ExtensionResponse.of('echo', packet.params))
  }
}

/**
 * SmartFoxServer 2X zones with the rooms a run needs
 * @class
 */
export class X2Server {
  /**
   * Starts listening
   * @param port where clients connect
   * @param scenario how many zones and rooms there are
   * @param link connects the workers, or null
   * @param gateway publishes to every worker's sockets, or null
   */
  public static async listen(
    port: number,
    scenario: Scenario,
    link: ShardLink | null,
    gateway: Gateway | null,
  ): Promise<void> {
    const smartfox = SmartFox2X.server()
    const dispatcher = PacketDispatcher.of<Member>()
    const setup = (channel: Channel): void => {
      channel.pipeline
        .addLast<ReturnType<typeof smartfox.codec>>(
          'smartfox',
          smartfox.codec(),
        )
        .addLast<typeof dispatcher>('game', dispatcher)
    }

    const zones = Zones.of(smartfox, X2Server.zones(scenario), {
      /**
       * Connects the workers, or null
       */
      link,
      /**
       * Zones go round the workers in order
       * @param zone name of the zone
       */
      placement: (zone: string): number =>
        Number(zone.slice(4)) % (link?.count ?? 1),
      /**
       * Moved sessions get the same pipeline
       */
      setup,
      /**
       * Publishes room broadcasts, or null
       */
      gateway,
    })
    zones.serve(dispatcher).add<EchoExtension>(new EchoExtension())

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
      .childHandler(setup)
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
   * Every zone with its rooms
   * @param scenario how many zones and rooms there are
   */
  private static zones(scenario: Scenario): Record<string, ZoneConfig> {
    const zones: Record<string, ZoneConfig> = {}
    for (let zone = 0; zone < scenario.zones; zone++) {
      zones[Scenario.zone(zone)] = {
        /**
         * Room for every member of every room
         */
        maxUsers: scenario.rooms * scenario.members,
        /**
         * Rooms that are always open
         */
        rooms: Array.from(
          { length: scenario.rooms },
          (_: unknown, room: number): RoomConfig => ({
            /**
             * What members ask for
             */
            name: Scenario.room(room),
            /**
             * One seat per member
             */
            maxUsers: scenario.members,
          }),
        ),
      }
    }

    return zones
  }
}
