// The order of the versions of one creative. Meta's library counts some
// creatives as versions of one, and the app shows such a group by the member
// that started first. The server and the web app both pick that member, so
// the rule is here.

/** What the order needs of a creative. */
export interface StartOrder {
  /** The id Meta's library gives the creative: a number in text. */
  libraryId: string;
  /** In milliseconds since 1970. Null when the library gave no start date. */
  startedAt: number | null;
}

/**
 * Whether `a` started before `b`. A creative with no start date comes after
 * every one that has one. Of two that started together, the one with the
 * lower library id is first: a library id is a number in text, so the shorter
 * one is the lower one.
 */
export function startedBefore(a: StartOrder, b: StartOrder): boolean {
  if (a.startedAt !== b.startedAt) {
    if (a.startedAt === null) return false;
    return b.startedAt === null || a.startedAt < b.startedAt;
  }
  if (a.libraryId.length !== b.libraryId.length) return a.libraryId.length < b.libraryId.length;
  return a.libraryId < b.libraryId;
}

/** Orders creatives by their start, the first one first. */
export function byStart(a: StartOrder, b: StartOrder): number {
  return startedBefore(a, b) ? -1 : startedBefore(b, a) ? 1 : 0;
}

/**
 * How many versions a group has: its members, or the highest count the
 * library reports for one of them when that is more. The members of one group
 * can report different counts, and some report none.
 */
export function versionCountOf(members: { versionCount: number | null }[]): number {
  return Math.max(members.length, ...members.map((member) => member.versionCount ?? 0));
}
