// What the web app reads from its server and how it changes it. Every read is
// a query with a key, so a change can mark what it touched as out of date.

import { infiniteQueryOptions, type QueryClient, queryOptions } from '@tanstack/react-query';
import { MINUTE_MS } from '../../shared/time';
import type {
  AgentTokenCreatedResponse,
  AgentTokenListResponse,
  AppStateResponse,
  CompetitorAddedResponse,
  CompetitorListResponse,
  CompetitorPreviewResponse,
  CompetitorResponse,
  CreativeGroupListResponse,
  CreativeVersionsResponse,
  DigestSettingsResponse,
  KeySavedResponse,
  ProductDetailResponse,
  ProductListResponse,
  SettingsResponse,
  TimelineEventType,
  TimelineResponse,
  UsageResponse,
} from '../../shared/types';
import { api } from './api';

/** The signed-in user, as the sign-in service gives it. */
interface SessionUser {
  id: string;
  email: string;
  name: string;
}

/**
 * Where the install and the workspace stand. The app loads it first. It is
 * read again every minute, because a scheduled refresh on the server can
 * change the credit state while the page is open.
 */
export const appStateQuery = queryOptions({
  queryKey: ['app-state'],
  queryFn: ({ signal }) => api<AppStateResponse>('/api/app-state', { signal }),
  refetchInterval: MINUTE_MS,
});

/** The session's user, or null for a visitor. Reading it also renews the session cookie. */
export const sessionQuery = queryOptions({
  queryKey: ['session'],
  queryFn: async ({ signal }) => {
    const answer = await api<{ user?: SessionUser } | null>('/api/auth/get-session', { signal });
    return answer?.user ?? null;
  },
  staleTime: 5 * MINUTE_MS,
});

export const competitorsQuery = queryOptions({
  queryKey: ['competitors'],
  queryFn: ({ signal }) => api<CompetitorListResponse>('/api/competitors', { signal }),
});

/** The first part of the key of everything that is read for one competitor. */
const COMPETITOR_KEY = 'competitor';

function competitorPath(id: string): string {
  return `/api/competitors/${encodeURIComponent(id)}`;
}

export function competitorQuery(id: string) {
  return queryOptions({
    queryKey: [COMPETITOR_KEY, id],
    queryFn: ({ signal }) => api<CompetitorResponse>(competitorPath(id), { signal }),
  });
}

/**
 * The timeline, page by page, the newest entries first. With a `kind` it is
 * the entries of that kind alone, which the server picks out of the whole
 * timeline and not out of the pages read so far.
 */
export function timelineQuery(id: string, kind?: TimelineEventType) {
  return infiniteQueryOptions({
    queryKey: [COMPETITOR_KEY, id, 'timeline', kind ?? 'all'],
    queryFn: ({ pageParam, signal }) => {
      const query = new URLSearchParams();
      if (kind !== undefined) query.set('kind', kind);
      if (pageParam !== null) query.set('cursor', pageParam);
      const asked = query.size > 0 ? `?${query}` : '';
      return api<TimelineResponse>(`${competitorPath(id)}/timeline${asked}`, { signal });
    },
    initialPageParam: null as string | null,
    getNextPageParam: (last) => last.nextCursor,
  });
}

/**
 * The ads of a competitor with the versions of one ad as one entry: all of
 * them, or only the running or only the stopped ones. The answer also says
 * how many ads the entries stand for.
 */
export function creativeGroupsQuery(id: string, state?: 'live' | 'stopped') {
  return queryOptions({
    queryKey: [COMPETITOR_KEY, id, 'creative-groups', state ?? 'all'],
    queryFn: ({ signal }) =>
      api<CreativeGroupListResponse>(`${competitorPath(id)}/creatives/groups${state ? `?state=${state}` : ''}`, {
        signal,
      }),
  });
}

/** The versions of one ad: the stored ads of its group, in the order they started. */
export function creativeVersionsQuery(id: string, creativeId: string) {
  return queryOptions({
    queryKey: [COMPETITOR_KEY, id, 'creative-versions', creativeId],
    queryFn: ({ signal }) =>
      api<CreativeVersionsResponse>(`${competitorPath(id)}/creatives/${encodeURIComponent(creativeId)}/versions`, {
        signal,
      }),
  });
}

export function productsQuery(id: string) {
  return queryOptions({
    queryKey: [COMPETITOR_KEY, id, 'products'],
    queryFn: ({ signal }) => api<ProductListResponse>(`${competitorPath(id)}/products`, { signal }),
  });
}

/** One product with its ads, its price history and what the store says about it. */
export function productQuery(id: string, productId: string) {
  return queryOptions({
    queryKey: [COMPETITOR_KEY, id, 'products', productId],
    queryFn: ({ signal }) =>
      api<ProductDetailResponse>(`${competitorPath(id)}/products/${encodeURIComponent(productId)}`, { signal }),
  });
}

export const settingsQuery = queryOptions({
  queryKey: ['settings'],
  queryFn: ({ signal }) => api<SettingsResponse>('/api/settings', { signal }),
});

export const usageQuery = queryOptions({
  queryKey: ['usage'],
  queryFn: ({ signal }) => api<UsageResponse>('/api/usage', { signal }),
});

export interface PreviewInput {
  store?: string;
  page?: string;
  country: string;
  loadStoppedCreatives: boolean;
}

/** Looks a competitor up and saves nothing. It costs a few credits. */
export function previewCompetitor(input: PreviewInput, signal?: AbortSignal) {
  return api<CompetitorPreviewResponse>('/api/competitors/preview', { body: input, signal });
}

export interface NewCompetitorInput {
  store?: string;
  pageId?: string;
  pageName?: string;
  pageProfileUrl?: string;
  country: string;
  loadStoppedCreatives: boolean;
}

export function addCompetitor(input: NewCompetitorInput) {
  return api<CompetitorAddedResponse>('/api/competitors', { body: input });
}

export interface CompetitorChangeInput {
  name?: string;
  country?: string;
  refreshIntervalHours?: number;
  paused?: boolean;
  store?: string;
  pageId?: string;
  pageName?: string;
  pageProfileUrl?: string;
}

export function changeCompetitor(id: string, changes: CompetitorChangeInput) {
  return api<CompetitorResponse>(competitorPath(id), { method: 'PATCH', body: changes });
}

export function removeCompetitor(id: string) {
  return api(competitorPath(id), { method: 'DELETE' });
}

export function changeSettings(changes: { name?: string; timeZone?: string }) {
  return api<SettingsResponse>('/api/settings', { method: 'PATCH', body: changes });
}

export function saveKey(key: string) {
  return api<KeySavedResponse>('/api/settings/key', { method: 'PUT', body: { key } });
}

export function removeKey() {
  return api('/api/settings/key', { method: 'DELETE' });
}

export const digestSettingsQuery = queryOptions({
  queryKey: ['settings', 'digest'],
  queryFn: ({ signal }) => api<DigestSettingsResponse>('/api/settings/digest', { signal }),
});

/**
 * What a save of the digest settings can carry. A field that is left out
 * keeps its value. An empty `emailAddress` or `slackWebhook` removes the
 * address and switches its channel off.
 */
export interface DigestChangeInput {
  frequency?: DigestSettingsResponse['frequency'];
  sendHour?: number;
  weekday?: number;
  emailEnabled?: boolean;
  emailAddress?: string;
  slackEnabled?: boolean;
  /** The whole webhook address. It is sent only when the user entered one, since the stored one never comes back. */
  slackWebhook?: string;
}

export function changeDigestSettings(changes: DigestChangeInput) {
  return api<DigestSettingsResponse>('/api/settings/digest', { method: 'PUT', body: changes });
}

export const agentTokensQuery = queryOptions({
  queryKey: ['agent-tokens'],
  queryFn: ({ signal }) => api<AgentTokenListResponse>('/api/agent-tokens', { signal }),
});

export interface NewAgentTokenInput {
  name: string;
  maySpend: boolean;
  /** The credits the token may use in a day. Needed for a token that may spend, and left out otherwise. */
  dailyCreditLimit?: number;
}

/** Makes a token. The answer carries its secret, which no later request returns. */
export function createAgentToken(input: NewAgentTokenInput) {
  return api<AgentTokenCreatedResponse>('/api/agent-tokens', { body: input });
}

export function revokeAgentToken(id: string) {
  return api(`/api/agent-tokens/${encodeURIComponent(id)}`, { method: 'DELETE' });
}

/**
 * Marks what a change to the watchlist touched as out of date: the list, the
 * app state, since the first competitor ends the sample data, and the usage
 * figures.
 */
export function watchlistChanged(client: QueryClient): Promise<void> {
  return Promise.all([
    client.invalidateQueries({ queryKey: competitorsQuery.queryKey }),
    client.invalidateQueries({ queryKey: [COMPETITOR_KEY] }),
    client.invalidateQueries({ queryKey: appStateQuery.queryKey }),
    client.invalidateQueries({ queryKey: usageQuery.queryKey }),
  ]).then(() => undefined);
}

/**
 * Marks everything as out of date after the key or its account changed. The
 * key decides whether the workspace reads its own data or the sample set.
 */
export function accountChanged(client: QueryClient): Promise<void> {
  return client.invalidateQueries();
}
