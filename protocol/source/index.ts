import { resolve } from 'node:path'

import type * as Packets from '../../../protocol/src/index.ts'

/**
 * Loads the protocol package from the checkout under test
 * @class
 */
export class Source {
  /**
   * Checkout the package is loaded from
   */
  public static readonly root: string = resolve(
    Bun.env['BENCH_PROTOCOL'] ?? `${import.meta.dir}/../../../protocol`,
  )

  /**
   * The packet layer every protocol shares
   */
  public static packets(): Promise<typeof Packets> {
    return import(`${Source.root}/src/index.ts`) as Promise<typeof Packets>
  }
}
