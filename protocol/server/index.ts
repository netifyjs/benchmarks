import { Cluster, Gateway, ShardLink } from '@netifyjs/netify'

import { Scenario } from '../scenario/index.ts'

const variant = Bun.argv[2] ?? 'bare'
const port = Number(Bun.argv[3])
const scenario = Scenario.inherited()
const link =
  Cluster.workerId === null || scenario.layout === 'cores'
    ? null
    : await ShardLink.open()
const gateway =
  link !== null && scenario.layout === 'gateway' ? new Gateway(link) : null

switch (variant) {
  case 'pro': {
    const { ProServer } = await import('./pro/index.ts')
    await ProServer.listen(port, scenario, link, gateway)
    break
  }

  case 'x2': {
    const { X2Server } = await import('./x2/index.ts')
    await X2Server.listen(port, scenario, link, gateway)
    break
  }

  case 'kit':
  case 'kitplain': {
    const { KitServer } = await import('./kit/index.ts')
    await KitServer.listen(port, scenario, variant === 'kit', link, gateway)
    break
  }

  case 'photon': {
    const { PhotonHost } = await import('./photon/index.ts')
    await PhotonHost.listen(port, link, gateway, scenario.layout === 'routed')
    break
  }

  default: {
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
