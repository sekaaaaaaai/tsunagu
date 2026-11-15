CREATE TABLE `cards` (
	`id` text PRIMARY KEY NOT NULL,
	`owner_id` text NOT NULL,
	`name` text NOT NULL,
	`company` text DEFAULT '' NOT NULL,
	`department` text DEFAULT '' NOT NULL,
	`role` text DEFAULT '' NOT NULL,
	`email` text DEFAULT '' NOT NULL,
	`phone` text DEFAULT '' NOT NULL,
	`met_on` text DEFAULT '' NOT NULL,
	`tag` text DEFAULT '' NOT NULL,
	`note` text DEFAULT '' NOT NULL,
	`search_text` text NOT NULL,
	`favorite` integer DEFAULT false NOT NULL,
	`image_key` text,
	`image_type` text,
	`version` integer DEFAULT 1 NOT NULL,
	`created_at` text NOT NULL,
	`updated_at` text NOT NULL
);
--> statement-breakpoint
CREATE INDEX `cards_owner_created` ON `cards` (`owner_id`,`created_at`,`id`);--> statement-breakpoint
CREATE INDEX `cards_owner_tag` ON `cards` (`owner_id`,`tag`);--> statement-breakpoint
CREATE TABLE `image_garbage` (
	`key` text PRIMARY KEY NOT NULL,
	`created_at` text NOT NULL
);
