import { resolve } from 'node:path'

import type { LoadResult } from '../../load/index.ts'

/**
 * One server in the running
 */
export type Contender = {
  /**
   * What it's called in the table
   */
  readonly name: string

  /**
   * Which echo server it runs
   */
  readonly variant: 'raw' | 'framed'

  /**
   * Netify checkout it uses, or null
   */
  readonly netify: string | null
}

/**
 * Runs servers in turns, so they all get the same machine
 * @class
 */
export class Contest {
  /**
   * Processes sending load at once
   */
  private static readonly loads: number = 3

  /**
   * Servers taking part
   */
  private readonly contenders: readonly Contender[]

  /**
   * Messages a second for each server, one entry a round
   */
  private readonly scores: Map<Contender, number[]>

  /**
   * @param contenders servers taking part
   */
  public constructor(contenders: readonly Contender[]) {
    this.contenders = contenders
    this.scores = new Map<Contender, number[]>(
      contenders.map((contender: Contender): [Contender, number[]] => [
        contender,
        [],
      ]),
    )
  }

  /**
   * Gives every server a number of turns
   * @param rounds how many each
   */
  public async run(rounds: number): Promise<void> {
    for (let round = 0; round < rounds; round++) {
      const order =
        round % 2 === 0 ? this.contenders : this.contenders.toReversed()
      for (const contender of order) {
        const score = await this.turn(contender)
        this.scores.get(contender)?.push(score)
      }
    }
  }

  /**
   * Typical messages a second for one server
   * @param contender which one
   */
  public score(contender: Contender): number {
    return Contest.median(this.scores.get(contender) ?? [])
  }

  /**
   * How one server does against another in the same rounds, 1 for level
   * @param contender the one being judged
   * @param rival what it's held against
   */
  public ratio(contender: Contender, rival: Contender): number {
    const others = this.scores.get(rival) ?? []
    return Contest.median(
      (this.scores.get(contender) ?? []).map(
        (score: number, round: number): number =>
          score / (others[round] ?? Number.NaN),
      ),
    )
  }

  /**
   * Starts a server, loads it and stops it
   * @param contender which one
   */
  private async turn(contender: Contender): Promise<number> {
    const folder = resolve(import.meta.dir, '../..')
    const server = Bun.spawn({
      cmd: [
        process.execPath,
        '--preload',
        `${folder}/protocol/pin/index.ts`,
        `${folder}/server/index.ts`,
        contender.variant,
      ],
      env: { ...Bun.env, BENCH_NETIFY: contender.netify ?? '' },
      stdout: 'pipe',
      stderr: 'inherit',
    })

    try {
      const { value } = await server.stdout.getReader().read()
      const port = /ready (\d+)/.exec(new TextDecoder().decode(value))?.[1]
      if (port === undefined) throw new Error('Server did not start')

      const results = await Promise.all(
        Array.from(
          { length: Contest.loads },
          (): Promise<LoadResult> => Contest.load(folder, port),
        ),
      )
      return results.reduce(
        (sum: number, result: LoadResult): number =>
          sum + result.messagesPerSecond,
        0,
      )
    } finally {
      server.kill()
      await server.exited
    }
  }

  /**
   * Sends load from a process of its own
   * @param folder where the benchmarks live
   * @param port the server's port
   */
  private static async load(folder: string, port: string): Promise<LoadResult> {
    const child = Bun.spawn({
      cmd: [
        process.execPath,
        `${folder}/load/run.ts`,
        port,
        '32',
        '1500',
        '700',
      ],
      stdout: 'pipe',
      stderr: 'inherit',
    })

    return (await new Response(child.stdout).json()) as LoadResult
  }

  /**
   * Middle value
   * @param values any numbers
   */
  private static median(values: readonly number[]): number {
    const sorted = values.toSorted(
      (first: number, second: number): number => first - second,
    )
    const middle = Math.floor(sorted.length / 2)
    const upper = sorted[middle] ?? Number.NaN
    if (sorted.length % 2 === 1) return upper

    return (upper + (sorted[middle - 1] ?? Number.NaN)) / 2
  }
}
