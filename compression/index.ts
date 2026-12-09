import { ByteBuf, CompressionCodec, EmbeddedChannel } from '@netifyjs/netify'

import { BinaryProtocol, Field, Packet } from '../../protocol/src/index.ts'

/**
 * One entity inside a world snapshot packet
 * @class
 */
class EntityState extends Packet.of({
  /**
   * Unique entity identifier
   */
  id: Field.uint32(),
  /**
   * Entity archetype name
   */
  kind: Field.string({
    /**
     * Maximum archetype name length
     */
    max: 32,
  }),
  /**
   * World X coordinate
   */
  x: Field.float32(),
  /**
   * World Y coordinate
   */
  y: Field.float32(),
  /**
   * World Z coordinate
   */
  z: Field.float32(),
  /**
   * Heading angle in degrees
   */
  yaw: Field.uint16(),
  /**
   * Current health points
   */
  health: Field.uint16(),
  /**
   * Maximum health points
   */
  maxHealth: Field.uint16(),
  /**
   * Active status bitmask
   */
  flags: Field.uint16(),
}) {}

/**
 * Realistic world snapshot carrying a list of entities
 * @class
 */
class WorldSnapshot extends Packet.of({
  /**
   * Simulation tick number
   */
  tick: Field.uint32(),
  /**
   * Active zone name
   */
  zone: Field.string({
    /**
     * Maximum zone name length
     */
    max: 64,
  }),
  /**
   * Entities visible in this tick
   */
  entities: Field.list<EntityState>(Field.packet<EntityState>(EntityState), {
    /**
     * Maximum entities per snapshot
     */
    max: 256,
  }),
}) {}

/**
 * Tiny 16-byte movement update packet
 * @class
 */
class MovePacket extends Packet.of({
  /**
   * Moving entity identifier
   */
  id: Field.uint32(),
  /**
   * World X coordinate
   */
  x: Field.float32(),
  /**
   * World Y coordinate
   */
  y: Field.float32(),
  /**
   * World Z coordinate
   */
  z: Field.float32(),
}) {}

/**
 * One measured row in a compression comparison table
 */
type BenchmarkRow = {
  /**
   * Workload description
   */
  readonly scenario: string

  /**
   * Variant label
   */
  readonly variant: string

  /**
   * Wire frame size in bytes
   */
  readonly wireBytes: number

  /**
   * Wire byte savings relative to the uncompressed baseline
   */
  readonly savingsPercent: number

  /**
   * Median round-trip operations per second
   */
  readonly operationsPerSecond: number
}

/**
 * One timed round-trip variant inside a paired group
 */
type TimedVariant = {
  /**
   * Variant label
   */
  readonly name: string

  /**
   * Wire frame size in bytes
   */
  readonly wireBytes: number

  /**
   * Executes one full encode and decode round-trip
   */
  readonly step: () => void
}

/**
 * Paired throughput and wire-size benchmarks for CompressionCodec and BinaryProtocol
 * @class
 */
class CompressionBenchmark {
  /**
   * Number of measured runs per paired group
   */
  private static readonly measuredRuns: number = 3

  /**
   * Runs both benchmark sections and prints their tables
   */
  public run(): void {
    const codecRows = this.runCodecSuite()
    const protocolRows = this.runProtocolSuite()

    console.log(
      `Compression benchmarks (Bun ${Bun.version}, median of ${String(CompressionBenchmark.measuredRuns)} paired runs)`,
    )
    console.log('')
    CompressionBenchmark.printSection(
      'CompressionCodec round-trip (minBytes: 256)',
      codecRows,
    )
    console.log('')
    CompressionBenchmark.printSection(
      'BinaryProtocol round-trip (threshold: 512)',
      protocolRows,
    )
  }

  /**
   * Benchmarks raw, Zstd and Gzip over CompressionCodec for 2 KiB and 64-byte payloads
   */
  private runCodecSuite(): BenchmarkRow[] {
    const gameState = CompressionBenchmark.buildJsonState()
    const heartbeat = CompressionBenchmark.buildSmallJson()

    const largeRows = this.measureCodecPayload(
      `2 KiB JSON (${String(gameState.byteLength)} B)`,
      gameState,
      2_000,
      15_000,
    )
    const smallRows = this.measureCodecPayload(
      `64 B JSON (${String(heartbeat.byteLength)} B)`,
      heartbeat,
      10_000,
      100_000,
    )

    return [...largeRows, ...smallRows]
  }

  /**
   * Runs paired raw, Zstd and Gzip channels on one payload
   * @param scenario label for the payload
   * @param payload uncompressed bytes
   * @param warmupIterations warm-up iteration count
   * @param measuredIterations measured iteration count per run
   */
  private measureCodecPayload(
    scenario: string,
    payload: Uint8Array,
    warmupIterations: number,
    measuredIterations: number,
  ): BenchmarkRow[] {
    const raw = CompressionBenchmark.codecVariant('raw', payload, null)
    const zstd = CompressionBenchmark.codecVariant(
      'zstd',
      payload,
      new CompressionCodec({
        /**
         * Zstd algorithm
         */
        algorithm: 'zstd',
        /**
         * Threshold in bytes
         */
        minBytes: 256,
      }),
    )
    const gzip = CompressionBenchmark.codecVariant(
      'gzip',
      payload,
      new CompressionCodec({
        /**
         * Gzip algorithm
         */
        algorithm: 'gzip',
        /**
         * Threshold in bytes
         */
        minBytes: 256,
      }),
    )

    return CompressionBenchmark.runPairedGroup(
      scenario,
      [raw, zstd, gzip],
      raw.wireBytes,
      warmupIterations,
      measuredIterations,
    )
  }

  /**
   * Builds an embedded channel variant and probes its exact wire length
   * @param name variant label
   * @param payload uncompressed payload bytes
   * @param codec compression handler, or null for raw
   */
  private static codecVariant(
    name: string,
    payload: Uint8Array,
    codec: CompressionCodec | null,
  ): TimedVariant {
    const channel =
      codec === null ? EmbeddedChannel.of() : EmbeddedChannel.of(codec)

    channel.writeOutbound(ByteBuf.wrap(payload))
    const probeWire = channel.readOutbound()
    if (probeWire === null) throw new Error('Codec did not emit wire bytes')

    channel.writeInbound(ByteBuf.wrap(probeWire))
    const probeRestored = channel.readInbound<ByteBuf>()
    if (
      probeRestored === null ||
      probeRestored.readableBytes !== payload.byteLength
    ) {
      throw new Error('Codec round-trip did not restore payload')
    }

    return {
      name,
      wireBytes: probeWire.byteLength,
      step: (): void => {
        channel.writeOutbound(ByteBuf.wrap(payload))
        const wire = channel.readOutbound()
        if (wire === null) throw new Error('Codec did not emit wire bytes')

        channel.writeInbound(ByteBuf.wrap(wire))
        const restored = channel.readInbound<ByteBuf>()
        if (restored === null) {
          throw new Error('Codec round-trip did not restore payload')
        }
      },
    }
  }

  /**
   * Benchmarks uncompressed and threshold-compressed BinaryProtocol round-trips
   */
  private runProtocolSuite(): BenchmarkRow[] {
    const uncompressed = BinaryProtocol.of({
      /**
       * Two byte frame length
       */
      length: 2,
      /**
       * One byte opcode
       */
      opcode: 1,
    })
      .add<MovePacket>(1, MovePacket)
      .add<WorldSnapshot>(2, WorldSnapshot)

    const compressed = BinaryProtocol.of({
      /**
       * Two byte frame length
       */
      length: 2,
      /**
       * One byte opcode
       */
      opcode: 1,
      /**
       * Threshold Zstd compression
       */
      compression: {
        /**
         * Compress payloads of at least 512 bytes
         */
        threshold: 512,
      },
    })
      .add<MovePacket>(1, MovePacket)
      .add<WorldSnapshot>(2, WorldSnapshot)

    const snapshot = CompressionBenchmark.buildWorldSnapshot()
    const move = MovePacket.of({
      id: 42,
      x: 128.5,
      y: 14.25,
      z: -64.75,
    })

    const snapshotPlain = CompressionBenchmark.protocolVariant(
      'uncompressed',
      uncompressed,
      snapshot,
      null,
    )
    const snapshotCompressed = CompressionBenchmark.protocolVariant(
      'zstd (threshold 512)',
      compressed,
      snapshot,
      1,
    )

    const movePlain = CompressionBenchmark.protocolVariant(
      'uncompressed',
      uncompressed,
      move,
      null,
    )
    const moveCompressed = CompressionBenchmark.protocolVariant(
      'zstd (threshold 512)',
      compressed,
      move,
      0,
    )

    const snapshotRows = CompressionBenchmark.runPairedGroup(
      `WorldSnapshot (${String(snapshot.entities.length)} entities)`,
      [snapshotPlain, snapshotCompressed],
      snapshotPlain.wireBytes,
      2_000,
      15_000,
    )
    const moveRows = CompressionBenchmark.runPairedGroup(
      'MovePacket (16 B body)',
      [movePlain, moveCompressed],
      movePlain.wireBytes,
      20_000,
      200_000,
    )

    return [...snapshotRows, ...moveRows]
  }

  /**
   * Builds a BinaryProtocol encode and decode variant and verifies its compression flag
   * @param name variant label
   * @param protocol protocol instance under test
   * @param packet packet instance to round-trip
   * @param expectedFlag expected leading compression flag byte, or null
   */
  private static protocolVariant(
    name: string,
    protocol: BinaryProtocol,
    packet: object,
    expectedFlag: number | null,
  ): TimedVariant {
    const wire = protocol.encode(packet)
    if (wire === null) throw new Error('Packet did not encode')

    if (expectedFlag !== null && wire[2] !== expectedFlag) {
      throw new Error('Compression flag does not match expectation')
    }

    const decoded = protocol.decode(ByteBuf.wrap(wire))
    if (decoded === null) throw new Error('Packet did not decode')

    return {
      name,
      wireBytes: wire.byteLength,
      step: (): void => {
        const encoded = protocol.encode(packet)
        if (encoded === null) throw new Error('Packet did not encode')

        const restored = protocol.decode(ByteBuf.wrap(encoded))
        if (restored === null) throw new Error('Packet did not decode')
      },
    }
  }

  /**
   * Runs warm-up and paired median measurements across variants
   * @param scenario workload label
   * @param variants paired variants to compare
   * @param baselineBytes uncompressed wire byte count
   * @param warmupIterations warm-up iteration count
   * @param measuredIterations measured iteration count per run
   */
  private static runPairedGroup(
    scenario: string,
    variants: readonly TimedVariant[],
    baselineBytes: number,
    warmupIterations: number,
    measuredIterations: number,
  ): BenchmarkRow[] {
    for (const variant of variants) {
      for (let index = 0; index < warmupIterations; index += 1) {
        variant.step()
      }
    }

    const series: number[][] = variants.map((): number[] => [])

    for (let run = 0; run < CompressionBenchmark.measuredRuns; run += 1) {
      variants.forEach((variant: TimedVariant, index: number): void => {
        const started = Bun.nanoseconds()

        for (let count = 0; count < measuredIterations; count += 1) {
          variant.step()
        }

        const seconds = (Bun.nanoseconds() - started) / 1e9
        const bucket = series[index]
        if (bucket !== undefined) bucket.push(measuredIterations / seconds)
      })
    }

    return variants.map((variant: TimedVariant, index: number): BenchmarkRow => {
      const rates = series[index] ?? []
      const savingsPercent =
        ((baselineBytes - variant.wireBytes) / baselineBytes) * 100

      return {
        scenario,
        variant: variant.name,
        wireBytes: variant.wireBytes,
        savingsPercent,
        operationsPerSecond: CompressionBenchmark.median(rates),
      }
    })
  }

  /**
   * Builds a realistic ~2 KiB UTF-8 JSON game-state snapshot
   */
  private static buildJsonState(): Uint8Array {
    const archetypes = ['guardian', 'sentinel', 'ranger', 'alchemist']
    const entities = Array.from<unknown, Record<string, unknown>>(
      { length: 18 },
      (_unused: unknown, index: number): Record<string, unknown> => ({
        id: 1000 + index,
        name: `player_${String(1000 + index)}`,
        role: archetypes[index % archetypes.length] ?? 'guardian',
        x: Number((120 + index * 2.5).toFixed(2)),
        y: 12.5,
        z: Number((-45 + (index % 5) * 3.25).toFixed(2)),
        health: 100,
        mana: 80,
        flags: 0,
      }),
    )

    return new TextEncoder().encode(
      JSON.stringify({
        tick: 94821,
        zone: 'citadel_courtyard_north',
        weather: 'clear',
        entities,
      }),
    )
  }

  /**
   * Builds a 64-byte UTF-8 JSON heartbeat below the compression threshold
   */
  private static buildSmallJson(): Uint8Array {
    const text =
      '{"type":"move","id":42,"x":128.50,"y":14.25,"z":-64.75,"seq":99}'
    const encoded = new TextEncoder().encode(text)
    if (encoded.byteLength !== 64) {
      throw new Error('Small JSON payload is not 64 bytes')
    }

    return encoded
  }

  /**
   * Builds a realistic world-snapshot packet with 80 entities
   */
  private static buildWorldSnapshot(): WorldSnapshot {
    const archetypes = ['guardian', 'sentinel', 'ranger', 'alchemist']
    const entities = Array.from<unknown, EntityState>(
      { length: 80 },
      (_unused: unknown, index: number): EntityState =>
        EntityState.of({
          id: 1000 + index,
          kind: archetypes[index % archetypes.length] ?? 'guardian',
          x: 120 + index * 1.5,
          y: 12.5,
          z: -45 + (index % 8) * 2.25,
          yaw: (index * 15) % 360,
          health: 100,
          maxHealth: 100,
          flags: 0,
        }),
    )

    return WorldSnapshot.of({
      tick: 94821,
      zone: 'citadel_courtyard_north',
      entities,
    })
  }

  /**
   * Returns the median of a non-empty list of numbers
   * @param values recorded rates
   */
  private static median(values: readonly number[]): number {
    const sorted = [...values].sort(
      (left: number, right: number): number => left - right,
    )
    const middle = sorted[Math.floor(sorted.length / 2)]
    if (middle === undefined) throw new Error('Values list is empty')

    return middle
  }

  /**
   * Prints one formatted benchmark table
   * @param heading section title
   * @param rows benchmark rows to print
   */
  private static printSection(
    heading: string,
    rows: readonly BenchmarkRow[],
  ): void {
    const scenarioWidth = Math.max(
      'Scenario'.length,
      ...rows.map((row: BenchmarkRow): number => row.scenario.length),
    )
    const variantWidth = Math.max(
      'Variant'.length,
      ...rows.map((row: BenchmarkRow): number => row.variant.length),
    )

    console.log(heading)
    console.log(
      `${'Scenario'.padEnd(scenarioWidth)}  ${'Variant'.padEnd(variantWidth)}  ${'Wire B'.padStart(8)}  ${'Saved'.padStart(8)}  ${'ops/s'.padStart(12)}`,
    )

    for (const row of rows) {
      const saved = `${row.savingsPercent.toFixed(1)}%`
      const throughput = Math.round(row.operationsPerSecond).toLocaleString(
        'en-GB',
      )

      console.log(
        `${row.scenario.padEnd(scenarioWidth)}  ${row.variant.padEnd(variantWidth)}  ${String(row.wireBytes).padStart(8)}  ${saved.padStart(8)}  ${throughput.padStart(12)}`,
      )
    }
  }
}

new CompressionBenchmark().run()
