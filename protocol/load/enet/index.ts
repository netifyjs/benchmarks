import type { Armed, Gauge, Tally } from '../meter/index.ts'

/**
 * Takes the next answer during setup
 */
type Waiter = (payload: Uint8Array) => void

/**
 * A Photon ENet connection written by hand on a UDP socket
 * @class
 */
export class EnetWire implements Gauge, Armed {
  /**
   * Largest datagram sent
   */
  private static readonly LIMIT: number = 1200

  /**
   * Most commands put in one datagram
   */
  private static readonly BATCH: number = 64

  /**
   * Bytes in front of a datagram's commands, and in front of a command's body
   */
  private static readonly HEAD: number = 12

  /**
   * Milliseconds without an ack before everything unacked goes again
   */
  private static readonly PATIENCE: number = 200

  /**
   * Every open connection, for the resend sweep
   */
  private static readonly wires: EnetWire[] = []

  /**
   * Deliveries seen while sizing
   */
  public seen: number

  /**
   * The socket, or null
   */
  private socket: Bun.udp.ConnectedSocket<'buffer'> | null

  /**
   * The datagram being filled
   */
  private readonly out: Uint8Array

  /**
   * Writes numbers into the datagram being filled
   */
  private readonly view: DataView

  /**
   * Where the next command goes
   */
  private at: number

  /**
   * Commands in the datagram being filled
   */
  private count: number

  /**
   * Id the server gave this end
   */
  private peer: number

  /**
   * Random number that names the connection
   */
  private readonly challenge: number

  /**
   * Sequence number of the last reliable command sent
   */
  private sent: number

  /**
   * Next reliable sequence number due on each channel
   */
  private readonly expected: number[]

  /**
   * Reliable payloads the server hasn't acked, by sequence number
   */
  private readonly pending: Map<number, Uint8Array>

  /**
   * Commands that came ahead of their turn
   */
  private readonly early: Map<number, Uint8Array>

  /**
   * Answers awaited during setup
   */
  private readonly waiters: Waiter[]

  /**
   * A message arriving in pieces, or null
   */
  private piece: Uint8Array | null

  /**
   * Set while a datagram is being read
   */
  private reading: boolean

  /**
   * Acks since the last sweep
   */
  private progress: number

  /**
   * Called once the server has verified the connection
   */
  private established: (() => void) | null

  /**
   * Where deliveries are counted, or null
   */
  private tally: Tally | null

  /**
   * Deliveries each request causes
   */
  private fan: number

  /**
   * Deliveries not yet answered with a request
   */
  private credit: number

  /**
   * Set once deliveries count
   */
  private measuring: boolean

  /**
   * The request sent over and over
   */
  private request: Uint8Array

  /**
   * Starts with nothing sent
   */
  private constructor() {
    this.seen = 0
    this.socket = null
    this.out = new Uint8Array(EnetWire.LIMIT)
    this.view = new DataView(this.out.buffer)
    this.at = EnetWire.HEAD
    this.count = 0
    this.peer = 0xffff
    this.challenge = Math.floor(Math.random() * 0x7fff_ffff)
    this.sent = 0
    this.expected = [1, 1]
    this.pending = new Map<number, Uint8Array>()
    this.early = new Map<number, Uint8Array>()
    this.waiters = []
    this.piece = null
    this.reading = false
    this.progress = 0
    this.established = null
    this.tally = null
    this.fan = 1
    this.credit = 0
    this.measuring = false
    this.request = new Uint8Array(0)
  }

  /**
   * Connects and waits for the server to verify
   * @param port where the server listens
   */
  public static async open(port: number): Promise<EnetWire> {
    const wire = new EnetWire()
    const verified = new Promise<void>((resolve: () => void): void => {
      wire.established = resolve
    })

    wire.socket = await Bun.udpSocket<'buffer'>({
      /**
       * Loopback only
       */
      connect: { hostname: '127.0.0.1', port },
      /**
       * Hands every datagram to the connection
       */
      socket: {
        /**
         * Reads one datagram
         * @param _socket the socket it came in on
         * @param data its bytes
         */
        data: (_socket: unknown, data: Uint8Array): void => {
          wire.receive(data)
        },
      },
    })

    if (EnetWire.wires.length === 0) {
      setInterval(EnetWire.sweep, EnetWire.PATIENCE).unref()
    }

    EnetWire.wires.push(wire)
    wire.greet()
    await verified

    return wire
  }

  /**
   * Resends on every connection that's gone quiet
   */
  private static sweep(this: void): void {
    for (const wire of EnetWire.wires) wire.retry()
  }

  /**
   * Reads a 4 byte number
   * @param bytes where it sits
   * @param at its first byte
   */
  private static word(bytes: Uint8Array, at: number): number {
    return (
      (((bytes[at] ?? 0) << 24) |
        ((bytes[at + 1] ?? 0) << 16) |
        ((bytes[at + 2] ?? 0) << 8) |
        (bytes[at + 3] ?? 0)) >>>
      0
    )
  }

  /**
   * Sends a message and waits for the answer
   * @param payload a whole Photon message
   */
  public ask(payload: Uint8Array): Promise<Uint8Array> {
    const answer = new Promise<Uint8Array>(
      (resolve: (payload: Uint8Array) => void): void => {
        this.waiters.push(resolve)
      },
    )

    this.reliable(payload)
    this.flush()

    return answer
  }

  /**
   * Sets the request to repeat and where deliveries are counted
   * @param request a whole Photon message
   */
  public repeat(request: Uint8Array): this {
    this.request = request

    return this
  }

  /**
   * Starts counting deliveries
   * @param tally where deliveries are counted
   * @param fan deliveries each request causes
   */
  public arm(tally: Tally, fan: number): Gauge {
    this.tally = tally
    this.fan = fan

    return this
  }

  /**
   * Switches from sizing to measuring
   */
  public measure(): void {
    this.measuring = true
  }

  /**
   * Sends the request a number of times
   * @param count how many
   */
  public send(count: number): void {
    for (let sent = 0; sent < count; sent++) {
      this.reliable(this.request)
    }

    if (!this.reading) this.flush()
  }

  /**
   * Asks the server for a connection
   */
  private greet(): void {
    const size = EnetWire.HEAD + 32
    const at = this.at
    const view = this.view

    this.out.fill(0, at, at + size)
    this.out[at] = 2
    this.out[at + 1] = 0xff
    this.out[at + 2] = 1
    this.out[at + 3] = 4
    view.setUint32(at + 4, size)
    view.setUint32(at + 8, 1)
    view.setUint16(at + 14, EnetWire.LIMIT)
    view.setUint32(at + 16, 0x8000)
    view.setUint32(at + 20, 2)
    view.setUint32(at + 32, 5000)
    view.setUint32(at + 36, 2)
    view.setUint32(at + 40, 2)
    this.at += size
    this.count += 1
    this.flush()
  }

  /**
   * Sends anything unacked again if no ack came since the last look
   */
  private retry(): void {
    const quiet = this.progress === 0
    this.progress = 0
    if (!quiet) return

    if (this.established !== null) {
      this.greet()
      return
    }

    for (const [sequence, payload] of this.pending) {
      this.command(sequence, payload)
    }

    this.flush()
  }

  /**
   * Queues a new reliable command
   * @param payload a whole Photon message
   */
  private reliable(payload: Uint8Array): void {
    this.sent += 1
    this.pending.set(this.sent, payload)
    this.command(this.sent, payload)
  }

  /**
   * Writes a reliable command into the datagram
   * @param sequence its number on channel 0
   * @param payload a whole Photon message
   */
  private command(sequence: number, payload: Uint8Array): void {
    const size = EnetWire.HEAD + payload.length
    if (this.at + size > EnetWire.LIMIT || this.count === EnetWire.BATCH) {
      this.flush()
    }

    const at = this.at
    this.out[at] = 6
    this.out[at + 1] = 0
    this.out[at + 2] = 1
    this.out[at + 3] = 4
    this.view.setUint32(at + 4, size)
    this.view.setUint32(at + 8, sequence)
    this.out.set(payload, at + EnetWire.HEAD)
    this.at += size
    this.count += 1
  }

  /**
   * Writes an ack into the datagram
   * @param channel channel of the command acked
   * @param sequence number of the command acked
   * @param time the server's clock reading on that command
   */
  private ack(channel: number, sequence: number, time: number): void {
    const size = EnetWire.HEAD + 8
    if (this.at + size > EnetWire.LIMIT || this.count === EnetWire.BATCH) {
      this.flush()
    }

    const at = this.at
    this.out[at] = 1
    this.out[at + 1] = channel
    this.out[at + 2] = 0
    this.out[at + 3] = 4
    this.view.setUint32(at + 4, size)
    this.view.setUint32(at + 8, 0)
    this.view.setUint32(at + 12, sequence)
    this.view.setUint32(at + 16, time)
    this.at += size
    this.count += 1
  }

  /**
   * Sends the datagram being filled
   */
  private flush(): void {
    if (this.count === 0) return

    this.view.setUint16(0, this.peer)
    this.out[2] = 0
    this.out[3] = this.count
    this.view.setUint32(4, performance.now() >>> 0)
    this.view.setUint32(8, this.challenge)
    this.socket?.send(this.out.subarray(0, this.at))
    this.at = EnetWire.HEAD
    this.count = 0
  }

  /**
   * Reads a datagram, acks what needs it and answers in the same datagram
   * @param data what arrived
   */
  private receive(data: Uint8Array): void {
    const time = EnetWire.word(data, 4)
    let at = EnetWire.HEAD

    this.reading = true
    for (let left = data[3] ?? 0; left > 0; left--) {
      const type = data[at] ?? 0
      const channel = data[at + 1] ?? 0
      const size = EnetWire.word(data, at + 4)
      const sequence = EnetWire.word(data, at + 8)
      if (((data[at + 2] ?? 0) & 1) !== 0) this.ack(channel, sequence, time)

      switch (type) {
        case 1:
          this.progress += 1
          if (channel === 0) {
            this.pending.delete(EnetWire.word(data, at + EnetWire.HEAD))
          }

          break
        case 3:
          this.peer = EnetWire.word(data, at + EnetWire.HEAD) >>> 16
          this.established?.()
          this.established = null
          break
        case 4:
          throw new Error('Server hung up')
        case 6:
        case 8:
          this.ordered(channel, sequence, data, at, size)
          break
        case 7:
          this.deliver(data.subarray(at + 16, at + size))
          break
        default:
          break
      }

      at += size
    }

    this.reading = false
    this.flush()
  }

  /**
   * Takes a reliable command in its turn, or keeps it for later
   * @param channel the channel it came on
   * @param sequence its number on that channel
   * @param data the datagram it's in
   * @param at where the command starts
   * @param size how long the command is
   */
  private ordered(
    channel: number,
    sequence: number,
    data: Uint8Array,
    at: number,
    size: number,
  ): void {
    const due = this.expected[channel] ?? 1
    if (sequence < due) return
    if (sequence > due) {
      this.early.set(channel * 0x1_0000_0000 + sequence, data.slice(at, at + size))
      return
    }

    this.apply(data, at, size)

    let next = due + 1
    for (;;) {
      const key = channel * 0x1_0000_0000 + next
      const kept = this.early.get(key)
      if (kept === undefined) break

      this.early.delete(key)
      this.apply(kept, 0, kept.length)
      next += 1
    }

    this.expected[channel] = next
  }

  /**
   * Delivers a reliable command's message, joining pieces first
   * @param data bytes the command is in
   * @param at where the command starts
   * @param size how long the command is
   */
  private apply(data: Uint8Array, at: number, size: number): void {
    if (data[at] === 6) {
      this.deliver(data.subarray(at + EnetWire.HEAD, at + size))
      return
    }

    const pieces = EnetWire.word(data, at + 16)
    const number = EnetWire.word(data, at + 20)
    const piece = (this.piece ??= new Uint8Array(EnetWire.word(data, at + 24)))

    piece.set(data.subarray(at + 32, at + size), EnetWire.word(data, at + 28))
    if (number < pieces - 1) return

    this.piece = null
    this.deliver(piece)
  }

  /**
   * Counts a message, or hands an answer to whoever's waiting during setup
   * @param payload a whole Photon message
   */
  private deliver(payload: Uint8Array): void {
    const tally = this.tally
    if (tally === null) {
      const kind = (payload[1] ?? 0) & 0x7f
      if (kind === 1 || kind === 3 || kind === 7) {
        this.waiters.shift()?.(payload.slice())
      }

      return
    }

    if (!this.measuring) {
      this.seen += 1
      return
    }

    tally.frames += 1
    this.credit += 1
    if (this.credit < this.fan) return

    this.credit -= this.fan
    this.send(1)
  }
}
