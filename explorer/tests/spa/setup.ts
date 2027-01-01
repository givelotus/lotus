// Stand-ins for Nuxt auto-imports and global components when pages and
// components run under plain vitest (no Nuxt build).
import { config, RouterLinkStub } from '@vue/test-utils';
import { defineComponent, h } from 'vue';
import { useRoute } from 'vue-router';
import UiBadge from '@lotus-ui/app/components/ui/UiBadge.vue';
import UiBanner from '@lotus-ui/app/components/ui/UiBanner.vue';
import UiButton from '@lotus-ui/app/components/ui/UiButton.vue';
import UiCard from '@lotus-ui/app/components/ui/UiCard.vue';
import UiCheckbox from '@lotus-ui/app/components/ui/UiCheckbox.vue';
import UiInput from '@lotus-ui/app/components/ui/UiInput.vue';
import UiSelect from '@lotus-ui/app/components/ui/UiSelect.vue';
import UiTooltip from '@lotus-ui/app/components/ui/UiTooltip.vue';
import LotusAddressPill from '@lotus-ui/app/components/LotusAddressPill.vue';
import LotusAmount from '@lotus-ui/app/components/LotusAmount.vue';
import LotusCopyField from '@lotus-ui/app/components/LotusCopyField.vue';
import LotusDialog from '@lotus-ui/app/components/LotusDialog.vue';
import LotusEmptyState from '@lotus-ui/app/components/LotusEmptyState.vue';
import LotusPaymentQr from '@lotus-ui/app/components/LotusPaymentQr.vue';
import LotusTable from '@lotus-ui/app/components/LotusTable.vue';
import CoinbaseMessage from '~/components/CoinbaseMessage.vue';
import RecordMount from '~/components/RecordMount.vue';
import CoinCard from '~/components/CoinCard.vue';
import HashValue from '~/components/HashValue.vue';
import MoreButton from '~/components/MoreButton.vue';
import RawData from '~/components/RawData.vue';
import TransactionTable from '~/components/TransactionTable.vue';
import WitnessList from '~/components/WitnessList.vue';
import StatTile from '~/components/StatTile.vue';
import FactList from '~/components/FactList.vue';
import ExplorerPage from '~/components/ExplorerPage.vue';
import NetworkTabs from '~/components/NetworkTabs.vue';
import LiveSnowstormCanvas from '~/components/LiveSnowstormCanvas.vue';

const g = globalThis as Record<string, unknown>;
g.useRoute = useRoute;
g.useHead = () => undefined;
g.definePageMeta = () => undefined;
g.defineNuxtPlugin = (plugin: unknown) => plugin;

// NuxtLink renders a plain anchor with the resolved path in tests.
const NuxtLink = defineComponent({
  name: 'NuxtLink',
  props: { to: { type: [String, Object], required: true } },
  setup(props, { slots, attrs }) {
    return () => h('a', { ...attrs, href: typeof props.to === 'string' ? props.to : String((props.to as { path?: string }).path ?? '') }, slots.default?.());
  },
});

config.global.components = {
  NuxtLink, UiBadge, UiBanner, UiButton, UiCard, UiCheckbox, UiInput, UiSelect, UiTooltip,
  LotusAddressPill, LotusAmount, LotusCopyField, LotusDialog, LotusEmptyState, LotusPaymentQr, LotusTable,
  CoinbaseMessage, RecordMount, CoinCard, HashValue, MoreButton, RawData, TransactionTable, WitnessList, StatTile, FactList, ExplorerPage, NetworkTabs, LiveSnowstormCanvas,
};
config.global.stubs = { RouterLink: RouterLinkStub };
