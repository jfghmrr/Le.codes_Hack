-- Upload log for the daily quota: deleting a scan must not give its slot back.
-- Holds owner ids and times only, no photos or results; garbage collection prunes rows older than two days.
CREATE TABLE scan_uploads (
    id bigserial PRIMARY KEY,
    owner_sid text NOT NULL,
    owner_uid text,
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX scan_uploads_uid_idx ON scan_uploads (owner_uid, created_at) WHERE owner_uid IS NOT NULL;
CREATE INDEX scan_uploads_sid_idx ON scan_uploads (owner_sid, created_at);
