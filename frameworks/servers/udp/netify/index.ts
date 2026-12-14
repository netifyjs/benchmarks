import { fileURLToPath } from 'node:url'
import {
  Cluster,
  DatagramBootstrap,
  DatagramPacket,
  InboundHandlerAdapter,
  type DatagramChannel,
  type HandlerContext,
} from '@netifyjs/netify'
import { SilentLogger } from '../../../../support/index.ts'
import { argumentsOf, cores, ready } from '../../control.ts'

/**
 * Sends each packet back to its sender
 * @class
 */
class EchoHandler extends InboundHandlerAdapter {
  /**
   * Queues the reply
   * @param context where it goes
   * @param message the packet
   */
  public override channelRead(context: HandlerContext, message: unknown): void {
    if (message instanceof DatagramPacket) {
      context.write(message.reply(message.content))
    }
  }

  /**
   * Sends what's queued in one batch
   * @param context where it goes
   */
  public override channelReadComplete(context: HandlerContext): void {
    context.flush()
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
  await cluster.whenReady()
  ready()
} else {
  await new DatagramBootstrap()
    .options({ logger: new SilentLogger() })
    .handler((channel: DatagramChannel): void => {
      channel.pipeline.addLast<EchoHandler>('echo', new EchoHandler())
    })
    .bind({ hostname: '127.0.0.1', port: port + (Cluster.workerId ?? 0) })

  if (Cluster.workerId === null) ready()
  else Cluster.ready()
}
