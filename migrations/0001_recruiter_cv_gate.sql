PRAGMA foreign_keys = ON;

CREATE TABLE access_requests (
  id TEXT PRIMARY KEY,
  full_name TEXT NOT NULL,
  work_email TEXT NOT NULL,
  company TEXT NOT NULL,
  linkedin_url TEXT NOT NULL,
  job_url TEXT NOT NULL,
  status TEXT NOT NULL CHECK (status IN ('email_pending', 'review_pending', 'approved', 'rejected')),
  created_at INTEGER NOT NULL,
  verified_at INTEGER
);

CREATE INDEX access_requests_email_created
  ON access_requests (work_email, created_at);

CREATE TABLE access_tokens (
  id TEXT PRIMARY KEY,
  request_id TEXT NOT NULL REFERENCES access_requests(id) ON DELETE CASCADE,
  kind TEXT NOT NULL CHECK (kind IN ('email_code', 'approval', 'cv_download')),
  token_hash TEXT NOT NULL UNIQUE,
  expires_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  consumed_at INTEGER,
  created_at INTEGER NOT NULL
);

CREATE INDEX access_tokens_request_kind
  ON access_tokens (request_id, kind, created_at);

CREATE TABLE request_limits (
  subject_hash TEXT PRIMARY KEY,
  window_start INTEGER NOT NULL,
  request_count INTEGER NOT NULL
);
