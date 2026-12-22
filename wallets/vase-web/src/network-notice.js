// What an open page tells the person when a waiting network opens.

// Whether this page load began from a link that works once: a payment
// request, a pairing, sign-in, claim, site connection or relay link, or an
// account email link. Loading such a page again would lose the link.
export function startedFromOneTimeLink(entries = {}, accountHashIntent = null) {
  return Boolean(entries.paymentEntry || entries.pairEntry || entries.authEntry || entries.claimEntry
    || entries.connectEntry || entries.relayEntry || accountHashIntent);
}

// Remembers the networks that opened while this page was open and says which
// of them, if any, to offer a reload for now. `reloadFor` decides from the
// stored choice, which another tab can change at any moment, so `current` is
// asked again whenever storage changes.
export function openNotice({ oneTimeLink, reloadFor }) {
  const opened = [];
  return {
    add(network) { if (!opened.includes(network)) opened.push(network); },
    current: () => opened.map(network => reloadFor(network, { oneTimeLink })).find(Boolean) ?? null,
  };
}
