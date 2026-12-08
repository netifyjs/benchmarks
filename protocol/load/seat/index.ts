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
   * @param channel the member's connection
   * @param request the request it repeats, as it goes on the wire
   */
  private constructor(channel: Channel, request: Uint8Array) {
    this.channel = channel
    this.request = request
  }

  /**
   * A member that writes its request as bytes
   * @param channel the member's connection
   * @param request the request it repeats, as it goes on the wire
   */
  public static of(channel: Channel, request: Uint8Array): Seat {
    return new Seat(channel, request)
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
