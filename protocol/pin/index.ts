import { plugin } from 'bun'

const root = Bun.env['BENCH_NETIFY']

if (root !== undefined && root.length > 0) {
  plugin({
    /**
     * Shown in errors
     */
    name: 'netify-pin',
    /**
     * Sends every import of Netify to the pinned checkout
     * @param build the loader being set up
     */
    setup(build: Bun.PluginBuilder): void {
      build.onResolve(
        {
          /**
           * The package and nothing under it
           */
          filter: /^@netifyjs\/netify$/,
        },
        (): Bun.OnResolveResult => ({
          /**
           * Entry file of the pinned checkout
           */
          path: `${root}/src/index.ts`,
        }),
      )
    },
  })
}
