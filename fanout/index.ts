/**
 * Bytes each update takes on a TCP connection
 */
const FRAME = 68

/**
 * Bytes in an update's body
 */
const BODY = 64

/**
 * Clients each load process holds
 */
const PER_LOAD = 250

/**
 * Load processes
 */
const LOADS = 4

/**
 * Opens one WebSocket and resolves once it's connected
 * @param port where the server listens
 * @param count called with the size of each message
 */
const join = (port: number, count: (size: number) => void): Promise<void> => {
  const opened = Promise.withResolvers<undefined>()
  const socket = new WebSocket(`ws://127.0.0.1:${String(port)}/`)

  socket.binaryType = 'arraybuffer'
  socket.onopen = (): void => {
    opened.resolve(undefined)
  }
  socket.onmessage = (event: MessageEvent<ArrayBuffer>): void => {
    count(event.data.byteLength)
  }
  return opened.promise.then((): void => undefined)
}

/**
 * Holds connections open and counts the updates they receive
 * @param port where the server listens
 * @param websocket whether to speak WebSocket
 */
const client = async (port: number, websocket: boolean): Promise<void> => {
  let received = 0
  const count = (size: number): void => {
    received += size
  }

  await Promise.all(
    Array.from({ length: PER_LOAD }, () =>
      websocket
        ? join(port, count)
        : Bun.connect({
            hostname: '127.0.0.1',
            port,
            socket: {
              /**
               * Counts what came in
               */
              data: (_: unknown, bytes: Uint8Array): void => {
                count(bytes.length)
              },
            },
          }),
    ),
  )
  if (websocket) await Bun.sleep(200)
  console.log('connected')

  for await (const line of console) {
    if (line.trim() === 'report') console.log(String(received))
  }
}

/**
 * Waits for a matching line from a child
 * @param stream the child's output
 * @param wanted what to wait for
 */
const waitFor = async (
  stream: ReadableStream<Uint8Array>,
  wanted: (line: string) => boolean,
): Promise<string> => {
  const reader = stream.getReader()
  const decoder = new TextDecoder()
  let text = ''

  for (;;) {
    const { value, done } = await reader.read()
    if (done) throw new Error('Process ended early')
    text += decoder.decode(value)
    const lines = text.split('\n')
    text = lines.pop() ?? ''
    const found = lines.find(wanted)
    if (found !== undefined) {
      reader.releaseLock()
      return found
    }
  }
}

/**
 * Runs one server variant and returns deliveries a second
 * @param variant how the server sends a tick
 */
const measure = async (variant: string): Promise<number> => {
  const server = Bun.spawn({
    cmd: ['bun', `${import.meta.dir}/server/index.ts`, variant],
    stdin: 'pipe',
    stdout: 'pipe',
    stderr: 'inherit',
  })
  const ready = await waitFor(server.stdout, (line: string): boolean =>
    line.startsWith('ready'),
  )
  const port = ready.split(' ')[1] ?? ''
  const websocket = variant.endsWith('loop') || variant.endsWith('publish')
  const loads = Array.from({ length: LOADS }, () =>
    Bun.spawn({
      cmd: ['bun', import.meta.path, websocket ? 'ws' : 'tcp', port],
      stdin: 'pipe',
      stdout: 'pipe',
      stderr: 'inherit',
    }),
  )

  await Promise.all(
    loads.map((load) =>
      waitFor(load.stdout, (line: string): boolean => line === 'connected'),
    ),
  )
  await Bun.sleep(300)
  void server.stdin.write('go\n')
  void server.stdin.flush()
  await waitFor(server.stdout, (line: string): boolean => line === 'done')
  await Bun.sleep(1000)

  const counts = await Promise.all(
    loads.map(async (load): Promise<number> => {
      void load.stdin.write('report\n')
      void load.stdin.flush()
      return Number(
        await waitFor(load.stdout, (line: string): boolean => /^\d+$/.test(line)),
      )
    }),
  )
  server.kill()
  for (const load of loads) load.kill()

  const bytes = counts.reduce((sum: number, count: number): number => sum + count, 0)
  return bytes / (websocket ? BODY : FRAME) / 3
}

if (Bun.argv[2] === 'tcp' || Bun.argv[2] === 'ws') {
  await client(Number(Bun.argv[3]), Bun.argv[2] === 'ws')
} else {
  const variants = (Bun.argv[2] ?? 'each,tick,loop,publish').split(',')
  console.log(
    `${String(LOADS * PER_LOAD)} clients, ${String(BODY)} byte updates, deliveries a second`,
  )
  const rounds = Number(Bun.argv[3] ?? 1)
  const results = new Map<string, number[]>()
  for (let round = 0; round < rounds; round++) {
    for (const variant of variants) {
      const values = results.get(variant) ?? []
      values.push(await measure(variant))
      results.set(variant, values)
    }
  }

  for (const [variant, values] of results) {
    values.sort((a: number, b: number): number => a - b)
    const shown = values
      .map((value: number): string => `${String(Math.round(value / 1000))}k`)
      .join(' ')
    const median = values[Math.floor(values.length / 2)] ?? 0
    console.log(
      `${variant.padEnd(12)} ${Math.round(median).toLocaleString('en-GB').padStart(12)}   ${shown}`,
    )
  }

  process.exit(0)
}
