import {
  Cluster,
  ServerBootstrap,
  type Channel,
  type Gateway,
  type ShardLink,
} from '@netifyjs/netify'

import type { Session } from '../../../../protocol/src/index.ts'
import type {
  JsonRequest,
  RawRequest,
  RoomPlan,
  User,
  ZoneOptions,
} from '../../../../protocol/src/smartfox/pro/index.ts'
import { Scenario } from '../../scenario/index.ts'
import { Source } from '../../source/index.ts'
import { SilentLogger } from '../../../support/index.ts'

const { PacketDispatcher } = await Source.packets()
const { JsonReply, RawReply, SmartFoxPro, Zones, json, raw } =
  await Source.pro()

/**
 * Answers extension requests with what they carried
 * @class
 */
class EchoHandler {
  /**
   * Sends a raw request's fields back
   * @param session who asked
   * @param packet the percent separated request
   */
  @raw('echo')
  public plain(session: Session<User>, packet: RawRequest): void {
    session.send(RawReply.of(['echo', ...packet.parameters]))
  }

  /**
   * Sends a JSON request's data back
   * @param session who asked
   * @param packet the JSON request
   */
  @json('echo')
  public structured(session: Session<User>, packet: JsonRequest): void {
    session.send(JsonReply.of(packet.room, packet.data))
  }
}

/**
 * SmartFoxServer Pro zones with the rooms a run needs
 * @class
 */
export class ProServer {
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
    const smartfox = SmartFoxPro.server()
    const dispatcher = PacketDispatcher.of<User>()
    const setup = (channel: Channel): void => {
      channel.pipeline
        .addLast<ReturnType<typeof smartfox.codec>>(
          'smartfox',
          smartfox.codec(),
        )
        .addLast<typeof dispatcher>('game', dispatcher)
    }

    const zones = Zones.of(smartfox, ProServer.zones(scenario), {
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
    zones.serve(dispatcher).add<EchoHandler>(new EchoHandler())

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
  private static zones(scenario: Scenario): Record<string, ZoneOptions> {
    const zones: Record<string, ZoneOptions> = {}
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
          (_: unknown, room: number): RoomPlan => ({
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
        ...(Scenario.words() === 'none'
          ? {}
          : {
              /**
               * Covers unwanted words and leaves the speaker alone
               */
              filter: {
                /**
                 * What to look for
                 */
                words: Scenario.UNWANTED,
                /**
                 * Nobody gets kicked mid run
                 */
                punish: false,
              },
            }),
      }
    }

    return zones
  }
}
