import { createInterface } from 'node:readline'

import {
  ChannelGroup,
  InboundHandlerAdapter,
  LengthFieldPrepender,
  ServerBootstrap,
  WebSocketBootstrap,
  WebSocketChannel,
  WebSocketHandshakeComplete,
  type Channel,
  type HandlerContext,
} from '@netifyjs/netify'
import { SilentLogger } from '../../support/index.ts'

/**
 * How the server gets a tick to everyone
 */
type Variant =
  | 'each'
  | 'tick'
  | 'loop'
  | 'publish'
  | 'bareeach'
  | 'baretick'
  | 'bareloop'
  | 'barepublish'

/**
 * Body of every update
 */
const BODY = 64

/**
 * Updates each client gets per tick
 */
const UPDATES = 8

/**
 * Puts each new WebSocket client in the room
 * @class
 */
class RoomHandler extends InboundHandlerAdapter {
  /**
   * Subscribes once the handshake is done
   * @param context the client's connection
   * @param event whatever was fired
   */
  public override userEventTriggered(
    context: HandlerContext,
    event: unknown,
  ): void {
    if (
      event instanceof WebSocketHandshakeComplete &&
      context.channel instanceof WebSocketChannel
    ) {
      context.channel.subscribe('room')
    }
  }
}

const variant = (Bun.argv[2] ?? 'tick') as Variant
const group = new ChannelGroup()
const payload = new Uint8Array(BODY).fill(7)

/**
 * Sends a tick's updates to each TCP client with a flush after every one
 */
const each = (): void => {
  for (const channel of group) {
    for (let update = 0; update < UPDATES; update++) {
      channel.writeAndFlushSync(payload)
    }
  }
}

/**
 * Queues a tick's updates for each TCP client and flushes once
 */
const tick = (): void => {
  for (const channel of group) {
    for (let update = 0; update < UPDATES; update++) channel.writeSync(payload)
    void channel.flush()
  }
}

/**
 * Starts the TCP server
 */
const startTcp = async (): Promise<number> => {
  const server = await new ServerBootstrap()
    .childOptions({ logger: new SilentLogger() })
    .childHandler((channel: Channel): void => {
      channel.pipeline.addLast<LengthFieldPrepender>(
        'prepender',
        new LengthFieldPrepender({ lengthFieldLength: 4 }),
      )
      group.add(channel)
    })
    .bind({ hostname: '127.0.0.1', port: 0 })

  return server.port
}

/**
 * Starts the WebSocket server and returns its port and how to send a tick
 */
const startWebSocket = async (): Promise<[number, () => void]> => {
  const server = await new WebSocketBootstrap()
    .options({ maxConnections: 100_000 })
    .childOptions({ logger: new SilentLogger() })
    .childHandler((channel: WebSocketChannel): void => {
      channel.pipeline.addLast<RoomHandler>('room', new RoomHandler())
    })
    .bind({ hostname: '127.0.0.1', port: 0 })

  const loop = (): void => {
    for (const channel of server.channels) {
      for (let update = 0; update < UPDATES; update++) {
        channel.writeAndFlushSync(payload)
      }
    }
  }
  const publish = (): void => {
    for (let update = 0; update < UPDATES; update++) {
      server.publish('room', payload)
    }
  }

  return [server.port, variant === 'loop' ? loop : publish]
}

/**
 * Starts a bare Bun TCP server and returns its port and how to send a tick
 */
const startBareTcp = (): [number, () => void] => {
  const sockets = new Set<import('bun').Socket>()
  const frame = new Uint8Array(BODY + 4).fill(7)
  new DataView(frame.buffer).setUint32(0, BODY)
  const joined = new Uint8Array(frame.length * UPDATES)
  for (let update = 0; update < UPDATES; update++) {
    joined.set(frame, update * frame.length)
  }

  const listener = Bun.listen({
    hostname: '127.0.0.1',
    port: 0,
    socket: {
      /**
       * Remembers the client
       */
      open: (socket: import('bun').Socket): void => {
        sockets.add(socket)
      },
      /**
       * Nothing comes in
       */
      data: (): void => undefined,
    },
  })
  const bareEach = (): void => {
    for (const socket of sockets) {
      for (let update = 0; update < UPDATES; update++) socket.write(frame)
    }
  }
  const bareTick = (): void => {
    for (const socket of sockets) socket.write(joined)
  }

  return [listener.port, variant === 'bareeach' ? bareEach : bareTick]
}

/**
 * Starts a bare Bun WebSocket server and returns its port and how to send a tick
 */
const startBareWebSocket = (): [number, () => void] => {
  type Bare = import('bun').ServerWebSocket<undefined>
  const sockets = new Set<Bare>()
  const burst = (socket: Bare): void => {
    for (let update = 0; update < UPDATES; update++) socket.sendBinary(payload)
  }
  const server = Bun.serve({
    hostname: '127.0.0.1',
    port: 0,
    /**
     * Upgrades everything
     */
    fetch: (request: Request, upgrading): Response | undefined =>
      upgrading.upgrade(request) ? undefined : new Response(null, { status: 400 }),
    websocket: {
      /**
       * Remembers the client and puts it in the room
       */
      open: (socket: Bare): void => {
        sockets.add(socket)
        socket.subscribe('room')
      },
      /**
       * Nothing comes in
       */
      message: (): void => undefined,
    },
  })
  const bareLoop = (): void => {
    for (const socket of sockets) socket.cork(burst)
  }
  const barePublish = (): void => {
    for (let update = 0; update < UPDATES; update++) {
      server.publish('room', payload)
    }
  }

  return [server.port ?? 0, variant === 'bareloop' ? bareLoop : barePublish]
}

let port: number
let send: () => void
if (variant === 'bareeach' || variant === 'baretick') {
  ;[port, send] = startBareTcp()
} else if (variant === 'bareloop' || variant === 'barepublish') {
  ;[port, send] = startBareWebSocket()
} else if (variant === 'each' || variant === 'tick') {
  port = await startTcp()
  send = variant === 'each' ? each : tick
} else {
  ;[port, send] = await startWebSocket()
}

createInterface({ input: process.stdin }).on('line', (line: string): void => {
  if (line.trim() !== 'go') return

  const end = performance.now() + 3000
  const run = (): void => {
    send()
    if (performance.now() < end) {
      setImmediate(run)
      return
    }

    console.log('done')
  }

  run()
})
console.log(`ready ${String(port)}`)
