/**
 * What a load process is asked to do
 */
export type Workload = 'chat' | 'echo'

/**
 * How the server is spread over cores
 */
export type Layout = 'process' | 'cluster' | 'gateway' | 'cores' | 'routed'

/**
 * What the chat filter of a run has to deal with
 */
export type Words = 'none' | 'clean' | 'listed'

/**
 * The shape of one run, shared by the server and the load processes
 * @class
 */
export class Scenario {
  /**
   * Chat line every member sends
   */
  public static readonly TEXT: string = 'the quick brown fox jumps over 13'

  /**
   * A chat line of the same length with an unwanted word in it
   */
  public static readonly FOUL: string = 'the quick brown zonk jumps over 1'

  /**
   * Words the chat filter looks for
   */
  public static readonly UNWANTED: readonly string[] = [
    'zonk',
    'blarg',
    'frell',
    'smeg',
    'gorram',
    'frak',
    'dren',
    'shazbot',
    'grife',
    'nerf',
    'poodoo',
    'sprock',
    'zark',
    'belgium',
    'feldercarb',
    'tanj',
    'bleem',
    'fnord',
    'glork',
    'hezmana',
    'jabber',
    'kriff',
    'mivonks',
    'narf',
    'quiznak',
    'rutting',
    'skrog',
    'throck',
    'vork',
    'yotz',
  ]

  /**
   * Workers a cluster runs
   */
  public static readonly WORKERS: number = 4

  /**
   * Ports between one worker's listeners and the next
   */
  public static readonly STRIDE: number = 4

  /**
   * Zones, each placed on one worker
   */
  public readonly zones: number

  /**
   * Rooms in each zone
   */
  public readonly rooms: number

  /**
   * Members in each room
   */
  public readonly members: number

  /**
   * Requests each member keeps in flight
   */
  public readonly depth: number

  /**
   * How the server is spread over cores
   */
  public readonly layout: Layout

  /**
   * @param zones zones, each placed on one worker
   * @param rooms rooms in each zone
   * @param members members in each room
   * @param depth requests each member keeps in flight
   * @param layout how the server is spread over cores
   */
  private constructor(
    zones: number,
    rooms: number,
    members: number,
    depth: number,
    layout: Layout,
  ) {
    this.zones = zones
    this.rooms = rooms
    this.members = members
    this.depth = depth
    this.layout = layout
  }

  /**
   * A run with these sizes
   * @param zones zones, each placed on one worker
   * @param rooms rooms in each zone
   * @param members members in each room
   * @param depth requests each member keeps in flight
   * @param layout how the server is spread over cores
   */
  public static of(
    zones: number,
    rooms: number,
    members: number,
    depth: number,
    layout: Layout,
  ): Scenario {
    return new Scenario(zones, rooms, members, depth, layout)
  }

  /**
   * The run a parent process described
   */
  public static inherited(): Scenario {
    const layout = Bun.env['BENCH_LAYOUT']

    return new Scenario(
      Number(Bun.env['BENCH_ZONES'] ?? 1),
      Number(Bun.env['BENCH_ROOMS'] ?? 10),
      Number(Bun.env['BENCH_MEMBERS'] ?? 20),
      Number(Bun.env['BENCH_DEPTH'] ?? 4),
      Scenario.layoutOf(layout),
    )
  }

  /**
   * The layout a name stands for, one process for anything unknown
   * @param name what a variant or variable called it
   */
  public static layoutOf(name: string | undefined): Layout {
    return name === 'cluster' ||
      name === 'gateway' ||
      name === 'cores' ||
      name === 'routed'
      ? name
      : 'process'
  }

  /**
   * Where a worker listens, its own port when clients are routed to it
   * @param port where the first worker listens
   * @param shard the worker, or null outside a cluster
   */
  public listenPort(port: number, shard: number | null): number {
    return this.layout === 'routed' && shard !== null
      ? port + shard * Scenario.STRIDE
      : port
  }

  /**
   * Where a member of a zone connects, its zone's worker when clients are routed
   * @param port where the first worker listens
   * @param zone which zone, counted from zero
   */
  public portOf(port: number, zone: number): number {
    return this.layout === 'routed'
      ? port + (zone % Scenario.WORKERS) * Scenario.STRIDE
      : port
  }

  /**
   * Variables that describe the run to a child process
   */
  public environment(): Record<string, string> {
    return {
      BENCH_ZONES: String(this.zones),
      BENCH_ROOMS: String(this.rooms),
      BENCH_MEMBERS: String(this.members),
      BENCH_DEPTH: String(this.depth),
      BENCH_LAYOUT: this.layout,
    }
  }

  /**
   * What the chat filter of this run has to deal with
   */
  public static words(): Words {
    const words = Bun.env['BENCH_WORDS']

    return words === 'clean' || words === 'listed' ? words : 'none'
  }

  /**
   * The chat line members send in this run
   */
  public static line(): string {
    const line = Scenario.words() === 'listed' ? Scenario.FOUL : Scenario.TEXT
    const size = Number(Bun.env['BENCH_BYTES'] ?? line.length)

    return line.repeat(Math.ceil(size / line.length)).slice(0, size)
  }

  /**
   * Name of a zone
   * @param zone which zone, counted from zero
   */
  public static zone(zone: number): string {
    return `zone${String(zone)}`
  }

  /**
   * Name of a room
   * @param room which room of its zone, counted from zero
   */
  public static room(room: number): string {
    return `room${String(room)}`
  }
}
