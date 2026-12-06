import {
  ByteBuf,
  DuplexHandlerAdapter,
  InboundHandlerAdapter,
  type Channel,
  type HandlerContext,
} from '@netifyjs/netify'
import { bench, group } from 'mitata'

import { createChannel } from '../../support/index.ts'

/**
 * Forwards everything untouched
 * @class
 */
class PassThroughHandler extends DuplexHandlerAdapter {
  /**
   * Forwards the read to the next handler
   * @param context the next hop
   * @param message passed through untouched
   */
  public override channelRead(
    context: HandlerContext,
    message: unknown,
  ): void {
    context.fireChannelRead(message)
  }

  /**
   * Forwards the write towards the transport
   * @param context the next hop outbound
   * @param message passed through untouched
   */
  public override write(
    context: HandlerContext,
    message: unknown,
  ): void {
    context.write(message)
  }
}

/**
 * Echo with one flush per read batch, like the real server
 * @class
 */
class EchoHandler extends InboundHandlerAdapter {
  /**
   * Queues the write without flushing
   * @param context where to write back
   * @param message the bytes to echo
   */
  public override channelRead(context: HandlerContext, message: unknown): void {
    context.write(message)
  }

  /**
   * Flushes the batch in one go
   * @param context the channel to flush
   */
  public override channelReadComplete(context: HandlerContext): void {
    context.flush()
  }
}

/**
 * How fast events move through a pipeline
 * @class
 */
export class PipelineSuite {
  /**
   * Handlers in each deep pipeline
   */
  private static readonly depth: number = 16

  /**
   * A channel with 16 pass-through handlers ahead of the sink
   */
  private static async deep(): Promise<Channel> {
    const handlers = Array.from(
      { length: PipelineSuite.depth },
      (): PassThroughHandler => new PassThroughHandler(),
    )

    return (await createChannel(...handlers)).channel
  }

  /**
   * Builds each channel once, then registers the timed bodies
   */
  public async register(): Promise<void> {
    const reads = await PipelineSuite.deep()
    const writes = await PipelineSuite.deep()
    const queued = await PipelineSuite.deep()
    const echo = (await createChannel(new EchoHandler())).channel
    const message = ByteBuf.allocate(16)
    const bytes = new Uint8Array(16)

    group('DefaultChannelPipelineBenchmark', (): void => {
      bench('fireChannelRead through 16 handlers', (): void => {
        reads.pipeline.fireChannelRead(message)
      })
      bench('receiveBytes through 16 handlers', (): void => {
        queued.receiveBytes(bytes)
      })
      bench('echo read through the pipeline', (): void => {
        echo.receiveBytes(bytes)
      })
      bench('writeAndFlush through 16 handlers', (): void => {
        writes.writeAndFlush(bytes)
      })
    })
  }
}
