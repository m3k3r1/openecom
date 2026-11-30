// The cases of the tenant isolation sweep in src/server/auth/sweep.test.ts.
//
// Every route whose address takes a value, such as `/api/things/:id`, needs a
// case here, or the sweep fails. A route that reads a record by a value from
// the address and forgets to filter by workspace hands one account's data to
// another with no error, and only a test that asks for it notices.
//
// A case creates a record in the second workspace and returns the request
// for that record. The sweep sends the request twice: with the first
// workspace's session, which must get 404, and with the second workspace's
// session, which must not, so that a case that asks for nothing real fails
// too. The sweep adds the session to the request, so a case sets none.
//
// The key is the method and the path as the route table has them:
//
//   'GET /api/things/:id': ({ deps, second }) => {
//     const id = deps.db
//       .insert(thing)
//       .values({ workspaceId: second.workspaceId, name: 'Theirs' })
//       .returning()
//       .get().id;
//     return new Request(`http://localhost/api/things/${id}`);
//   },

import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { join } from 'node:path';
import type { AppDeps } from '../src/server/app';
import { mediaFolder } from '../src/server/db/client';
import { agentToken, competitor, creative, creativeMedia, mediaFile, product } from '../src/server/db/schema';
import { jpegBytes } from './fake-media';
import type { SignedInUser } from './helpers';

export interface SweepContext {
  deps: AppDeps;
  /** The workspace that asks. It must not reach the record. */
  first: SignedInUser;
  /** The workspace that owns the record. */
  second: SignedInUser;
}

export type SweepCase = (context: SweepContext) => Request | Promise<Request>;

/** The id of a competitor that belongs to the second workspace. */
function theirCompetitorId({ deps, second }: SweepContext): string {
  return deps.db
    .insert(competitor)
    .values({ workspaceId: second.workspaceId, name: 'Theirs', state: 'needs_page', createdAt: Date.now() })
    .returning()
    .get().id;
}

/** The address of a competitor that belongs to the second workspace. */
function theirCompetitor(context: SweepContext): string {
  return `http://localhost/api/competitors/${theirCompetitorId(context)}`;
}

/** The address of a stored file that only a creative of the second workspace shows. */
function theirStoredFile(context: SweepContext): string {
  const { deps, second } = context;
  const content = jpegBytes(`a file of ${second.workspaceId}`);
  const hash = createHash('sha256').update(content).digest('hex');
  writeFileSync(join(mediaFolder(deps.env.DATA_DIR), hash), content);
  deps.db
    .insert(mediaFile)
    .values({ hash, contentType: 'image/jpeg', sizeBytes: content.byteLength, kind: 'image' })
    .run();
  const creativeId = deps.db
    .insert(creative)
    .values({
      competitorId: theirCompetitorId(context),
      workspaceId: second.workspaceId,
      libraryId: '880000000001',
      state: 'live',
      firstSeenAt: Date.now(),
      lastSeenAt: Date.now(),
    })
    .returning()
    .get().id;
  deps.db
    .insert(creativeMedia)
    .values({
      creativeId,
      position: 0,
      role: 'image',
      sourceKey: 'https://cdn.example/theirs.jpg',
      sourceUrl: 'https://cdn.example/theirs.jpg',
      mediaHash: hash,
      state: 'stored',
    })
    .run();
  return `http://localhost/api/media/${hash}`;
}

/** The address of a product of a competitor that belongs to the second workspace. */
function theirProduct(context: SweepContext): string {
  const { deps, second } = context;
  const competitorId = theirCompetitorId(context);
  const id = deps.db
    .insert(product)
    .values({
      competitorId,
      workspaceId: second.workspaceId,
      url: 'https://theirs.example/products/kettle',
      storeDomain: 'theirs.example',
      handle: 'kettle',
    })
    .returning()
    .get().id;
  return `http://localhost/api/competitors/${competitorId}/products/${id}`;
}

/** The address of a creative of a competitor that belongs to the second workspace. */
function theirCreative(context: SweepContext): string {
  const { deps, second } = context;
  const competitorId = theirCompetitorId(context);
  const id = deps.db
    .insert(creative)
    .values({
      competitorId,
      workspaceId: second.workspaceId,
      libraryId: '880000000002',
      state: 'live',
      firstSeenAt: Date.now(),
      lastSeenAt: Date.now(),
      versionGroupId: '1012000000001',
    })
    .returning()
    .get().id;
  return `http://localhost/api/competitors/${competitorId}/creatives/${id}`;
}

/** The address of an agent token that belongs to the second workspace. */
function theirToken({ deps, second }: SweepContext): string {
  const id = deps.db
    .insert(agentToken)
    .values({
      workspaceId: second.workspaceId,
      name: 'Theirs',
      tokenHash: createHash('sha256').update(`a token of ${second.workspaceId}`).digest('hex'),
      createdAt: Date.now(),
    })
    .returning()
    .get().id;
  return `http://localhost/api/agent-tokens/${id}`;
}

export const sweepCases: Record<string, SweepCase> = {
  'DELETE /api/agent-tokens/:id': (context) => new Request(theirToken(context), { method: 'DELETE' }),
  'GET /api/competitors/:id': (context) => new Request(theirCompetitor(context)),
  'PATCH /api/competitors/:id': (context) =>
    new Request(theirCompetitor(context), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed' }),
    }),
  'DELETE /api/competitors/:id': (context) => new Request(theirCompetitor(context), { method: 'DELETE' }),
  'GET /api/competitors/:id/timeline': (context) => new Request(`${theirCompetitor(context)}/timeline`),
  'GET /api/competitors/:id/creatives': (context) => new Request(`${theirCompetitor(context)}/creatives`),
  'GET /api/competitors/:id/creatives/groups': (context) => new Request(`${theirCompetitor(context)}/creatives/groups`),
  'GET /api/competitors/:id/creatives/:creativeId/versions': (context) =>
    new Request(`${theirCreative(context)}/versions`),
  'GET /api/competitors/:id/products': (context) => new Request(`${theirCompetitor(context)}/products`),
  'GET /api/competitors/:id/products/:productId': (context) => new Request(theirProduct(context)),
  'GET /api/media/:hash': (context) => new Request(theirStoredFile(context)),
};
