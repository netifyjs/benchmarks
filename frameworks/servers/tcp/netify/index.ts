import { fileURLToPath } from 'node:url'
import {
  Cluster,
  InboundHandlerAdapter,
  LengthFieldBasedFrameDecoder,
  LengthFieldPrepender,
  ServerBootstrap,
  type ByteBuf,
  type Channel,
  type HandlerContext,
} from '@netifyjs/netify'
import { SilentLogger } from '../../../../support/index.ts'
import { argumentsOf, cores, ready, whenListening } from '../../control.ts'

/**
 * Sends each frame back, flushing once per read
 * @class
 */
class EchoHandler extends InboundHandlerAdapter {
  /**
   * Queues the frame
   * @param context where it goes
   * @param message the frame
   */
  public override channelRead(context: HandlerContext, message: unknown): void {
    context.write(message)
  }

  /**
   * Sends what's queued
   * @param context where it goes
   */
  public override channelReadComplete(context: HandlerContext): void {
    context.flush()
  }
}

/**
 * Echoes frames back untouched
 * @class
 */
class RelayHandler extends InboundHandlerAdapter {
  /**
   * Queues the frame by reference
   * @param context the connection
   * @param message a whole frame, length field included
   */
  public override channelRead(context: HandlerContext, message: unknown): void {
    context.channel.send(message as ByteBuf)
  }

  /**
   * One flush for the batch
   * @param context the connection
   */
  public override channelReadComplete(context: HandlerContext): void {
    context.channel.flush()
  }
}

const { port } = argumentsOf()
if (cores > 1 && Cluster.workerId === null) {
  const cluster = new Cluster({
    script: fileURLToPath(import.meta.url),
    workers: cores,
    argv: process.argv.slice(2),
    restart: false,
  }).start()
  process.on('SIGTERM', (): void => {
    void cluster.stop().then((): never => process.exit(0))
  })
  await whenListening(port)
  ready()
} else {
  await new ServerBootstrap()
    .options({ reusePort: cores > 1 })
    .childOptions({ logger: new SilentLogger() })
    .childHandler((channel: Channel): void => {
      if (
        process.env.BENCH_RELAY === '1' ||
        process.env.BENCH_RELAY === '2'
      ) {
        channel.pipeline
          .addLast<LengthFieldBasedFrameDecoder>(
            'framer',
            new LengthFieldBasedFrameDecoder({
              maxFrameLength: 64 * 1024,
              lengthFieldLength: 4,
              joinFrames: process.env.BENCH_RELAY === '2',
            }),
          )
          .addLast<RelayHandler>('relay', new RelayHandler())
        return
      }

      channel.pipeline
        .addLast<LengthFieldBasedFrameDecoder>(
          'framer',
          new LengthFieldBasedFrameDecoder({
            maxFrameLength: 64 * 1024,
            lengthFieldLength: 4,
            initialBytesToStrip: 4,
          }),
        )
        .addLast<LengthFieldPrepender>(
          'prepender',
          new LengthFieldPrepender({ lengthFieldLength: 4 }),
        )
        .addLast<EchoHandler>('echo', new EchoHandler())
    })
    .bind({ hostname: '127.0.0.1', port })
  if (cores === 1) ready()
}
