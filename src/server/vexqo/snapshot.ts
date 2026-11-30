// Maps the record the data source returns for one creative to the app's own
// shape. The record keeps the library's layout: a `snapshot` with the
// creative's own text and files, and `cards` with those of each slide or
// catalog item. The app keeps one text, one list of files and one list of
// destinations for a creative, so this flattens the two levels.

import { VexqoError } from './errors';
import {
  count,
  countryCode,
  type Fields,
  fields,
  flag,
  idText,
  listOfFields,
  listOfText,
  milliseconds,
} from './json';
import type { Creative, CreativeMedia } from './types';

// A catalog creative carries placeholders such as `{{product.name}}` where the
// library fills in a product when it shows the creative. They say nothing.
const TEMPLATE = /\{\{[\s\S]*?\}\}/;

/** The value when it is text that says something: not blank, and with no template left in it. */
function usable(value: unknown): string | null {
  if (typeof value !== 'string' || value.trim() === '' || TEMPLATE.test(value)) return null;
  return value;
}

/** The library writes a body as `{ text }` on the creative and as plain text on a card. */
function bodyText(value: unknown): string | null {
  return usable(fields(value)?.text ?? value);
}

/** The first of the creative's own value and then its cards' values that says something. */
function firstUsable(holders: Fields[], read: (holder: Fields) => string | null): string | null {
  for (const holder of holders) {
    const value = read(holder);
    if (value !== null) return value;
  }
  return null;
}

/**
 * The files of one holder: an entry of the creative's images or videos, or a
 * card. The library lists each file in several sizes, and the app keeps the
 * best one. A preview image belongs to its video and is no image of its own.
 */
function mediaOf(holder: Fields): CreativeMedia[] {
  const media: CreativeMedia[] = [];
  const image = usable(holder.original_image_url) ?? usable(holder.resized_image_url);
  if (image !== null) media.push({ kind: 'image', url: image });
  const video = usable(holder.video_hd_url) ?? usable(holder.video_sd_url);
  if (video !== null) {
    media.push({ kind: 'video', url: video, posterUrl: usable(holder.video_preview_image_url) });
  }
  return media;
}

// The library names a format in capitals, such as `IMAGE` or `DCO`. The app
// shows a format and hands it to an agent as a fact of its own, so a value of
// any other form is not kept.
const FORMAT_NAME = /^[A-Za-z][A-Za-z0-9_]{0,39}$/;

/** How many creatives the library groups with this one. It counts from 1, so anything else is not known. */
function versionCountOf(value: unknown): number | null {
  const counted = count(value);
  return counted !== null && counted >= 1 ? counted : null;
}

// Creatives are put together by the id of their group, and the id is handed
// to an agent as a fact of the app's own. So a value that has not the form of
// an id is not kept.
const GROUP_ID = /^[A-Za-z0-9_-]{1,64}$/;

function versionGroupIdOf(value: unknown): string | null {
  const id = idText(value);
  return id !== null && GROUP_ID.test(id) ? id : null;
}

function formatOf(value: unknown): string | null {
  return typeof value === 'string' && FORMAT_NAME.test(value) ? value : null;
}

/** The country codes of a list, each once. An entry that is no two-letter code is left out. */
function countryCodes(value: unknown): string[] {
  return [...new Set(listOfText(value).flatMap((entry) => countryCode(entry) ?? []))];
}

/**
 * Maps one record to a creative. Throws when the record has no library id,
 * since nothing could be stored or looked up for it.
 */
export function mapCreative(raw: unknown): Creative {
  const record = fields(raw) ?? {};
  const libraryId = idText(record.ad_archive_id);
  if (libraryId === null) {
    throw new VexqoError('The data source returned a creative without a library id');
  }

  const snapshot = fields(record.snapshot) ?? {};
  const cards = listOfFields(snapshot.cards);
  const textHolders = [snapshot, ...cards];

  const media: CreativeMedia[] = [];
  const seenMedia = new Set<string>();
  for (const holder of [...listOfFields(snapshot.images), ...listOfFields(snapshot.videos), ...cards]) {
    for (const file of mediaOf(holder)) {
      const key = `${file.kind} ${file.url}`;
      if (seenMedia.has(key)) continue;
      seenMedia.add(key);
      media.push(file);
    }
  }

  const links = new Set<string>();
  for (const holder of textHolders) {
    const link = usable(holder.link_url);
    if (link !== null) links.add(link);
  }

  return {
    libraryId,
    pageId: idText(record.page_id) ?? idText(snapshot.page_id),
    pageName: usable(record.page_name) ?? usable(snapshot.page_name),
    pageProfileUrl: usable(snapshot.page_profile_uri),
    isActive: flag(record.is_active),
    startedAt: milliseconds(record.start_date),
    endedAt: milliseconds(record.end_date),
    platforms: listOfText(record.publisher_platform),
    versionCount: versionCountOf(record.collation_count),
    versionGroupId: versionGroupIdOf(record.collation_id),
    format: formatOf(snapshot.display_format),
    reachedCountries: countryCodes(record.targeted_or_reached_countries),
    text: firstUsable(textHolders, (holder) => bodyText(holder.body)),
    title: firstUsable(textHolders, (holder) => usable(holder.title)),
    description: firstUsable(textHolders, (holder) => usable(holder.link_description)),
    callToAction: firstUsable(textHolders, (holder) => usable(holder.cta_text)),
    links: [...links],
    media,
  };
}
