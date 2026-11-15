CREATE TABLE `drafts` (
	`owner_id` text PRIMARY KEY NOT NULL,
	`id` text NOT NULL,
	`card_id` text,
	`card_version` integer,
	`fields_json` text NOT NULL,
	`version` integer DEFAULT 1 NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cards_owner_name` ON `cards` (`owner_id`,`name`,`id`);--> statement-breakpoint
CREATE INDEX `cards_owner_company` ON `cards` (`owner_id`,`company`,`id`);--> statement-breakpoint
CREATE INDEX `cards_owner_met_on` ON `cards` (`owner_id`,`met_on`,`id`);