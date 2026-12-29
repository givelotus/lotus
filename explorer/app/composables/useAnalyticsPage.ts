import { shallowRef, watch } from 'vue';
import { useRoute } from 'vue-router';
import { analyticsDetail, chartDetail } from '~~/src/analytics';
import { usePageLoad } from '~/composables/usePageLoad';
import { renderJson } from '~/utils/legacy-render';

/**
 * Loads a metric page (`/stats` or `/price` in the API) or one chart's own page
 * (`/charts/<id>`). A change of
 * metric, range or dates only changes the query: the page then updates its
 * panels in place instead of being rebuilt, so the reader keeps their place.
 */
export function useAnalyticsPage(area: '/stats' | '/price' | `/charts/${string}`) {
  const route = useRoute();
  const nodes = shallowRef<Node[]>([]);
  const query = () => route.fullPath.slice(route.path.length);
  let view: ReturnType<typeof analyticsDetail | typeof chartDetail> | undefined;
  const page = usePageLoad(() => area, async ({ client, signal }) => {
    const at = area + query();
    const analytics = view = area.startsWith('/charts/') ? chartDetail(at, client, signal) : analyticsDetail(at, client, signal, data => renderJson(data));
    let timer: ReturnType<typeof setTimeout> | undefined;
    await Promise.race([analytics.start(), new Promise<void>(resolve => { timer = setTimeout(resolve, 1500); })]);
    if (timer) clearTimeout(timer);
    signal.throwIfAborted();
    nodes.value = analytics.elements;
  }, () => { nodes.value = []; view = undefined; });
  const ownPath = route.path;
  watch(query, next => {
    if (route.path !== ownPath) return;
    if (!view?.navigate(area + next)) void page.reload();
  });
  return nodes;
}
