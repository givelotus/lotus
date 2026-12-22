import { LOTUS_MAINNET_CAIP2, LOTUS_TESTNET_CAIP2 } from '../../../../sdk/typescript/browser-connect/src/client.ts'

export type CitizensNetwork = 'mainnet' | 'testnet'

const STORAGE_KEY = 'lotus.citizens-network.v1'
// One Explorer serves mainnet at its root and the testnet under /testnet.
const EXPLORER = 'https://explorer.lotus.net'

// The Lotus network the Citizens account pages show: mainnet unless the
// member picked the testnet in this browser. The account service keeps a
// receiving address and payout history for each, so switching loses nothing.
export function useCitizensNetwork() {
  const network = useState<CitizensNetwork>('citizens-network', () => 'mainnet')

  onMounted(() => {
    try {
      if (localStorage.getItem(STORAGE_KEY) === 'testnet') network.value = 'testnet'
    } catch {
      // Storage can be blocked; the page then stays on mainnet.
    }
  })

  function choose(next: string) {
    network.value = next === 'testnet' ? 'testnet' : 'mainnet'
    try {
      localStorage.setItem(STORAGE_KEY, network.value)
    } catch {
      // The choice still holds for this visit.
    }
  }

  const explorerBase = computed(() => network.value === 'testnet' ? `${EXPLORER}/testnet` : EXPLORER)
  // The chain a wallet is asked for, from the network registry's bindings.
  const caip2 = computed(() => network.value === 'testnet' ? LOTUS_TESTNET_CAIP2 : LOTUS_MAINNET_CAIP2)
  const withNetwork = (path: string) => `${path}${path.includes('?') ? '&' : '?'}network=${network.value}`

  return { network, choose, explorerBase, caip2, withNetwork }
}
