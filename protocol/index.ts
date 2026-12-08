import { readFile, readdir } from 'node:fs/promises'
import { resolve } from 'node:path'

import { type Layout, Scenario, type Workload } from './scenario/index.ts'

/**
 * A child process whose output is read a line at a time
 * @class
 */
class Child {
  /**
   * The process itself
   */
  private readonly process: Bun.Subprocess<'pipe', 'pipe', 'inherit'>

  /**
   * Reads what the process prints
   */
  private readonly chunks: AsyncIterator<Uint8Array>

  /**
   * Turns its output into text
   */
  private readonly decoder: TextDecoder

  /**
   * Printed text that hasn't ended in a new line yet
   */
  private text: string

  /**
   * Whole lines nobody asked for yet
   */
  private readonly lines: string[]

  /**
   * @param command what to run
   * @param environment variables added to this process's own
   */
  public constructor(
    command: readonly string[],
    environment: Record<string, string>,
  ) {
    this.process = Bun.spawn({
      cmd: [...command],
      env: { ...Bun.env, ...environment },
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    })
    this.chunks = this.process.stdout.values()
    this.decoder = new TextDecoder()
    this.text = ''
    this.lines = []
  }

  /**
   * The next line the process prints
   */
  public async line(): Promise<string> {
    for (;;) {
      const ready = this.lines.shift()
      if (ready !== undefined) return ready

      const { value, done } = await this.chunks.next()
      if (done === true) throw new Error('Process ended early')

      const parts = (this.text + this.decoder.decode(value)).split('\n')
      this.text = parts.pop() ?? ''
      this.lines.push(...parts)
    }
  }

  /**
   * Waits for one exact line
   * @param wanted the line to wait for
   */
  public async until(wanted: string): Promise<void> {
    while ((await this.line()) !== wanted);
  }

  /**
   * Types a line into the process
   * @param line what to type
   */
  public tell(line: string): void {
    void this.process.stdin.write(`${line}\n`)
    void this.process.stdin.flush()
  }

  /**
   * Processor time the process has used so far in ms
   */
  public busy(): Promise<number> {
    return Child.spent(this.process.pid)
  }

  /**
   * Processor time a process and everything under it has used so far in ms
   * @param pid the process
   */
  private static async spent(pid: number): Promise<number> {
    const folder = `/proc/${String(pid)}`
    const stat = await readFile(`${folder}/stat`, 'utf8')
    const fields = stat.slice(stat.lastIndexOf(')') + 2).split(' ')
    let total = (Number(fields[11]) + Number(fields[12])) * 10
    for (const task of await readdir(`${folder}/task`)) {
      const children = await readFile(
        `${folder}/task/${task}/children`,
        'utf8',
      )

      for (const child of children.split(' ')) {
        if (child.length > 0) total += await Child.spent(Number(child))
      }
    }

    return total
  }

  /**
   * Asks the process to stop and waits for it
   */
  public async stop(): Promise<void> {
    this.process.kill()
    await this.process.exited
  }
}

/**
 * One report from a load process
 * @class
 */
class Reading {
  /**
   * Deliveries counted so far
   */
  public readonly frames: number

  /**
   * The load's clock in ms
   */
  public readonly clock: number

  /**
   * Processor time it has used in ms
   */
  public readonly busy: number

  /**
   * @param frames deliveries counted so far
   * @param clock the load's clock in ms
   * @param busy processor time it has used in ms
   */
  private constructor(frames: number, clock: number, busy: number) {
    this.frames = frames
    this.clock = clock
    this.busy = busy
  }

  /**
   * Asks a load process how far it has got
   * @param load the process to ask
   */
  public static async of(load: Child): Promise<Reading> {
    load.tell('report')

    const [frames = '0', clock = '0', busy = '0'] = (await load.line()).split(
      ' ',
    )
    return new Reading(Number(frames), Number(clock), Number(busy))
  }
}

/**
 * What one run measured
 * @class
 */
class Outcome {
  /**
   * Deliveries a second across every load process
   */
  public readonly rate: number

  /**
   * Share of a core the busiest load process used
   */
  public readonly busiest: number

  /**
   * Share of a core the server's first process used
   */
  public readonly server: number

  /**
   * Cores every load process used together
   */
  public readonly loads: number

  /**
   * @param rate deliveries a second across every load process
   * @param busiest share of a core the busiest load process used
   * @param loads cores every load process used together
   * @param server cores the server's processes used
   */
  private constructor(
    rate: number,
    busiest: number,
    loads: number,
    server: number,
  ) {
    this.loads = loads
    this.rate = rate
    this.busiest = busiest
    this.server = server
  }

  /**
   * Works a run out from readings taken before and after it
   * @param before one reading per load process
   * @param after the same processes later
   * @param server processor ms the server used in between
   */
  public static between(
    before: readonly Reading[],
    after: readonly Reading[],
    server: number,
  ): Outcome {
    let rate = 0
    let busiest = 0
    let loads = 0
    let longest = 1
    for (const [index, start] of before.entries()) {
      const end = after[index] ?? start
      const elapsed = end.clock - start.clock

      rate += ((end.frames - start.frames) * 1000) / elapsed
      busiest = Math.max(busiest, (end.busy - start.busy) / elapsed)
      loads += (end.busy - start.busy) / elapsed
      longest = Math.max(longest, elapsed)
    }

    return new Outcome(rate, busiest, loads, server / longest)
  }
}

/**
 * One row of the results: a server, how it's laid out and which checkout it runs
 * @class
 */
class Variant {
  /**
   * What the row is called
   */
  public readonly label: string

  /**
   * What the load processes speak
   */
  public readonly client: string

  /**
   * Which server runs
   */
  public readonly server: string

  /**
   * How the server is spread over cores
   */
  public readonly layout: Layout

  /**
   * Checkout of the protocol package the server loads, or null
   */
  public readonly checkout: string | null

  /**
   * Every run's result so far
   */
  public readonly outcomes: Outcome[]

  /**
   * @param label what the row is called
   * @param client what the load processes speak
   * @param layout how the server is spread over cores
   * @param checkout checkout the server loads, or null
   */
  private constructor(
    label: string,
    client: string,
    layout: Layout,
    checkout: string | null,
  ) {
    this.label = label
    this.client = client
    this.server = client.split('-')[0] ?? client
    this.layout = layout
    this.checkout = checkout
    this.outcomes = []
  }

  /**
   * The rows a name asks for, one more per protocol if there's a second checkout
   * @param name a client, with a layout after a slash if it isn't one process
   * @param against a second checkout to run the protocols from, or null
   */
  public static parse(name: string, against: string | null): Variant[] {
    const [client = 'bare', spread = 'process'] = name.split('/')
    const layout: Layout = Scenario.layoutOf(spread)
    const shared = layout === 'cluster' || layout === 'gateway'
    const packets = [
      'binary',
      'json',
      'xml',
      'msgpack',
      'rawjson',
      'rawxml',
      'rawmsgpack',
    ]
    if ((client.startsWith('kit') || packets.includes(client)) && shared) {
      throw new Error('Packet servers only run in one process or routed')
    }

    const row = new Variant(name, client, layout, null)
    const pinned = Bun.env['BENCH_NETIFY'] !== undefined
    if (against === null || (client.startsWith('bare') && !pinned)) return [row]

    return [row, new Variant(`${name}@against`, client, layout, against)]
  }

  /**
   * The middle run's rate
   */
  public get median(): number {
    const rates = this.rates

    return rates[Math.floor(rates.length / 2)] ?? 0
  }

  /**
   * Every run's rate, slowest first
   */
  public get rates(): number[] {
    return this.outcomes
      .map((outcome: Outcome): number => outcome.rate)
      .sort((first: number, second: number): number => first - second)
  }

  /**
   * Whether this row is plain Netify
   */
  public get bare(): boolean {
    return this.client.startsWith('bare')
  }

  /**
   * Whether the load talks to this row in datagrams
   */
  public get datagrams(): boolean {
    return this.client === 'bare-udp'
  }
}

/**
 * Runs each variant in turn, round after round, and prints the medians
 * @class
 */
class Bench {
  /**
   * Ms a run warms up before it's counted
   */
  private static readonly WARMUP: number = Number(
    Bun.env['BENCH_WARMUP'] ?? 2000,
  )

  /**
   * Ms a run is counted for
   */
  private static readonly DURATION: number = Number(
    Bun.env['BENCH_DURATION'] ?? 5000,
  )

  /**
   * Load processes per run
   */
  private static readonly LOADS: number = Number(Bun.env['BENCH_LOADS'] ?? 4)

  /**
   * What the members send
   */
  private readonly workload: Workload

  /**
   * Sizes of every run
   */
  private readonly scenario: Scenario

  /**
   * Next port to try
   */
  private port: number

  /**
   * @param workload what the members send
   * @param scenario sizes of every run
   */
  public constructor(workload: Workload, scenario: Scenario) {
    this.workload = workload
    this.scenario = scenario
    this.port = 22_000 + Math.floor(Math.random() * 900) * 10
  }

  /**
   * Runs every variant once per round and prints the table
   * @param variants the rows
   * @param rounds how many times each one runs
   */
  public async run(variants: readonly Variant[], rounds: number): Promise<void> {
    for (let round = 0; round < rounds; round++) {
      for (const variant of variants) {
        const outcome = await this.measure(variant)

        variant.outcomes.push(outcome)
        console.error(
          `round ${String(round + 1)} ${variant.label} ${Bench.thousands(outcome.rate)} load ${(outcome.busiest * 100).toFixed(0)}% loads ${(outcome.loads * 100).toFixed(0)}% server ${(outcome.server * 100).toFixed(0)}%`,
        )
      }
    }

    this.print(variants)
  }

  /**
   * One run of one variant
   * @param variant which server and how it's laid out
   */
  private async measure(variant: Variant): Promise<Outcome> {
    this.port += 10

    const port = String(this.port)
    const shape = {
      ...Scenario.of(
        this.scenario.zones,
        this.scenario.rooms,
        this.scenario.members,
        this.scenario.depth,
        variant.layout,
      ).environment(),
      BENCH_NETIFY: '',
      BUN_OPTIONS: Bun.env['BUN_OPTIONS'] ?? '',
    }
    const environment =
      variant.checkout === null
        ? shape
        : {
            ...shape,
            BENCH_PROTOCOL: resolve(variant.checkout),
            ...(Bun.env['BENCH_NETIFY'] === undefined
              ? {}
              : {
                  BENCH_NETIFY: resolve(Bun.env['BENCH_NETIFY']),
                  BUN_OPTIONS: `--preload=${import.meta.dir}/pin/index.ts`,
                }),
          }
    const profile = Bun.env['BENCH_PROFILE']
    const server = new Child(
      variant.layout === 'process'
        ? [
            'bun',
            ...(profile === undefined
              ? []
              : [
                  '--cpu-prof-md',
                  `--cpu-prof-dir=${profile}/${variant.label.replaceAll('/', '-')}`,
                ]),
            `${import.meta.dir}/server/index.ts`,
            variant.server,
            port,
          ]
        : ['bun', `${import.meta.dir}/cluster/index.ts`, variant.server, port],
      environment,
    )
    await server.until('ready')

    const loads = Array.from(
      { length: Bench.LOADS },
      (_: unknown, share: number): Child =>
        new Child(
          [
            'bun',
            `${import.meta.dir}/load/index.ts`,
            variant.client,
            this.workload,
            port,
            String(share),
            String(Bench.LOADS),
          ],
          shape,
        ),
    )

    try {
      return await this.count(server, loads, variant.layout === 'process')
    } finally {
      await Promise.all(loads.map((load: Child): Promise<void> => load.stop()))
      await server.stop()
    }
  }

  /**
   * Processor time a server has used so far in ms
   * @param server the server under test
   * @param single whether it's one process that reports its own time
   */
  private static async spent(server: Child, single: boolean): Promise<number> {
    return single ? (await Reading.of(server)).busy : server.busy()
  }

  /**
   * Starts the members sending and counts what a settled server delivers
   * @param server the server under test
   * @param loads the processes holding the members
   * @param single whether the server is one process that reports its own time
   */
  private async count(
    server: Child,
    loads: readonly Child[],
    single: boolean,
  ): Promise<Outcome> {
    await Promise.all(
      loads.map((load: Child): Promise<void> => load.until('connected')),
    )

    for (const load of loads) load.tell('go')
    await Bun.sleep(Bench.WARMUP)
    const idle = await Bench.spent(server, single)
    const before = await Promise.all(
      loads.map((load: Child): Promise<Reading> => Reading.of(load)),
    )
    await Bun.sleep(Bench.DURATION)
    const after = await Promise.all(
      loads.map((load: Child): Promise<Reading> => Reading.of(load)),
    )
    const worked = (await Bench.spent(server, single)) - idle

    return Outcome.between(before, after, worked)
  }

  /**
   * Prints each row's median, its spread and how it compares to plain Netify
   * @param variants the rows
   */
  private print(variants: readonly Variant[]): void {
    const { zones, rooms, members, depth } = this.scenario

    console.log(
      `${this.workload}: ${String(zones)} zones of ${String(rooms)} rooms, ${String(members)} members a room, ${String(depth)} in flight each, ${String(Bench.LOADS)} load processes, deliveries a second`,
    )
    for (const variant of variants) {
      const rates = variant.rates
      const baseline = variants.find(
        (other: Variant): boolean =>
          other.bare &&
          other.layout === variant.layout &&
          other.datagrams === variant.datagrams &&
          (variant.datagrams || other.client !== 'bare-others'),
      )
      const against =
        baseline ??
        variants.find(
          (other: Variant): boolean =>
            other.bare &&
            other.layout === variant.layout &&
            other.datagrams === variant.datagrams,
        )
      const share =
        against === undefined
          ? ''
          : `${((variant.median / against.median) * 100).toFixed(1)}%`

      console.log(
        [
          variant.label.padEnd(24),
          Math.round(variant.median).toLocaleString('en-GB').padStart(12),
          share.padStart(8),
          `  ${Bench.thousands(rates[0] ?? 0)} to ${Bench.thousands(rates.at(-1) ?? 0)}`,
          `  [${rates.map(Bench.thousands).join(' ')}]`,
        ].join(''),
      )
    }
  }

  /**
   * A rate in thousands
   * @param rate deliveries a second
   */
  private static thousands(this: void, rate: number): string {
    return `${String(Math.round(rate / 1000))}k`
  }
}

const workload = Bun.argv[2] ?? 'chat'
const names = (
  Bun.argv[3] ??
  (workload === 'echo'
    ? 'bare'
    : workload === 'scale'
      ? 'bare,bare/cluster,bare/gateway'
      : 'bare,bare-others')
).split(',')
const against = Bun.env['BENCH_AGAINST'] ?? null

await new Bench(
  workload === 'echo' ? 'echo' : 'chat',
  Scenario.of(
    Number(Bun.env['BENCH_ZONES'] ?? (workload === 'scale' ? 4 : 1)),
    Number(Bun.env['BENCH_ROOMS'] ?? (workload === 'scale' ? 5 : 10)),
    Number(Bun.env['BENCH_MEMBERS'] ?? 20),
    Number(Bun.env['BENCH_DEPTH'] ?? 4),
    'process',
  ),
).run(
  names.flatMap((name: string): Variant[] => Variant.parse(name, against)),
  Number(Bun.argv[4] ?? 5),
)
process.exit(0)
