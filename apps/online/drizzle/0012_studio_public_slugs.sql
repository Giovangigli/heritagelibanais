ALTER TABLE `studio_wordpress_publications` ADD `public_slug` text;--> statement-breakpoint
ALTER TABLE `studio_wordpress_publications` ADD `reserved` integer DEFAULT false NOT NULL;