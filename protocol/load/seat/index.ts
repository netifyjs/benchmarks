import type { Channel } from '@netifyjs/netify'

/**
 * A member that's logged in and sitting in its room
 * @class
 */
export class Seat {
  /**
   * The member's connection
   */
  public readonly channel: Channel

  /**
   * The request it repeats, as it goes on the wire
   */
  public readonly request: Uint8Array

  /**
   * The request as a packet for the connection's own handlers, or null
   */
  public readonly packet: object | null

  /**
   * @param channel the member's connection
   * @param request the request it repeats, as it goes on the wire
   * @param packet the request as a packet, or null
   */
  private constructor(
    channel: Channel,
    request: Uint8Array,
    packet: object | null,
  ) {
    this.channel = channel
    this.request = request
    this.packet = packet
  }

  /**
   * A member that writes its request as bytes
   * @param channel the member's connection
   * @param request the request it repeats, as it goes on the wire
   */
  public static of(channel: Channel, request: Uint8Array): Seat {
    return new Seat(channel, request, null)
  }

  /**
   * A member whose connection has to encode every request itself
   * @param channel the member's connection
   * @param packet the request it repeats
   */
  public static encoding(channel: Channel, packet: object): Seat {
    return new Seat(channel, new Uint8Array(0), packet)
  }
}

/**
 * Where a member sits
 * @class
 */
export class Place {
  /**
   * Which zone, counted from zero
   */
  public readonly zone: number

  /**
   * Which room of the zone, counted from zero
   */
  public readonly room: number

  /**
   * Which member of the room, counted from zero
   */
  public readonly member: number

  /**
   * Rooms in each zone
   */
  public readonly rooms: number

  /**
   * @param zone which zone, counted from zero
   * @param room which room of the zone, counted from zero
   * @param member which member of the room, counted from zero
   * @param rooms rooms in each zone
   */
  private constructor(
    zone: number,
    room: number,
    member: number,
    rooms: number,
  ) {
    this.zone = zone
    this.room = room
    this.member = member
    this.rooms = rooms
  }

  /**
   * One member's place
   * @param zone which zone, counted from zero
   * @param room which room of the zone, counted from zero
   * @param member which member of the room, counted from zero
   * @param rooms rooms in each zone
   */
  public static of(
    zone: number,
    room: number,
    member: number,
    rooms: number,
  ): Place {
    return new Place(zone, room, member, rooms)
  }

  /**
   * The room's number across every zone
   */
  public get index(): number {
    return this.zone * this.rooms + this.room
  }

  /**
   * A name no other member has
   */
  public get name(): string {
    return `m${String(this.index)}x${String(this.member)}`
  }
}
