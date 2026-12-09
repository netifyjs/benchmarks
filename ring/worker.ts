import { SharedRingBuffer } from '@netifyjs/netify'

/**
 * Starts a shared ring buffer receive run
 */
export type StartRingCommand = {
  /**
   * Command discriminator
   */
  readonly kind: 'start-ring'

  /**
   * Shared memory backing the ring
   */
  readonly buffer: SharedArrayBuffer

  /**
   * Size of each frame in bytes
   */
  readonly payloadBytes: number

  /**
   * Total frames to read
   */
  readonly count: number
}

/**
 * Starts a postMessage receive run
 */
export type StartPostCommand = {
  /**
   * Command discriminator
   */
  readonly kind: 'start-post'

  /**
   * Size of each frame in bytes
   */
  readonly payloadBytes: number

  /**
   * Total frames to receive
   */
  readonly count: number
}

/**
 * Any control message or payload sent to the worker
 */
export type WorkerCommand = StartRingCommand | StartPostCommand | Uint8Array

/**
 * Signals that the worker is ready for a run
 */
export type ReadyReply = {
  /**
   * Reply discriminator
   */
  readonly kind: 'ready'
}

/**
 * Reports completion of a receive run
 */
export type DoneReply = {
  /**
   * Reply discriminator
   */
  readonly kind: 'done'

  /**
   * Number of frames received
   */
  readonly received: number

  /**
   * Total payload bytes received
   */
  readonly totalBytes: number

  /**
   * Leading byte sum across all received frames
   */
  readonly checksum: number
}

/**
 * Any reply sent from the worker back to the main thread
 */
export type WorkerReply = ReadyReply | DoneReply

/**
 * Tracks an in-progress postMessage receive run
 */
type PostState = {
  /**
   * Target message count
   */
  readonly count: number

  /**
   * Messages received so far
   */
  received: number

  /**
   * Payload bytes received so far
   */
  totalBytes: number

  /**
   * Running checksum of leading payload bytes
   */
  checksum: number
}

/**
 * Receives benchmark frames over a shared ring or postMessage
 * @class
 */
class RingWorker {
  /**
   * Empty poll spins before sleeping on the ring
   */
  private static readonly spinLimit: number = 256

  /**
   * Active postMessage run state, or null
   */
  private postState: PostState | null

  /**
   * Initialises an idle worker
   */
  public constructor() {
    this.postState = null
  }

  /**
   * Starts listening for benchmark commands
   */
  public listen(): void {
    addEventListener(
      'message',
      (event: MessageEvent<WorkerCommand>): void => {
        this.handle(event.data)
      },
    )
  }

  /**
   * Dispatches one incoming command or payload
   * @param command message posted from the main thread
   */
  private handle(command: WorkerCommand): void {
    if (command instanceof Uint8Array) {
      this.handlePayload(command)
      return
    }

    if (command.kind === 'start-ring') {
      this.runRing(command)
      return
    }

    this.postState = {
      count: command.count,
      received: 0,
      totalBytes: 0,
      checksum: 0,
    }
    const ready: ReadyReply = { kind: 'ready' }
    postMessage(ready)
  }

  /**
   * Records one postMessage payload and reports completion on the final frame
   * @param payload received frame bytes
   */
  private handlePayload(payload: Uint8Array): void {
    const state = this.postState
    if (state === null) return

    state.received += 1
    state.totalBytes += payload.byteLength
    state.checksum = (state.checksum + (payload[0] ?? 0)) | 0

    if (state.received < state.count) return

    this.postState = null
    const done: DoneReply = {
      kind: 'done',
      received: state.received,
      totalBytes: state.totalBytes,
      checksum: state.checksum,
    }
    postMessage(done)
  }

  /**
   * Drains frames from a shared ring into one reusable scratch buffer
   * @param command ring run configuration
   */
  private runRing(command: StartRingCommand): void {
    const ring = SharedRingBuffer.from(command.buffer)
    const scratch = new Uint8Array(command.payloadBytes)
    const ready: ReadyReply = { kind: 'ready' }
    postMessage(ready)

    let received = 0
    let totalBytes = 0
    let checksum = 0
    let spins = 0

    while (received < command.count) {
      const length = ring.readInto(scratch)
      if (length >= 0) {
        received += 1
        totalBytes += length
        checksum = (checksum + (scratch[0] ?? 0)) | 0
        spins = 0
        continue
      }

      if (length === -2) throw new RangeError('Scratch buffer is too small')

      spins += 1
      if (spins >= RingWorker.spinLimit) {
        ring.wait(1)
        spins = 0
      }
    }

    const done: DoneReply = {
      kind: 'done',
      received,
      totalBytes,
      checksum,
    }
    postMessage(done)
  }
}

new RingWorker().listen()
