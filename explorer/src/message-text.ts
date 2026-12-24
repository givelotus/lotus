// A coinbase message as DOM text with its safe links. The text is untrusted:
// it is only ever assigned as text, and a link always reads as its target.

// ASCII names with a dot, and an optional port. No user name, no other script.
const plainHost = /^[a-z0-9-]+(?:\.[a-z0-9-]+)+(?::\d+)?$/i;

/** Whether `url` is an https:// address of a plain ASCII host that reads as the host it opens. */
function isSafeLink(url: string): boolean {
  const host = url.slice('https://'.length).split(/[/?#\\]/u, 1)[0]!;
  if (!plainHost.test(host) || /(?:^|\.)xn--/i.test(host) ) return false;
  try {
    return new URL(url).host === host.toLowerCase().replace(/:443$/, '');
  } catch {
    return false;
  }
}

/** The URL without the punctuation of the sentence around it. */
function withoutTrailingPunctuation(url: string): string {
  for (;;) {
    const last = url.at(-1)!;
    const open = { ')': '(', ']': '[', '}': '{' }[last];
    // A closing bracket belongs to the URL when the URL opened it.
    const closes = open !== undefined && url.split(open).length < url.split(last).length;
    if (!closes && !/[.,;:!?'*_~\u2019\u201d\u2026\u3001\u3002]/u.test(last)) return url;
    url = url.slice(0, -1);
  }
}

/** The message as text nodes and links, reading exactly as it was written. */
export function messageNodes(message: string): Node[] {
  const nodes: Node[] = [];
  let text = '';
  // Words, by white space and the characters that delimit a URL in prose.
  for (const word of message.split(/([\s<>"]+)/u)) {
    const at = word.indexOf('https://');
    const url = at < 0 ? '' : withoutTrailingPunctuation(word.slice(at));
    // Not the inside of a longer scheme or of another address.
    if (!url || /[a-z0-9+.-]$|[/?#@=]/i.test(word.slice(0, at)) || !isSafeLink(url)) {
      text += word;
      continue;
    }
    text += word.slice(0, at);
    if (text) nodes.push(document.createTextNode(text));
    const link = document.createElement('a');
    link.setAttribute('href', url);
    link.rel = 'noopener noreferrer nofollow ugc';
    link.target = '_blank';
    link.dir = 'ltr';
    link.textContent = url;
    nodes.push(link);
    text = word.slice(at + url.length);
  }
  if (text) nodes.push(document.createTextNode(text));
  return nodes;
}
