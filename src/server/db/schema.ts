// The tables of the product. After a change here, run `pnpm db:generate` and
// commit the migration it writes into drizzle/.
//
// Conventions:
// - A primary key is a random UUID in text, unless a table has one row per
//   workspace or is keyed by content.
// - A time is a whole number of milliseconds since 1970, in a column that ends
//   in `_at`. No time has a default, so the code that writes a row says when.
// - Money is a whole number of millionths of a dollar, in a column that ends in
//   `_micros`. A product price is the decimal text the data source returned.
// - Every table a user can read has `workspace_id`, or reaches it through its
//   competitor. Deleting a workspace or a competitor deletes what belongs to it.
// - Code names say "creative" for an ad and "page" or "brand" for the party
//   that runs it, because a browser blocker hides anything named like an ad.
//
// The sign-in tables are not here. A user is a plain `user_id` with no foreign key.

import { sql } from 'drizzle-orm';
import { index, integer, real, sqliteTable, text, uniqueIndex } from 'drizzle-orm/sqlite-core';
import type { PageDetails, ProductOption, ProductVariantDetail } from '../../shared/types';

const id = () =>
  text('id')
    .primaryKey()
    .$defaultFn(() => crypto.randomUUID());

const workspaceRef = () =>
  text('workspace_id')
    .notNull()
    .references(() => workspace.id, { onDelete: 'cascade' });

const competitorRef = () =>
  text('competitor_id')
    .notNull()
    .references(() => competitor.id, { onDelete: 'cascade' });

const creativeRef = () =>
  text('creative_id')
    .notNull()
    .references(() => creative.id, { onDelete: 'cascade' });

/** What a product check found. `unknown` is a product that was never checked. */
export const PRODUCT_STATES = [
  'unknown',
  'available',
  'out_of_stock',
  'removed',
  'unreadable',
  'not_shopify',
] as const;

/** Who caused a request to the data source: a signed-in user, the scheduler, or an agent token. */
export const ACTOR_KINDS = ['user', 'schedule', 'token'] as const;

export const workspace = sqliteTable('workspace', {
  id: id(),
  name: text('name').notNull(),
  /** An IANA time zone name. Digest send times are read in it. */
  timeZone: text('time_zone').notNull().default('UTC'),
  /** The workspace's Vexqo API key, encrypted. Null when none was entered. */
  vexqoKeyEncrypted: text('vexqo_key_encrypted'),
  /** Why refreshes are stopped, or `ok`. */
  creditState: text('credit_state', { enum: ['ok', 'key_refused', 'out_of_credits'] })
    .notNull()
    .default('ok'),
  /** The credits the refused request needed, when the state is `out_of_credits`. */
  creditsNeeded: integer('credits_needed'),
  creditStateAt: integer('credit_state_at'),
  /** When the Vexqo account (limits and price list) was last read. */
  accountReadAt: integer('account_read_at'),
  createdAt: integer('created_at').notNull(),
});

export const workspaceMember = sqliteTable(
  'workspace_member',
  {
    id: id(),
    workspaceId: workspaceRef(),
    /** The sign-in user. Those tables are generated apart from this file, so there is no foreign key. */
    userId: text('user_id').notNull(),
    role: text('role', { enum: ['admin'] })
      .notNull()
      .default('admin'),
  },
  (table) => [
    uniqueIndex('workspace_member_user_unique').on(table.userId),
    index('workspace_member_workspace_idx').on(table.workspaceId),
  ],
);

export const competitor = sqliteTable(
  'competitor',
  {
    id: id(),
    workspaceId: workspaceRef(),
    name: text('name').notNull(),
    storeDomain: text('store_domain'),
    /** The id of the page in Meta's library. Null until a page is matched. */
    pageId: text('page_id'),
    pageName: text('page_name'),
    pageProfileUrl: text('page_profile_url'),
    /**
     * What Meta's library says about the page, such as its likes, its
     * Instagram account, its owner and where it is managed from. Null until a
     * refresh has read it.
     */
    pageDetails: text('page_details', { mode: 'json' }).$type<Omit<PageDetails, 'readAt'>>(),
    /** When a refresh last read `pageDetails`. */
    pageDetailsReadAt: integer('page_details_read_at'),
    /** A two-letter country code, or `ALL`. */
    country: text('country').notNull().default('ALL'),
    /** `needs_page` is a competitor saved by store address with no page found. It is never scheduled. */
    state: text('state', { enum: ['active', 'paused', 'needs_page'] }).notNull(),
    /** Whether the first load also reads the creatives that already stopped. */
    loadStoppedCreatives: integer('load_stopped_creatives', { mode: 'boolean' }).notNull().default(true),
    storePlatform: text('store_platform', { enum: ['unknown', 'shopify', 'not_shopify'] })
      .notNull()
      .default('unknown'),
    /** When a store marked `not_shopify` was last tried again. */
    storePlatformRetriedAt: integer('store_platform_retried_at'),
    refreshIntervalHours: integer('refresh_interval_hours').notNull().default(24),
    nextRunAt: integer('next_run_at'),
    /** Set while a run holds the competitor. A lease in the past is free to claim. */
    leaseExpiresAt: integer('lease_expires_at'),
    lastSuccessAt: integer('last_success_at'),
    /** Runs in a row that were missed or incomplete. */
    missedRuns: integer('missed_runs').notNull().default(0),
    firstLoadDone: integer('first_load_done', { mode: 'boolean' }).notNull().default(false),
    staleNotifiedAt: integer('stale_notified_at'),
    /** The agent token that added the competitor. Null for one a user added. */
    addedByTokenId: text('added_by_token_id').references(() => agentToken.id, { onDelete: 'set null' }),
    /**
     * The credits the first load was estimated to cost when a token added the
     * competitor. They count against that token's daily limit until the first
     * load is done, and that load is recorded under the token. Null for a
     * first load that no token asked for.
     */
    firstLoadReservedCredits: integer('first_load_reserved_credits'),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    // Rows with no page do not collide here, because SQLite treats each NULL as distinct.
    uniqueIndex('competitor_workspace_page_unique').on(table.workspaceId, table.pageId),
    // Several pages can sell through one store, so the store is unique only
    // among competitors that have no page yet.
    uniqueIndex('competitor_workspace_store_unique')
      .on(table.workspaceId, table.storeDomain)
      .where(sql`${table.pageId} IS NULL`),
    index('competitor_due_idx').on(table.state, table.nextRunAt),
  ],
);

export const creative = sqliteTable(
  'creative',
  {
    id: id(),
    competitorId: competitorRef(),
    workspaceId: workspaceRef(),
    libraryId: text('library_id').notNull(),
    state: text('state', { enum: ['live', 'missing', 'stopped'] }).notNull(),
    /** The start time the library reports. */
    startedAt: integer('started_at'),
    stoppedAt: integer('stopped_at'),
    /** `observed` when a refresh saw the stop, `library` when the library gave the date. */
    stoppedSource: text('stopped_source', { enum: ['observed', 'library'] }),
    firstSeenAt: integer('first_seen_at').notNull(),
    lastSeenAt: integer('last_seen_at').notNull(),
    missingSince: integer('missing_since'),
    /** Runs on which a lookup said it still runs while complete reads missed it. */
    stillRunningLookups: integer('still_running_lookups').notNull().default(0),
    text: text('text'),
    title: text('title'),
    description: text('description'),
    callToAction: text('call_to_action'),
    platforms: text('platforms', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** How many creatives the library groups with this one, itself included. Null when it did not say. */
    versionCount: integer('version_count'),
    /**
     * The id of the group the library puts the creative in with its versions.
     * The creatives of one group show the same thing, each with a library id
     * of its own. Null when the library gave none, and until a read of the
     * running creatives has stored it. A creative with none is a group of its
     * own.
     */
    versionGroupId: text('version_group_id'),
    /** The library's name for the format, such as `IMAGE`, `VIDEO` or `DCO`. Null when it gave none. */
    format: text('format'),
    /** The two-letter codes of the countries the library says the creative reached. */
    reachedCountries: text('reached_countries', { mode: 'json' }).$type<string[]>().notNull().default([]),
    /** True for a creative recorded by the first load of its competitor. */
    isBaseline: integer('is_baseline', { mode: 'boolean' }).notNull().default(false),
  },
  (table) => [
    uniqueIndex('creative_competitor_library_unique').on(table.competitorId, table.libraryId),
    index('creative_competitor_state_idx').on(table.competitorId, table.state),
    index('creative_workspace_idx').on(table.workspaceId),
  ],
);

export const product = sqliteTable(
  'product',
  {
    id: id(),
    competitorId: competitorRef(),
    workspaceId: workspaceRef(),
    /** The normalised product address. Every link to the product maps to it. */
    url: text('url').notNull(),
    storeDomain: text('store_domain').notNull(),
    handle: text('handle').notNull(),
    title: text('title'),
    imageUrl: text('image_url'),
    state: text('state', { enum: PRODUCT_STATES }).notNull().default('unknown'),
    currency: text('currency'),
    lowestPrice: text('lowest_price'),
    highestPrice: text('highest_price'),
    compareAtPrice: text('compare_at_price'),
    available: integer('available', { mode: 'boolean' }),
    lastCheckedAt: integer('last_checked_at'),
    /** The last check that read the product, as opposed to one that failed. */
    lastObservedAt: integer('last_observed_at'),
    // What the store's Shopify data said about the product at the last check
    // that read it. Every read replaces all of it, and all of it is null until
    // a read has stored it. Each list is cut at a number and each text at a
    // length, in ../tracker/products.ts.
    brand: text('brand'),
    /** What the store files the product under, such as "Backpacks". */
    productType: text('product_type'),
    /** The store's description as plain text. */
    description: text('description'),
    tags: text('tags', { mode: 'json' }).$type<string[]>(),
    options: text('options', { mode: 'json' }).$type<ProductOption[]>(),
    variants: text('variants', { mode: 'json' }).$type<ProductVariantDetail[]>(),
    /** How many variants the store listed, which is more than `variants` holds when that list was cut. */
    variantCount: integer('variant_count'),
    /** The addresses of the product's first images. */
    imageUrls: text('image_urls', { mode: 'json' }).$type<string[]>(),
    /** The rating the store shows, on its own scale. Null when it publishes none. */
    rating: real('rating'),
    reviewCount: integer('review_count'),
  },
  (table) => [
    uniqueIndex('product_competitor_url_unique').on(table.competitorId, table.url),
    index('product_workspace_idx').on(table.workspaceId),
  ],
);

export const creativeLink = sqliteTable(
  'creative_link',
  {
    id: id(),
    creativeId: creativeRef(),
    position: integer('position').notNull(),
    destinationUrl: text('destination_url').notNull(),
    kind: text('kind', { enum: ['product', 'not_product', 'other_store'] }).notNull(),
    productId: text('product_id').references(() => product.id, { onDelete: 'set null' }),
  },
  (table) => [
    uniqueIndex('creative_link_creative_position_unique').on(table.creativeId, table.position),
    index('creative_link_product_idx').on(table.productId),
  ],
);

/**
 * A stored file, keyed by the hash of its content. It has no workspace: one
 * file can serve several competitors, so nothing here deletes it.
 */
export const mediaFile = sqliteTable('media_file', {
  hash: text('hash').primaryKey(),
  contentType: text('content_type').notNull(),
  sizeBytes: integer('size_bytes').notNull(),
  kind: text('kind', { enum: ['image', 'video'] }).notNull(),
});

export const creativeMedia = sqliteTable(
  'creative_media',
  {
    id: id(),
    creativeId: creativeRef(),
    position: integer('position').notNull(),
    role: text('role', { enum: ['image', 'video', 'poster'] }).notNull(),
    /** The source address with the CDN's signing parameters removed. It stays the same when the link is renewed. */
    sourceKey: text('source_key').notNull(),
    /** The last full source address seen. */
    sourceUrl: text('source_url').notNull(),
    // No delete action: a file that a creative still shows cannot be deleted.
    mediaHash: text('media_hash').references(() => mediaFile.hash),
    state: text('state', { enum: ['stored', 'missing', 'not_stored'] }).notNull(),
  },
  (table) => [
    uniqueIndex('creative_media_creative_position_role_unique').on(table.creativeId, table.position, table.role),
    index('creative_media_hash_idx').on(table.mediaHash),
  ],
);

export const priceObservation = sqliteTable(
  'price_observation',
  {
    id: id(),
    productId: text('product_id')
      .notNull()
      .references(() => product.id, { onDelete: 'cascade' }),
    observedAt: integer('observed_at').notNull(),
    /** A price is compared only with an earlier price in the same currency. */
    currency: text('currency'),
    lowestPrice: text('lowest_price'),
    highestPrice: text('highest_price'),
    compareAtPrice: text('compare_at_price'),
    available: integer('available', { mode: 'boolean' }),
    state: text('state', { enum: PRODUCT_STATES }).notNull(),
  },
  (table) => [index('price_observation_product_time_idx').on(table.productId, table.observedAt)],
);

export const timelineEvent = sqliteTable(
  'timeline_event',
  {
    id: id(),
    competitorId: competitorRef(),
    workspaceId: workspaceRef(),
    type: text('type', {
      enum: ['creative_started', 'creative_stopped', 'price_changed', 'availability_changed'],
    }).notNull(),
    /** When the change happened, by the library's own date where it has one. */
    happenedAt: integer('happened_at').notNull(),
    /** When a refresh found the change. */
    observedAt: integer('observed_at').notNull(),
    /** True for an event recorded by the first load. Digests leave these out. */
    isBaseline: integer('is_baseline', { mode: 'boolean' }).notNull().default(false),
    /** True for a start of a creative that had stopped before. */
    isRestart: integer('is_restart', { mode: 'boolean' }).notNull().default(false),
    creativeId: text('creative_id').references(() => creative.id, { onDelete: 'cascade' }),
    productId: text('product_id').references(() => product.id, { onDelete: 'cascade' }),
    beforeValue: text('before_value', { mode: 'json' }).$type<Record<string, unknown>>(),
    afterValue: text('after_value', { mode: 'json' }).$type<Record<string, unknown>>(),
    /** Names the change, so a stage that runs twice writes the event once. */
    dedupeKey: text('dedupe_key').notNull(),
  },
  (table) => [
    // Unique within a competitor, not across the table: two workspaces can
    // follow the same page, and their events may then share a key.
    uniqueIndex('timeline_event_competitor_dedupe_unique').on(table.competitorId, table.dedupeKey),
    index('timeline_event_competitor_time_idx').on(table.competitorId, table.happenedAt),
    index('timeline_event_workspace_observed_idx').on(table.workspaceId, table.observedAt),
    index('timeline_event_creative_idx').on(table.creativeId),
    index('timeline_event_product_idx').on(table.productId),
  ],
);

export const agentToken = sqliteTable(
  'agent_token',
  {
    id: id(),
    workspaceId: workspaceRef(),
    name: text('name').notNull(),
    /** A hash of the token. The token itself is shown once and never stored. */
    tokenHash: text('token_hash').notNull(),
    /** Whether the token may cause requests that cost credits. */
    maySpend: integer('may_spend', { mode: 'boolean' }).notNull().default(false),
    dailyCreditLimit: integer('daily_credit_limit'),
    createdAt: integer('created_at').notNull(),
    lastUsedAt: integer('last_used_at'),
    revokedAt: integer('revoked_at'),
  },
  (table) => [
    uniqueIndex('agent_token_hash_unique').on(table.tokenHash),
    index('agent_token_workspace_idx').on(table.workspaceId),
  ],
);

export const refreshRun = sqliteTable(
  'refresh_run',
  {
    id: id(),
    competitorId: competitorRef(),
    kind: text('kind', { enum: ['first_load', 'refresh'] }).notNull(),
    state: text('state', { enum: ['running', 'complete', 'partial', 'failed', 'skipped'] }).notNull(),
    stage: text('stage'),
    stageProgress: text('stage_progress', { mode: 'json' }).$type<Record<string, unknown>>(),
    startedAt: integer('started_at').notNull(),
    finishedAt: integer('finished_at'),
    errorKind: text('error_kind'),
    errorDetail: text('error_detail'),
    creditsUsed: integer('credits_used').notNull().default(0),
    actorKind: text('actor_kind', { enum: ACTOR_KINDS }).notNull(),
    /** The token, when the actor is one. */
    agentTokenId: text('agent_token_id').references(() => agentToken.id, { onDelete: 'set null' }),
  },
  (table) => [index('refresh_run_competitor_time_idx').on(table.competitorId, table.startedAt)],
);

export const usageEntry = sqliteTable(
  'usage_entry',
  {
    id: id(),
    workspaceId: workspaceRef(),
    // Usage outlives the competitor it was spent on.
    competitorId: text('competitor_id').references(() => competitor.id, { onDelete: 'set null' }),
    route: text('route').notNull(),
    credits: integer('credits').notNull(),
    /** The request id the data source returned. */
    requestId: text('request_id'),
    actorKind: text('actor_kind', { enum: ACTOR_KINDS }).notNull(),
    agentTokenId: text('agent_token_id').references(() => agentToken.id, { onDelete: 'set null' }),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    index('usage_entry_workspace_time_idx').on(table.workspaceId, table.createdAt),
    index('usage_entry_token_time_idx').on(table.agentTokenId, table.createdAt),
    index('usage_entry_competitor_idx').on(table.competitorId),
  ],
);

export const digestSettings = sqliteTable('digest_settings', {
  workspaceId: text('workspace_id')
    .primaryKey()
    .references(() => workspace.id, { onDelete: 'cascade' }),
  frequency: text('frequency', { enum: ['off', 'daily', 'weekly'] })
    .notNull()
    .default('off'),
  /** The hour of the day to send at, 0 to 23, in the workspace's time zone. */
  sendHour: integer('send_hour').notNull().default(8),
  /** The day a weekly digest goes out: 1 is Monday and 7 is Sunday. */
  weekday: integer('weekday').notNull().default(1),
  emailEnabled: integer('email_enabled', { mode: 'boolean' }).notNull().default(false),
  emailAddress: text('email_address'),
  slackEnabled: integer('slack_enabled', { mode: 'boolean' }).notNull().default(false),
  slackWebhookEncrypted: text('slack_webhook_encrypted'),
  /** Events observed up to this time have gone out by email. */
  emailWatermarkAt: integer('email_watermark_at'),
  slackWatermarkAt: integer('slack_watermark_at'),
});

export const digestDelivery = sqliteTable(
  'digest_delivery',
  {
    id: id(),
    workspaceId: workspaceRef(),
    channel: text('channel', { enum: ['email', 'slack'] }).notNull(),
    state: text('state', { enum: ['sent', 'failed'] }).notNull(),
    failureKind: text('failure_kind'),
    /** The watermark the digest covered events up to. */
    watermarkAt: integer('watermark_at').notNull(),
    attemptedAt: integer('attempted_at').notNull(),
    sentAt: integer('sent_at'),
  },
  (table) => [index('digest_delivery_workspace_time_idx').on(table.workspaceId, table.attemptedAt)],
);

export const billingAccount = sqliteTable(
  'billing_account',
  {
    workspaceId: text('workspace_id')
      .primaryKey()
      .references(() => workspace.id, { onDelete: 'cascade' }),
    customerId: text('customer_id'),
    subscriptionId: text('subscription_id'),
    tier: text('tier'),
    subscriptionState: text('subscription_state', { enum: ['none', 'active', 'ended'] })
      .notNull()
      .default('none'),
    periodEndAt: integer('period_end_at'),
    /** What is left of the period's allowance. */
    allowanceMicros: integer('allowance_micros').notNull().default(0),
    /** Highest allowance granted in this period, even after a plan change. */
    periodGrantedMicros: integer('period_granted_micros'),
    /** What is left of the top-ups the workspace bought. */
    topupMicros: integer('topup_micros').notNull().default(0),
  },
  // A payment event names only a customer, so a customer maps to one workspace.
  (table) => [uniqueIndex('billing_account_customer_unique').on(table.customerId)],
);

export const balanceEntry = sqliteTable(
  'balance_entry',
  {
    id: id(),
    workspaceId: workspaceRef(),
    kind: text('kind', { enum: ['grant', 'topup', 'hold', 'settle', 'release', 'adjustment'] }).notNull(),
    /** Positive adds to the balance and negative takes from it. */
    amountMicros: integer('amount_micros').notNull(),
    /** Names what caused the change, so the same invoice or request is never applied twice. */
    reference: text('reference').notNull(),
    createdAt: integer('created_at').notNull(),
  },
  (table) => [
    uniqueIndex('balance_entry_reference_unique').on(table.reference),
    index('balance_entry_workspace_time_idx').on(table.workspaceId, table.createdAt),
  ],
);

/** Pending request reservations, recovered before the server accepts work. */
export const balanceHold = sqliteTable('balance_hold', {
  id: text('id').primaryKey(),
  workspaceId: workspaceRef(),
  fromAllowance: integer('from_allowance').notNull(),
  fromTopup: integer('from_topup').notNull(),
  periodEndAt: integer('period_end_at'),
});
