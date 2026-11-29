// The digest as a Slack message, and the request that posts it to the
// workspace's incoming webhook.
//
// Slack reads `<` and `>` in the text as markup: `<!channel>` pings a channel
// and `<https://address|label>` is a link with a label of the sender's
// choice. Whatever a competitor wrote therefore has `&`, `<` and `>` escaped,
// so it arrives as the characters it is made of.

import type { DigestFailureKind } from '../../shared/types';
import { type Digest, formatMoment, lineParts } from './build';

export interface DigestSlackMessage {
  text: string;
}

/** Why a post to Slack did not go through. The answer of Slack is never kept. */
export type SlackResult = { ok: true } | { ok: false; kind: Extract<DigestFailureKind, 'refused' | 'rate_limited' | 'unreachable' | 'timeout'> };

// A webhook that does not answer in this time has failed.
const POST_TIMEOUT_MS = 10 * 1000;

/** Escapes the three characters that Slack takes as markup. */
export function escapeSlack(text: string): string {
  return text.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');
}

export function renderSlack(digest: Digest): DigestSlackMessage {
  const lines: string[] = [
    `*${digest.frequency === 'daily' ? 'Daily' : 'Weekly'} digest*`,
    `From ${formatMoment(digest.after, digest.timeZone)} to ${formatMoment(digest.until, digest.timeZone)} (${digest.timeZone})`,
  ];
  for (const section of digest.sections) {
    lines.push('', `*<${section.link}|${escapeSlack(section.name)}>*`);
    for (const line of section.lines) {
      const text = lineParts(line, digest.timeZone)
        .map((part) => (part.untrusted ? escapeSlack(part.text) : part.text))
        .join('');
      lines.push(`• ${text}`);
    }
    if (section.more > 0) lines.push(`• and ${section.more} more`);
  }
  return { text: lines.join('\n') };
}

/**
 * Posts a message to an incoming webhook. A redirect is not followed, so a
 * webhook address cannot hand the request on to another host, and the answer
 * is read for its status alone.
 */
export async function postToSlack(
  webhook: string,
  message: DigestSlackMessage,
  fetchImpl: typeof fetch = fetch,
): Promise<SlackResult> {
  try {
    const response = await fetchImpl(webhook, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(message),
      redirect: 'manual',
      signal: AbortSignal.timeout(POST_TIMEOUT_MS),
    });
    // The body is not read. Only its status says what happened.
    await response.body?.cancel().catch(() => undefined);
    if (response.status >= 200 && response.status < 300) return { ok: true };
    return { ok: false, kind: response.status === 429 ? 'rate_limited' : 'refused' };
  } catch (error) {
    const name = error instanceof Error ? error.name : '';
    return { ok: false, kind: name === 'TimeoutError' || name === 'AbortError' ? 'timeout' : 'unreachable' };
  }
}
