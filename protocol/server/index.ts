import { Cluster, Gateway, ShardLink } from '@netifyjs/netify'

import { Scenario } from '../scenario/index.ts'

const variant = Bun.argv[2] ?? 'bare'
const port = Number(Bun.argv[3])
const scenario = Scenario.inherited()

switch (variant) {
  case 'binary': {
    const { BinaryServer } = await import('./binary/index.ts')
    await BinaryServer.listen(port, scenario)
    break
  }

  case 'json':
  case 'xml':
  case 'msgpack': {
    const { FormatServer } = await import('./format/index.ts')
    await FormatServer.listen(port, scenario, variant)
    break
  }

  case 'rawjson':
  case 'rawxml':
  case 'rawmsgpack': {
    const { RawServer } = await import('./raw/index.ts')
    const name = variant.slice(3)
    if (name === 'json' || name === 'xml' || name === 'msgpack') {
      await RawServer.listen(port, scenario, name)
    }

    break
  }

  case 'kit':
  case 'kitplain': {
    const { KitServer } = await import('./kit/index.ts')
    await KitServer.listen(port, scenario, variant === 'kit')
    break
  }

  default: {
    const link =
      Cluster.workerId === null || scenario.layout === 'cores'
        ? null
        : await ShardLink.open()
    const gateway =
      link !== null && scenario.layout === 'gateway' ? new Gateway(link) : null

    const { BareServer } = await import('./bare/index.ts')
    await BareServer.listen(port, scenario, link, gateway)

    if (Cluster.workerId === null) {
      const { BareDatagrams } = await import('./udp/index.ts')
      await BareDatagrams.listen(port, scenario)
    }
  }
}

process.on('SIGTERM', (): void => {
  process.exit(0)
})

if (Cluster.workerId === null) {
  process.stdin.on('close', (): void => {
    process.exit(0)
  })
  process.stdin.on('data', (chunk: Buffer): void => {
    if (!chunk.toString().includes('report')) return

    const usage = process.cpuUsage()
    console.log(`0 ${String(performance.now())} ${String((usage.user + usage.system) / 1000)}`)
  })
  console.log('ready')
}

Cluster.ready()
