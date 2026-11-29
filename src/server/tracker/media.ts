// Copies of the images and videos of creatives. The library's own addresses
// stop working after some days, so a file is fetched when its creative is first
// seen and kept in the media folder, named by the SHA-256 hash of its content.
//
// The addresses come out of third-party data, so a fetch is held to rules: an
// https address only, no redirect followed, no host on a private network, a
// time limit and a size limit. What comes back is kept only when its first
// bytes say it is an image or a video.

import { createHash, randomUUID } from 'node:crypto';
import { lookup } from 'node:dns/promises';
import { existsSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { statfs } from 'node:fs/promises';
import { BlockList, isIP } from 'node:net';
import { join } from 'node:path';
import { and, eq, inArray, isNotNull, notExists } from 'drizzle-orm';
import type { AppDeps } from '../app';
import { type Database, mediaFolder } from '../db/client';
import { creative, creativeMedia, mediaFile } from '../db/schema';
import type { CreativeMedia } from '../vexqo/types';

/** How the server reaches media hosts and reads the disk. A test passes its own, so it needs no network. */
export interface MediaAccess {
  fetch: typeof fetch;
  /** The addresses a host name resolves to. */
  lookup(hostname: string): Promise<string[]>;
  /** The free bytes of the disk that holds `folder`. */
  freeBytes(folder: string): Promise<number>;
}

/** The access a running server uses: the network and the disk as they are. */
export function systemMediaAccess(): MediaAccess {
  return {
    fetch: (input, init) => fetch(input, init),
    lookup: async (hostname) => (await lookup(hostname, { all: true })).map((entry) => entry.address),
    freeBytes: async (folder) => {
      const disk = await statfs(folder);
      return disk.bavail * disk.bsize;
    },
  };
}

// A file of 25 MB at a slow megabit a second would take longer. That is a
// host not worth waiting for: the next refresh tries the file again.
const DOWNLOAD_TIMEOUT_MS = 60_000;

// The parameters Meta's CDN signs an address with. They change every time the
// library hands the address out, while the file stays the same.
const SIGNING_PARAMETERS = new Set(['oh', 'oe', 'ccb', 'edm']);
const SIGNING_PREFIX = '_nc_';

/**
 * The identity of a file at its source: the address without the parameters
 * that sign it. Two addresses with the same key lead to the same file, so the
 * file is fetched once.
 */
export function mediaSourceKey(address: string): string {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return address;
  }
  for (const name of [...url.searchParams.keys()]) {
    if (SIGNING_PARAMETERS.has(name) || name.startsWith(SIGNING_PREFIX)) url.searchParams.delete(name);
  }
  url.hash = '';
  return url.toString();
}

/** One file of a creative, as a row of `creative_media` before anything is fetched. */
export interface MediaSource {
  position: number;
  role: 'image' | 'video' | 'poster';
  sourceKey: string;
  sourceUrl: string;
}

/** The files of a creative: each image and video at its place in the creative, and the still of each video. */
export function mediaSourcesOf(media: CreativeMedia[]): MediaSource[] {
  const source = (position: number, role: MediaSource['role'], url: string): MediaSource => ({
    position,
    role,
    sourceKey: mediaSourceKey(url),
    sourceUrl: url,
  });
  return media.flatMap((file, position) => {
    if (file.kind === 'image') return [source(position, 'image', file.url)];
    const video = source(position, 'video', file.url);
    return file.posterUrl === null ? [video] : [video, source(position, 'poster', file.posterUrl)];
  });
}

/**
 * Takes over the addresses a new read gives for the files of a creative that
 * are not stored yet. The address in the first read may have stopped working
 * by now, and the next try has to use one that still does.
 */
export function renewMediaSources(tx: Database, creativeId: string, media: CreativeMedia[]): void {
  for (const source of mediaSourcesOf(media)) {
    tx.update(creativeMedia)
      .set({ sourceUrl: source.sourceUrl })
      .where(
        and(
          eq(creativeMedia.creativeId, creativeId),
          eq(creativeMedia.sourceKey, source.sourceKey),
          eq(creativeMedia.state, 'missing'),
        ),
      )
      .run();
  }
}

// Addresses the server must never fetch from: its own machine and the
// networks beside it. An IPv6 address that wraps an IPv4 one is checked
// against the IPv4 ranges.
const REFUSED_ADDRESSES = new BlockList();
REFUSED_ADDRESSES.addSubnet('0.0.0.0', 8, 'ipv4');
REFUSED_ADDRESSES.addSubnet('10.0.0.0', 8, 'ipv4');
REFUSED_ADDRESSES.addSubnet('100.64.0.0', 10, 'ipv4');
REFUSED_ADDRESSES.addSubnet('127.0.0.0', 8, 'ipv4');
REFUSED_ADDRESSES.addSubnet('169.254.0.0', 16, 'ipv4');
REFUSED_ADDRESSES.addSubnet('172.16.0.0', 12, 'ipv4');
REFUSED_ADDRESSES.addSubnet('192.168.0.0', 16, 'ipv4');
REFUSED_ADDRESSES.addAddress('::', 'ipv6');
REFUSED_ADDRESSES.addAddress('::1', 'ipv6');
REFUSED_ADDRESSES.addSubnet('fc00::', 7, 'ipv6');
REFUSED_ADDRESSES.addSubnet('fe80::', 10, 'ipv6');

function isRefusedAddress(address: string): boolean {
  const version = isIP(address);
  // What is no address at all is refused too.
  return version === 0 || REFUSED_ADDRESSES.check(address, version === 6 ? 'ipv6' : 'ipv4');
}

/** Whether the address is https and its host resolves to public addresses only. */
async function mayFetch(access: MediaAccess, address: string): Promise<boolean> {
  let url: URL;
  try {
    url = new URL(address);
  } catch {
    return false;
  }
  if (url.protocol !== 'https:') return false;

  // The host of an address with an IPv6 literal comes in brackets.
  const host = url.hostname.replace(/^\[|\]$/g, '');
  const addresses = isIP(host) ? [host] : await access.lookup(host).catch(() => []);
  return addresses.length > 0 && !addresses.some(isRefusedAddress);
}

interface FileType {
  contentType: string;
  kind: 'image' | 'video';
}

// Enough bytes to tell every type below.
const HEAD_BYTES = 12;

/**
 * The type of a file by its first bytes. Null for anything that is no image
 * or video the app shows, whatever the host called it.
 */
function fileTypeOf(head: Uint8Array): FileType | null {
  const text = (from: number, to: number) => String.fromCharCode(...head.subarray(from, to));
  const startsWith = (...bytes: number[]) => bytes.every((byte, index) => head[index] === byte);

  if (startsWith(0xff, 0xd8, 0xff)) return { contentType: 'image/jpeg', kind: 'image' };
  if (startsWith(0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a)) return { contentType: 'image/png', kind: 'image' };
  if (text(0, 6) === 'GIF87a' || text(0, 6) === 'GIF89a') return { contentType: 'image/gif', kind: 'image' };
  if (text(0, 4) === 'RIFF' && text(8, 12) === 'WEBP') return { contentType: 'image/webp', kind: 'image' };
  if (startsWith(0x1a, 0x45, 0xdf, 0xa3)) return { contentType: 'video/webm', kind: 'video' };
  if (text(4, 8) === 'ftyp') {
    // One container holds MP4 video and several image formats. Its brand says which.
    const brand = text(8, 12);
    if (brand === 'avif' || brand === 'avis') return { contentType: 'image/avif', kind: 'image' };
    if (['heic', 'heix', 'mif1', 'msf1'].includes(brand)) return null;
    return { contentType: brand === 'qt  ' ? 'video/quicktime' : 'video/mp4', kind: 'video' };
  }
  return null;
}

/** What a fetch of one file ended in. */
export type MediaDownload =
  | ({ outcome: 'downloaded'; bytes: Uint8Array } & FileType)
  /** The file is larger than the limit. Trying again would not change that. */
  | { outcome: 'too_large' }
  /** The address may not be fetched, the host did not send the file, or what it sent is no image or video. */
  | { outcome: 'failed' };

/**
 * Fetches one file, up to `maxBytes`. It never throws for what the host or
 * the network does: every such end is an outcome.
 */
export async function downloadMedia(access: MediaAccess, address: string, maxBytes: number): Promise<MediaDownload> {
  if (!(await mayFetch(access, address))) return { outcome: 'failed' };

  const chunks: Uint8Array[] = [];
  let size = 0;
  let type: FileType | null = null;
  // One time limit for the answer and for all of the file.
  const timeLimit = new AbortController();
  const timer = setTimeout(() => timeLimit.abort(), DOWNLOAD_TIMEOUT_MS);
  try {
    const response = await access.fetch(address, {
      // A redirect could lead to an address that was never checked.
      redirect: 'manual',
      signal: timeLimit.signal,
    });
    if (response.status !== 200 || response.body === null) {
      await response.body?.cancel().catch(() => undefined);
      return { outcome: 'failed' };
    }
    if (Number(response.headers.get('content-length')) > maxBytes) {
      await response.body.cancel().catch(() => undefined);
      return { outcome: 'too_large' };
    }

    const reader = response.body.getReader();
    // Ends the transfer of a file that is not wanted after all.
    const stop = () => reader.cancel().catch(() => undefined);
    for (;;) {
      const { done, value } = await reader.read();
      if (value) {
        chunks.push(value);
        size += value.byteLength;
      }
      // The host's own word for the size is not trusted, so the bytes are counted.
      if (size > maxBytes) {
        await stop();
        return { outcome: 'too_large' };
      }
      if (type === null && (size >= HEAD_BYTES || done)) {
        type = fileTypeOf(Buffer.concat(chunks).subarray(0, HEAD_BYTES));
        if (type === null) {
          await stop();
          return { outcome: 'failed' };
        }
      }
      if (done) break;
    }
  } catch {
    return { outcome: 'failed' };
  } finally {
    clearTimeout(timer);
  }
  return type === null ? { outcome: 'failed' } : { outcome: 'downloaded', bytes: Buffer.concat(chunks), ...type };
}

/**
 * Puts a file into the media folder under the hash of its content, with its
 * row, and returns the hash. A file the folder holds already is left as it is.
 *
 * Nothing here waits, and neither does `deleteMediaFiles`. So a file and its
 * row are never half written when a competitor that used the same file is
 * removed at the same moment.
 */
export function storeMediaFile(
  db: Database,
  dataDir: string,
  file: { bytes: Uint8Array; contentType: string; kind: 'image' | 'video' },
): string {
  const hash = createHash('sha256').update(file.bytes).digest('hex');
  const folder = mediaFolder(dataDir);
  const path = join(folder, hash);
  if (!existsSync(path)) {
    // Written under another name first, so a file named by a hash is always whole.
    const partial = join(folder, `${hash}.${randomUUID()}.part`);
    writeFileSync(partial, file.bytes);
    renameSync(partial, path);
  }
  db.insert(mediaFile)
    .values({ hash, contentType: file.contentType, sizeBytes: file.bytes.byteLength, kind: file.kind })
    .onConflictDoNothing()
    .run();
  return hash;
}

/**
 * Fetches the files of a competitor's creatives that are not stored yet: the
 * ones of creatives seen for the first time, and the ones an earlier run
 * could not get. A file that fails stays `missing` for the next run. One that
 * is too large, or that arrives while the disk is nearly full, is marked
 * `not_stored` and not tried again.
 */
export async function storePendingMedia(
  { db, env, media }: Pick<AppDeps, 'db' | 'env' | 'media'>,
  competitorId: string,
): Promise<void> {
  const ofCompetitor = (state: 'stored' | 'missing') =>
    db
      .select({
        id: creativeMedia.id,
        sourceKey: creativeMedia.sourceKey,
        sourceUrl: creativeMedia.sourceUrl,
        hash: creativeMedia.mediaHash,
      })
      .from(creativeMedia)
      .innerJoin(creative, eq(creative.id, creativeMedia.creativeId))
      .where(and(eq(creative.competitorId, competitorId), eq(creativeMedia.state, state)))
      .orderBy(creativeMedia.creativeId, creativeMedia.position)
      .all();

  const pending = ofCompetitor('missing');
  if (pending.length === 0) return;

  // The files the competitor's creatives show already, by their identity at
  // the source. A brand reuses an image across creatives, and each is fetched once.
  const stored = new Map<string, string>();
  for (const row of ofCompetitor('stored')) {
    if (row.hash !== null) stored.set(row.sourceKey, row.hash);
  }

  const folder = mediaFolder(env.DATA_DIR);
  const mark = (id: string, state: 'stored' | 'not_stored', hash: string | null) =>
    db.update(creativeMedia).set({ state, mediaHash: hash }).where(eq(creativeMedia.id, id)).run();

  for (const row of pending) {
    let hash = stored.get(row.sourceKey);
    if (hash === undefined) {
      if ((await media.freeBytes(folder)) < env.MEDIA_MIN_FREE_BYTES) {
        mark(row.id, 'not_stored', null);
        continue;
      }
      const download = await downloadMedia(media, row.sourceUrl, env.MEDIA_MAX_BYTES);
      if (download.outcome === 'too_large') mark(row.id, 'not_stored', null);
      if (download.outcome !== 'downloaded') continue;
      hash = storeMediaFile(db, env.DATA_DIR, download);
      stored.set(row.sourceKey, hash);
    }
    mark(row.id, 'stored', hash);
  }
}

/** The stored file with this hash, when a creative of the workspace shows it. Null otherwise. */
export function findWorkspaceMedia(
  db: Database,
  workspaceId: string,
  hash: string,
): { contentType: string; sizeBytes: number } | null {
  const file = db
    .select({ contentType: mediaFile.contentType, sizeBytes: mediaFile.sizeBytes })
    .from(mediaFile)
    .innerJoin(creativeMedia, eq(creativeMedia.mediaHash, mediaFile.hash))
    .innerJoin(creative, eq(creative.id, creativeMedia.creativeId))
    .where(and(eq(mediaFile.hash, hash), eq(creative.workspaceId, workspaceId)))
    .limit(1)
    .get();
  return file ?? null;
}

/** The hashes of the files that the creatives of a competitor show. */
export function mediaHashesOf(tx: Database, competitorId: string): string[] {
  return tx
    .selectDistinct({ hash: creativeMedia.mediaHash })
    .from(creativeMedia)
    .innerJoin(creative, eq(creative.id, creativeMedia.creativeId))
    .where(and(eq(creative.competitorId, competitorId), isNotNull(creativeMedia.mediaHash)))
    .all()
    .flatMap((row) => row.hash ?? []);
}

// SQLite takes a limited number of values in one statement.
const HASHES_PER_STATEMENT = 500;

/**
 * Deletes the rows of the files among `hashes` that no creative shows any
 * more, and returns the hashes of those files. Call it after the creatives
 * that showed them are gone, and hand the result to `deleteMediaFiles` once
 * the transaction is through.
 */
export function forgetUnusedMedia(tx: Database, hashes: string[]): string[] {
  const forgotten: string[] = [];
  for (let start = 0; start < hashes.length; start += HASHES_PER_STATEMENT) {
    const removed = tx
      .delete(mediaFile)
      .where(
        and(
          inArray(mediaFile.hash, hashes.slice(start, start + HASHES_PER_STATEMENT)),
          notExists(
            tx.select({ id: creativeMedia.id }).from(creativeMedia).where(eq(creativeMedia.mediaHash, mediaFile.hash)),
          ),
        ),
      )
      .returning({ hash: mediaFile.hash })
      .all();
    forgotten.push(...removed.map((row) => row.hash));
  }
  return forgotten;
}

/** Deletes stored files by their hashes. A file that is gone already is no error. */
export function deleteMediaFiles(dataDir: string, hashes: string[]): void {
  for (const hash of hashes) rmSync(join(mediaFolder(dataDir), hash), { force: true });
}
