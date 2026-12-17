import { createAccountClient, supportsPasskey } from '../../../../sdk/typescript/lotus-account/index.mjs'

export function createSharedAccountClient() {
  const { opaqueServerKeys, sharedAccountAuth, citizensApiOrigin } = useRuntimeConfig().public
  return createAccountClient({
    baseURL: typeof citizensApiOrigin === 'string' ? citizensApiOrigin : '',
    opaqueLoader: () => import('@serenity-kit/opaque'),
    ...(sharedAccountAuth ? { expectedServerKey: () => opaqueServerKeys?.[location.origin] } : {}),
  })
}

export { supportsPasskey }
