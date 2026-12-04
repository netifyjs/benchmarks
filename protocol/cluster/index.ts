import { Cluster } from '@netifyjs/netify'

import { Scenario } from '../scenario/index.ts'

const cluster = new Cluster({
  /**
   * The same server a single process runs
   */
  script: `${import.meta.dir}/../server/index.ts`,
  /**
   * One per zone
   */
  workers: Scenario.WORKERS,
  /**
   * Which protocol and where it listens
   */
  argv: Bun.argv.slice(2),
}).start()

const stop = (): void => {
  void cluster.stop().then((): never => process.exit(0))
}

process.on('SIGTERM', stop)
process.stdin.on('close', stop)
process.stdin.resume()

await cluster.whenReady()
console.log('ready')
