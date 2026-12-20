CREATE TABLE studio_mailing_flow_dates (
  workspace_id text NOT NULL,
  post_id integer NOT NULL,
  step_id text NOT NULL,
  scheduled_day text NOT NULL,
  PRIMARY KEY (workspace_id, post_id, step_id)
);
