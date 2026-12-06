import { resolve } from 'node:path'

import type * as Photon from '../../../protocol/src/photon/index.ts'
import type * as Packets from '../../../protocol/src/index.ts'
import type * as Scale from '../../../protocol/src/scale/index.ts'
import type * as Pro from '../../../protocol/src/smartfox/pro/index.ts'
import type * as X2 from '../../../protocol/src/smartfox/x2/index.ts'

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

  /**
   * SmartFoxServer Pro
   */
  public static pro(): Promise<typeof Pro> {
    return import(`${Source.root}/src/smartfox/pro/index.ts`) as Promise<
      typeof Pro
    >
  }

  /**
   * SmartFoxServer 2X
   */
  public static x2(): Promise<typeof X2> {
    return import(`${Source.root}/src/smartfox/x2/index.ts`) as Promise<
      typeof X2
    >
  }

  /**
   * The scaling layer
   */
  public static scale(): Promise<typeof Scale> {
    return import(`${Source.root}/src/scale/index.ts`) as Promise<typeof Scale>
  }

  /**
   * Photon
   */
  public static photon(): Promise<typeof Photon> {
    return import(`${Source.root}/src/photon/index.ts`) as Promise<
      typeof Photon
    >
  }
}
