CREATE TABLE `studio_mailing_flow_cancellations` (
	`workspace_id` text NOT NULL,
	`post_id` integer NOT NULL,
	`step_id` text NOT NULL,
	`updated_at` text NOT NULL,
	`actor_user_id` text NOT NULL,
	PRIMARY KEY(`workspace_id`, `post_id`, `step_id`)
);
