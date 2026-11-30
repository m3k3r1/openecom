ALTER TABLE `competitor` ADD `page_details` text;--> statement-breakpoint
ALTER TABLE `competitor` ADD `page_details_read_at` integer;--> statement-breakpoint
ALTER TABLE `creative` ADD `version_count` integer;--> statement-breakpoint
ALTER TABLE `creative` ADD `format` text;--> statement-breakpoint
ALTER TABLE `creative` ADD `reached_countries` text DEFAULT '[]' NOT NULL;