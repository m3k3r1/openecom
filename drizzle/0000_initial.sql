CREATE TABLE `agent_token` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`token_hash` text NOT NULL,
	`may_spend` integer DEFAULT false NOT NULL,
	`daily_credit_limit` integer,
	`created_at` integer NOT NULL,
	`last_used_at` integer,
	`revoked_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `agent_token_hash_unique` ON `agent_token` (`token_hash`);--> statement-breakpoint
CREATE INDEX `agent_token_workspace_idx` ON `agent_token` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `balance_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`kind` text NOT NULL,
	`amount_micros` integer NOT NULL,
	`reference` text NOT NULL,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `balance_entry_reference_unique` ON `balance_entry` (`reference`);--> statement-breakpoint
CREATE INDEX `balance_entry_workspace_time_idx` ON `balance_entry` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE TABLE `billing_account` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`customer_id` text,
	`subscription_id` text,
	`tier` text,
	`subscription_state` text DEFAULT 'none' NOT NULL,
	`period_end_at` integer,
	`allowance_micros` integer DEFAULT 0 NOT NULL,
	`topup_micros` integer DEFAULT 0 NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `billing_account_customer_unique` ON `billing_account` (`customer_id`);--> statement-breakpoint
CREATE TABLE `competitor` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`name` text NOT NULL,
	`store_domain` text,
	`page_id` text,
	`page_name` text,
	`page_profile_url` text,
	`country` text DEFAULT 'ALL' NOT NULL,
	`state` text NOT NULL,
	`load_stopped_creatives` integer DEFAULT true NOT NULL,
	`store_platform` text DEFAULT 'unknown' NOT NULL,
	`store_platform_retried_at` integer,
	`refresh_interval_hours` integer DEFAULT 24 NOT NULL,
	`next_run_at` integer,
	`lease_expires_at` integer,
	`last_success_at` integer,
	`missed_runs` integer DEFAULT 0 NOT NULL,
	`first_load_done` integer DEFAULT false NOT NULL,
	`stale_notified_at` integer,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `competitor_workspace_page_unique` ON `competitor` (`workspace_id`,`page_id`);--> statement-breakpoint
CREATE UNIQUE INDEX `competitor_workspace_store_unique` ON `competitor` (`workspace_id`,`store_domain`) WHERE "competitor"."page_id" IS NULL;--> statement-breakpoint
CREATE INDEX `competitor_due_idx` ON `competitor` (`state`,`next_run_at`);--> statement-breakpoint
CREATE TABLE `creative` (
	`id` text PRIMARY KEY NOT NULL,
	`competitor_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`library_id` text NOT NULL,
	`state` text NOT NULL,
	`started_at` integer,
	`stopped_at` integer,
	`stopped_source` text,
	`first_seen_at` integer NOT NULL,
	`last_seen_at` integer NOT NULL,
	`missing_since` integer,
	`still_running_lookups` integer DEFAULT 0 NOT NULL,
	`text` text,
	`title` text,
	`description` text,
	`call_to_action` text,
	`platforms` text DEFAULT '[]' NOT NULL,
	`is_baseline` integer DEFAULT false NOT NULL,
	FOREIGN KEY (`competitor_id`) REFERENCES `competitor`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `creative_competitor_library_unique` ON `creative` (`competitor_id`,`library_id`);--> statement-breakpoint
CREATE INDEX `creative_competitor_state_idx` ON `creative` (`competitor_id`,`state`);--> statement-breakpoint
CREATE INDEX `creative_workspace_idx` ON `creative` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `creative_link` (
	`id` text PRIMARY KEY NOT NULL,
	`creative_id` text NOT NULL,
	`position` integer NOT NULL,
	`destination_url` text NOT NULL,
	`kind` text NOT NULL,
	`product_id` text,
	FOREIGN KEY (`creative_id`) REFERENCES `creative`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE UNIQUE INDEX `creative_link_creative_position_unique` ON `creative_link` (`creative_id`,`position`);--> statement-breakpoint
CREATE INDEX `creative_link_product_idx` ON `creative_link` (`product_id`);--> statement-breakpoint
CREATE TABLE `creative_media` (
	`id` text PRIMARY KEY NOT NULL,
	`creative_id` text NOT NULL,
	`position` integer NOT NULL,
	`role` text NOT NULL,
	`source_key` text NOT NULL,
	`source_url` text NOT NULL,
	`media_hash` text,
	`state` text NOT NULL,
	FOREIGN KEY (`creative_id`) REFERENCES `creative`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`media_hash`) REFERENCES `media_file`(`hash`) ON UPDATE no action ON DELETE no action
);
--> statement-breakpoint
CREATE UNIQUE INDEX `creative_media_creative_position_role_unique` ON `creative_media` (`creative_id`,`position`,`role`);--> statement-breakpoint
CREATE INDEX `creative_media_hash_idx` ON `creative_media` (`media_hash`);--> statement-breakpoint
CREATE TABLE `digest_delivery` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`channel` text NOT NULL,
	`state` text NOT NULL,
	`failure_kind` text,
	`watermark_at` integer NOT NULL,
	`attempted_at` integer NOT NULL,
	`sent_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `digest_delivery_workspace_time_idx` ON `digest_delivery` (`workspace_id`,`attempted_at`);--> statement-breakpoint
CREATE TABLE `digest_settings` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`frequency` text DEFAULT 'off' NOT NULL,
	`send_hour` integer DEFAULT 8 NOT NULL,
	`weekday` integer DEFAULT 1 NOT NULL,
	`email_enabled` integer DEFAULT false NOT NULL,
	`email_address` text,
	`slack_enabled` integer DEFAULT false NOT NULL,
	`slack_webhook_encrypted` text,
	`email_watermark_at` integer,
	`slack_watermark_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE TABLE `media_file` (
	`hash` text PRIMARY KEY NOT NULL,
	`content_type` text NOT NULL,
	`size_bytes` integer NOT NULL,
	`kind` text NOT NULL
);
--> statement-breakpoint
CREATE TABLE `price_observation` (
	`id` text PRIMARY KEY NOT NULL,
	`product_id` text NOT NULL,
	`observed_at` integer NOT NULL,
	`currency` text,
	`lowest_price` text,
	`highest_price` text,
	`compare_at_price` text,
	`available` integer,
	`state` text NOT NULL,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE INDEX `price_observation_product_time_idx` ON `price_observation` (`product_id`,`observed_at`);--> statement-breakpoint
CREATE TABLE `product` (
	`id` text PRIMARY KEY NOT NULL,
	`competitor_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`url` text NOT NULL,
	`store_domain` text NOT NULL,
	`handle` text NOT NULL,
	`title` text,
	`image_url` text,
	`state` text DEFAULT 'unknown' NOT NULL,
	`currency` text,
	`lowest_price` text,
	`highest_price` text,
	`compare_at_price` text,
	`available` integer,
	`last_checked_at` integer,
	`last_observed_at` integer,
	FOREIGN KEY (`competitor_id`) REFERENCES `competitor`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `product_competitor_url_unique` ON `product` (`competitor_id`,`url`);--> statement-breakpoint
CREATE INDEX `product_workspace_idx` ON `product` (`workspace_id`);--> statement-breakpoint
CREATE TABLE `refresh_run` (
	`id` text PRIMARY KEY NOT NULL,
	`competitor_id` text NOT NULL,
	`kind` text NOT NULL,
	`state` text NOT NULL,
	`stage` text,
	`stage_progress` text,
	`started_at` integer NOT NULL,
	`finished_at` integer,
	`error_kind` text,
	`error_detail` text,
	`credits_used` integer DEFAULT 0 NOT NULL,
	`actor_kind` text NOT NULL,
	`agent_token_id` text,
	FOREIGN KEY (`competitor_id`) REFERENCES `competitor`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`agent_token_id`) REFERENCES `agent_token`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `refresh_run_competitor_time_idx` ON `refresh_run` (`competitor_id`,`started_at`);--> statement-breakpoint
CREATE TABLE `timeline_event` (
	`id` text PRIMARY KEY NOT NULL,
	`competitor_id` text NOT NULL,
	`workspace_id` text NOT NULL,
	`type` text NOT NULL,
	`happened_at` integer NOT NULL,
	`observed_at` integer NOT NULL,
	`is_baseline` integer DEFAULT false NOT NULL,
	`is_restart` integer DEFAULT false NOT NULL,
	`creative_id` text,
	`product_id` text,
	`before_value` text,
	`after_value` text,
	`dedupe_key` text NOT NULL,
	FOREIGN KEY (`competitor_id`) REFERENCES `competitor`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`creative_id`) REFERENCES `creative`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`product_id`) REFERENCES `product`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `timeline_event_competitor_dedupe_unique` ON `timeline_event` (`competitor_id`,`dedupe_key`);--> statement-breakpoint
CREATE INDEX `timeline_event_competitor_time_idx` ON `timeline_event` (`competitor_id`,`happened_at`);--> statement-breakpoint
CREATE INDEX `timeline_event_workspace_observed_idx` ON `timeline_event` (`workspace_id`,`observed_at`);--> statement-breakpoint
CREATE INDEX `timeline_event_creative_idx` ON `timeline_event` (`creative_id`);--> statement-breakpoint
CREATE INDEX `timeline_event_product_idx` ON `timeline_event` (`product_id`);--> statement-breakpoint
CREATE TABLE `usage_entry` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`competitor_id` text,
	`route` text NOT NULL,
	`credits` integer NOT NULL,
	`request_id` text,
	`actor_kind` text NOT NULL,
	`agent_token_id` text,
	`created_at` integer NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade,
	FOREIGN KEY (`competitor_id`) REFERENCES `competitor`(`id`) ON UPDATE no action ON DELETE set null,
	FOREIGN KEY (`agent_token_id`) REFERENCES `agent_token`(`id`) ON UPDATE no action ON DELETE set null
);
--> statement-breakpoint
CREATE INDEX `usage_entry_workspace_time_idx` ON `usage_entry` (`workspace_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_entry_token_time_idx` ON `usage_entry` (`agent_token_id`,`created_at`);--> statement-breakpoint
CREATE INDEX `usage_entry_competitor_idx` ON `usage_entry` (`competitor_id`);--> statement-breakpoint
CREATE TABLE `workspace` (
	`id` text PRIMARY KEY NOT NULL,
	`name` text NOT NULL,
	`time_zone` text DEFAULT 'UTC' NOT NULL,
	`vexqo_key_encrypted` text,
	`credit_state` text DEFAULT 'ok' NOT NULL,
	`credits_needed` integer,
	`credit_state_at` integer,
	`account_read_at` integer,
	`created_at` integer NOT NULL
);
--> statement-breakpoint
CREATE TABLE `workspace_member` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`user_id` text NOT NULL,
	`role` text DEFAULT 'admin' NOT NULL,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
CREATE UNIQUE INDEX `workspace_member_user_unique` ON `workspace_member` (`user_id`);--> statement-breakpoint
CREATE INDEX `workspace_member_workspace_idx` ON `workspace_member` (`workspace_id`);