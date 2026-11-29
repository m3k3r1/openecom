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

import type { AppDeps } from '../src/server/app';
import { competitor } from '../src/server/db/schema';
import type { SignedInUser } from './helpers';

export interface SweepContext {
  deps: AppDeps;
  /** The workspace that asks. It must not reach the record. */
  first: SignedInUser;
  /** The workspace that owns the record. */
  second: SignedInUser;
}

export type SweepCase = (context: SweepContext) => Request | Promise<Request>;

/** The address of a competitor that belongs to the second workspace. */
function theirCompetitor({ deps, second }: SweepContext): string {
  const id = deps.db
    .insert(competitor)
    .values({ workspaceId: second.workspaceId, name: 'Theirs', state: 'needs_page', createdAt: Date.now() })
    .returning()
    .get().id;
  return `http://localhost/api/competitors/${id}`;
}

export const sweepCases: Record<string, SweepCase> = {
  'GET /api/competitors/:id': (context) => new Request(theirCompetitor(context)),
  'PATCH /api/competitors/:id': (context) =>
    new Request(theirCompetitor(context), {
      method: 'PATCH',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ name: 'Renamed' }),
    }),
  'DELETE /api/competitors/:id': (context) => new Request(theirCompetitor(context), { method: 'DELETE' }),
};
