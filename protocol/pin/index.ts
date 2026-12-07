import { plugin } from 'bun'
import { resolve } from 'node:path'

const root = Bun.env['BENCH_NETIFY']

if (root !== undefined && root.length > 0) {
  const pinned = resolve(root, 'src/index.ts')
  const entries = [import.meta.dir, Bun.env['BENCH_PROTOCOL'] ?? '']
    .filter((from: string): boolean => from.length > 0)
    .map((from: string): string => Bun.resolveSync('@netifyjs/netify', from))
    .filter((entry: string): boolean => entry !== pinned)

  if (entries.length > 0) {
    const escaped = entries.map((entry: string): string =>
      entry.replace(/[.*+?^${}()|[\]\\/]/g, '\\$&'),
    )

    plugin({
      /**
       * Shown in errors
       */
      name: 'netify-pin',
      /**
       * Swaps Netify's entry file for one that re-exports the pinned checkout
       * @param build the loader being set up
       */
      setup(build: Bun.PluginBuilder): void {
        build.onLoad(
          {
            /**
             * Every entry file Netify resolves to here
             */
            filter: new RegExp(`^(${escaped.join('|')})$`),
          },
          (): Bun.OnLoadResult => ({
            /**
             * Everything comes from the pinned checkout
             */
            contents: `export * from ${JSON.stringify(pinned)}`,
            /**
             * Read as TypeScript
             */
            loader: 'ts',
          }),
        )
      },
    })
  }
}
