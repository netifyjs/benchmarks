import { LoadGenerator } from './index.ts'

const result = await new LoadGenerator({
  port: Number(Bun.argv[2]),
  connections: Number(Bun.argv[3] ?? '64'),
  window: 32,
  size: 64,
  duration: Number(Bun.argv[4] ?? '5000'),
  warmup: Number(Bun.argv[5] ?? '1500'),
}).run()

console.log(JSON.stringify(result))
