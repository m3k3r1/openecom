CREATE TABLE `balance_hold` (
	`id` text PRIMARY KEY NOT NULL,
	`workspace_id` text NOT NULL,
	`from_allowance` integer NOT NULL,
	`from_topup` integer NOT NULL,
	`period_end_at` integer,
	FOREIGN KEY (`workspace_id`) REFERENCES `workspace`(`id`) ON UPDATE no action ON DELETE cascade
);
--> statement-breakpoint
ALTER TABLE `billing_account` ADD `period_granted_micros` integer;