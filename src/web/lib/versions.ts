// Puts a list of ads that the page already holds into the groups of their
// versions, by the rule the server groups by. The ads tab gets its groups
// from the server. This is for a short list that comes with something else,
// such as the ads that lead to one product.

import type { CreativeSummary } from '../../shared/types';
import { startedBefore, versionCountOf } from '../../shared/versions';

/** The ads of a list that are versions of one ad. */
export interface ListedGroup {
  /** The one that started first among them. */
  lead: CreativeSummary;
  members: CreativeSummary[];
  /** The members of the list, or the highest count the library reports for one of them when that is more. */
  versionCount: number;
}

/**
 * The groups of a list of ads, each where its first member stood in the
 * list. An ad with no group is a group of its own.
 */
export function groupVersions(creatives: CreativeSummary[]): ListedGroup[] {
  const groups: CreativeSummary[][] = [];
  const places = new Map<string, number>();
  for (const creative of creatives) {
    const place = creative.versionGroupId === null ? undefined : places.get(creative.versionGroupId);
    const members = place === undefined ? undefined : groups[place];
    if (members) {
      members.push(creative);
      continue;
    }
    if (creative.versionGroupId !== null) places.set(creative.versionGroupId, groups.length);
    groups.push([creative]);
  }
  return groups.flatMap((members) => {
    const [first, ...rest] = members;
    if (!first) return [];
    const lead = rest.reduce((earliest, member) => (startedBefore(member, earliest) ? member : earliest), first);
    return { lead, members, versionCount: versionCountOf(members) };
  });
}
