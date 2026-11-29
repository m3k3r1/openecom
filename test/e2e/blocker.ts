// A stand-in for a browser ad blocker. A blocker refuses requests and hides
// elements by their names, so this does both by the word parts such lists
// look for. A test switches it on and then reads a page.

import type { Page } from '@playwright/test';

// The word parts a blocker's rules look for in an address, an id or a class name.
const BLOCKED_PARTS = [
  'ad',
  'ads',
  'advert',
  'adverts',
  'advertiser',
  'advertising',
  'advertisement',
  'banner',
  'banners',
  'sponsor',
  'sponsors',
  'sponsored',
  'promo',
  'promos',
];

/** Whether a name has one of the parts, split at every separator and at each capital in camel case. */
function hasBlockedPart(name: string, parts: string[] = BLOCKED_PARTS): boolean {
  return name
    .replace(/([a-z0-9])([A-Z])/g, '$1-$2')
    .split(/[^A-Za-z0-9]+/)
    .some((part) => parts.includes(part.toLowerCase()));
}

export interface Blocker {
  /** The addresses of the requests that were refused. */
  refused: string[];
  /** The ids and class names of the elements that were hidden. */
  hidden(): Promise<string[]>;
}

/** Switches the stand-in blocker on for the page, before any of the app's code runs. */
export async function blockLikeAnAdBlocker(page: Page): Promise<Blocker> {
  const refused: string[] = [];
  await page.route('**/*', async (route) => {
    const address = new URL(route.request().url());
    if (hasBlockedPart(address.pathname)) {
      refused.push(address.pathname);
      await route.abort('blockedbyclient');
    } else {
      // A request that passes goes on to a route the test set before this one, or else to the network.
      await route.fallback();
    }
  });

  await page.addInitScript(
    ({ parts, splitSource }) => {
      const split = new Function(`return ${splitSource}`)() as (name: string, parts: string[]) => boolean;
      const hidden: string[] = [];
      Object.defineProperty(window, 'hiddenByBlocker', { value: hidden });
      const check = (element: Element) => {
        const names = [element.id, ...Array.from(element.classList)].filter((name) => name !== '');
        const hit = names.find((name) => split(name, parts));
        if (hit === undefined || !(element instanceof HTMLElement || element instanceof SVGElement)) return;
        element.style.setProperty('display', 'none', 'important');
        hidden.push(hit);
      };
      const checkTree = (node: Node) => {
        if (!(node instanceof Element)) return;
        check(node);
        for (const child of node.querySelectorAll('*')) check(child);
      };
      new MutationObserver((changes) => {
        for (const change of changes) {
          if (change.type === 'attributes') checkTree(change.target);
          for (const added of change.addedNodes) checkTree(added);
        }
      }).observe(document, { childList: true, subtree: true, attributes: true, attributeFilter: ['id', 'class'] });
    },
    { parts: BLOCKED_PARTS, splitSource: hasBlockedPart.toString() },
  );

  return {
    refused,
    hidden: () => page.evaluate(() => (window as unknown as { hiddenByBlocker: string[] }).hiddenByBlocker),
  };
}
