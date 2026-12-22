import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join, resolve } from 'node:path'

import { type Contender, Contest } from './contest/index.ts'

const allowed = Number(Bun.env['BENCH_ALLOWED'] ?? '0.05')
const rounds = Number(Bun.env['BENCH_ROUNDS'] ?? '6')
const version = Bun.argv[2] ?? 'latest'
const folder = await mkdtemp(join(tmpdir(), 'netify-released-'))

try {
  await Bun.write(join(folder, 'package.json'), '{}')
  await Bun.$`${process.execPath} add @netifyjs/netify@${version}`
    .cwd(folder)
    .quiet()

  const linked = Bun.resolveSync('@netifyjs/netify', import.meta.dir)
  const current: Contender = {
    name: 'netify here',
    variant: 'framed',
    netify: Bun.env['BENCH_NETIFY'] ?? resolve(dirname(linked), '..'),
  }
  const released: Contender = {
    name: `netify ${version}`,
    variant: 'framed',
    netify: join(folder, 'node_modules/@netifyjs/netify'),
  }
  const raw: Contender = { name: 'Bun.listen', variant: 'raw', netify: null }
  const contest = new Contest([current, released, raw])
  await contest.run(rounds)

  console.log(`TCP echo, ${String(rounds)} rounds`)
  for (const contender of [current, released, raw]) {
    const score = Math.round(contest.score(contender)).toLocaleString('en-GB')
    const share = (contest.ratio(contender, raw) * 100).toFixed(1)
    console.log(
      `  ${contender.name.padEnd(16)}${score.padStart(12)}/s${share.padStart(8)}% of Bun.listen`,
    )
  }

  const change = contest.ratio(current, released) - 1
  const slower = change < -allowed
  console.log(
    `  ${(change * 100).toFixed(1)}% against ${version}${slower ? ', too slow' : ''}`,
  )
  process.exitCode = slower ? 1 : 0
} finally {
  await rm(folder, { recursive: true, force: true })
}
