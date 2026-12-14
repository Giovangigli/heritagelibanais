CREATE TABLE `studio_mailing_flow_settings` (
	`workspace_id` text PRIMARY KEY NOT NULL,
	`rules_json` text NOT NULL,
	`revision` integer NOT NULL
);
