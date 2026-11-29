// The digest as an email. It is plain text and nothing else: a message with
// no HTML part has nothing for a mail client to render, so what a competitor
// wrote in an ad shows up as the characters it is made of.

import { type Digest, formatMoment, lineParts } from './build';

export interface DigestEmail {
  subject: string;
  text: string;
}

function plural(count: number, one: string, many: string): string {
  return `${count} ${count === 1 ? one : many}`;
}

/** The subject names the counts only. Nothing a competitor wrote goes in it. */
function subjectOf(digest: Digest): string {
  const parts: string[] = [];
  if (digest.eventCount > 0) parts.push(plural(digest.eventCount, 'change', 'changes'));
  if (digest.staleCompetitorIds.length > 0) {
    parts.push(`${plural(digest.staleCompetitorIds.length, 'competitor', 'competitors')} not up to date`);
  }
  return `${digest.frequency === 'daily' ? 'Daily' : 'Weekly'} digest: ${parts.join(', ')}`;
}

export function renderEmail(digest: Digest): DigestEmail {
  const lines: string[] = [
    `${digest.frequency === 'daily' ? 'Daily' : 'Weekly'} digest`,
    `From ${formatMoment(digest.after, digest.timeZone)} to ${formatMoment(digest.until, digest.timeZone)} (${digest.timeZone})`,
  ];
  for (const section of digest.sections) {
    lines.push('', section.name);
    for (const line of section.lines) {
      lines.push(`- ${lineParts(line, digest.timeZone).map((part) => part.text).join('')}`);
    }
    if (section.more > 0) lines.push(`- and ${section.more} more`);
    lines.push(`Timeline: ${section.link}`);
  }
  return { subject: subjectOf(digest), text: `${lines.join('\n')}\n` };
}
