import { Room, Server, type Client } from '@colyseus/core'
import { WebSocketTransport } from '@colyseus/ws-transport'

import {
  argumentsOf,
  cores,
  payload,
  ready,
  runBroadcast,
  whenListening,
} from '../../control.ts'

/**
 * The one room every client joins
 */
const rooms: GameRoom[] = []

/**
 * Echoes each message back to its sender
 * @class
 */
class GameRoom extends Room {
  /**
   * Room for every bench client
   */
  public override maxClients = 100_000

  /**
   * Sets up the echo
   */
  public override onCreate(): void {
    this.autoDispose = false
    rooms.push(this)
    this.onMessage('m', (client: Client, message: Uint8Array): void => {
      client.send('m', message)
    })
  }
}

const { mode, port } = argumentsOf()
if (cores > 1 && Bun.env.BENCH_CHILD === undefined) {
  const children = Array.from({ length: cores }, (_: unknown, index: number) =>
    Bun.spawn({
      cmd: ['bun', Bun.main, mode, String(port + index)],
      env: { ...Bun.env, BENCH_CHILD: String(index) },
      stdout: 'ignore',
      stderr: 'inherit',
    }),
  )
  process.on('SIGTERM', (): void => {
    for (const child of children) child.kill()
    process.exit(0)
  })
  await Promise.all(
    Array.from({ length: cores }, (_: unknown, index: number): Promise<void> =>
      whenListening(port + index),
    ),
  )
  ready()
  await new Promise<never>((): void => undefined)
}

const server = new Server({
  transport: new WebSocketTransport({ perMessageDeflate: false }),
  greet: false,
})
server.define('game', GameRoom)
await server.listen(port, '127.0.0.1')
if (cores === 1) ready()
if (mode === 'broadcast') {
  runBroadcast((): void => {
    rooms[0]?.broadcast('m', payload)
  })
}
