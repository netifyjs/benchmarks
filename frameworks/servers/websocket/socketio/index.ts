import cluster from 'node:cluster'
import { Server, type Socket } from 'socket.io'

import {
  argumentsOf,
  cores,
  payload,
  ready,
  runBroadcast,
  whenListening,
} from '../../control.ts'

const { mode, port } = argumentsOf()
if (cores > 1 && cluster.isPrimary) {
  for (let index = 0; index < cores; index++) cluster.fork()
  process.on('SIGTERM', (): void => {
    for (const worker of Object.values(cluster.workers ?? {})) worker?.kill()
    process.exit(0)
  })
  await whenListening(port)
  ready()
  await new Promise<never>((): void => undefined)
}

const io = new Server({
  transports: ['websocket'],
  perMessageDeflate: false,
  serveClient: false,
})

io.on('connection', (socket: Socket): void => {
  void socket.join('room')
  socket.on('m', (data: Uint8Array): void => {
    socket.emit('m', data)
  })
})
io.listen(port)
if (cores === 1) ready()
if (mode === 'broadcast') {
  runBroadcast((): void => {
    io.to('room').emit('m', payload)
  })
}
