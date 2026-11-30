// Maps what the data source returns about a page to the app's own summary.
// The answer has two parts: what the library lists for the page, such as its
// likes and its Instagram account, and the page's own record, with its owner,
// its history and where it is managed from. Either part can be missing.

import { count, countryCode, fields, flag, idText, listOfFields, milliseconds } from './json';
import type { PageDetailsRead } from './types';

// The summary is stored on the competitor and read with it, so the texts and
// the lists a page controls are cut to a size.
const MAX_ABOUT_LENGTH = 1000;
const MAX_NAME_LENGTH = 200;
const MAX_LIST_LENGTH = 50;

/** A text that says something, cut to `max` characters. */
function clipped(value: unknown, max: number): string | null {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed.slice(0, max);
}

/**
 * Whether the library's word for a verification says that the page is
 * verified. The word is `BLUE_VERIFIED` for a page with the mark and
 * `NOT_VERIFIED` for one without. Null when the library gave no word.
 */
function verified(value: unknown): boolean | null {
  if (typeof value !== 'string' || value === '') return null;
  return /(?:^|_)VERIFIED$/.test(value) && !value.startsWith('NOT_');
}

/**
 * Maps the page details of a list answer. Null for an answer that carries
 * neither part, so that a read that brought nothing replaces nothing.
 */
export function mapPageDetails(raw: unknown): PageDetailsRead | null {
  const answer = fields(raw);
  const listed = fields(fields(answer?.ad_library_page_info)?.page_info);
  const page = fields(answer?.page);
  if (!listed && !page) return null;

  const transparency = fields(page?.pages_transparency_info);
  // Without the list there is no history to count, which is not the same as a name that never changed.
  const history = Array.isArray(transparency?.history_items) ? listOfFields(transparency.history_items) : null;
  const created = history?.find((item) => item.item_type === 'CREATION');
  const managedFrom = listOfFields(fields(transparency?.admin_locations)?.admin_country_counts).flatMap((entry) => {
    const country = clipped(fields(entry.country)?.iso_name, MAX_NAME_LENGTH);
    const people = count(entry.count);
    return country === null || people === null ? [] : { country, people };
  });

  const relatedPages = listOfFields(listed?.related_pages).flatMap((related) => {
    const id = idText(related.page_id);
    if (id === null) return [];
    return {
      id,
      name: clipped(related.page_name, MAX_NAME_LENGTH),
      country: countryCode(related.country) ?? clipped(related.country_name, MAX_NAME_LENGTH),
    };
  });

  return {
    likes: count(listed?.likes),
    instagramName: clipped(listed?.ig_username, MAX_NAME_LENGTH),
    instagramFollowers: count(listed?.ig_followers),
    pageVerified: verified(listed?.page_verification),
    instagramVerified: flag(listed?.ig_verification),
    category: clipped(listed?.page_category, MAX_NAME_LENGTH),
    confirmedOwner: clipped(fields(page?.confirmed_page_owner)?.name, MAX_NAME_LENGTH),
    createdAt: milliseconds(created?.event_time),
    nameChanges: history ? history.filter((item) => item.item_type === 'NAME_CHANGE').length : null,
    managedFrom: managedFrom.slice(0, MAX_LIST_LENGTH),
    about: clipped(fields(page?.about)?.text, MAX_ABOUT_LENGTH),
    relatedPages: relatedPages.slice(0, MAX_LIST_LENGTH),
  };
}
