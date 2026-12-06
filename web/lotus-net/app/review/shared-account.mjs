import { createAccountClient, supportsPasskey } from '../../../../sdk/typescript/lotus-account/index.mjs'

export function createSharedAccountClient() {
  const { opaqueServerKeys, sharedAccountAuth } = useRuntimeConfig().public
  return createAccountClient({
    opaqueLoader: () => import('@serenity-kit/opaque'),
    ...(sharedAccountAuth ? { expectedServerKey: () => opaqueServerKeys?.[location.origin] } : {}),
  })
}

export { supportsPasskey }
