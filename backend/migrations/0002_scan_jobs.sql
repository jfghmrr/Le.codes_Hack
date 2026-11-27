-- The prototype tables of 0001 were never deployed. Spaces, scenes and
-- variants live in the LeCodes platform database; this database keeps only
-- scan jobs.
DROP TABLE IF EXISTS variants;
DROP TABLE IF EXISTS scans;
DROP TABLE IF EXISTS spaces;

CREATE TABLE scan_jobs (
    id uuid PRIMARY KEY,
    owner_sid text NOT NULL CHECK (length(owner_sid) BETWEEN 1 AND 128),
    owner_uid text CHECK (length(owner_uid) BETWEEN 1 AND 128),
    request_id uuid NOT NULL,
    -- sha256 of the canonical capture JSON and the frames' sha256 digests
    payload_digest text NOT NULL CHECK (payload_digest ~ '^[0-9a-f]{64}$'),
    capture jsonb NOT NULL CHECK (jsonb_typeof(capture) = 'object'),
    frames_total smallint NOT NULL CHECK (frames_total BETWEEN 1 AND 8),
    state text NOT NULL DEFAULT 'queued'
        CHECK (state IN ('queued', 'running', 'ready', 'failed', 'cancelled')),
    stage text
        CHECK (stage IN ('decode', 'segmentation', 'depth', 'geometry', 'registration', 'fusion')),
    attempts smallint NOT NULL DEFAULT 0 CHECK (attempts >= 0),
    not_before timestamptz NOT NULL DEFAULT now(),
    lease_until timestamptz,
    worker_id text,
    cancel_requested boolean NOT NULL DEFAULT false,
    result jsonb CHECK (jsonb_typeof(result) = 'object'),
    error_code text CHECK (error_code IN (
        'INVALID_INPUT', 'UNSUPPORTED_MEDIA', 'RECOGNITION_UNAVAILABLE', 'TIMEOUT', 'INTERNAL', 'CANCELLED'
    )),
    error_message text CHECK (length(error_message) <= 200),
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    originals_deleted_at timestamptz,
    expires_at timestamptz NOT NULL DEFAULT now() + interval '7 days',
    CONSTRAINT scan_jobs_request_unique UNIQUE (owner_sid, request_id),
    CONSTRAINT scan_jobs_leased_while_running
        CHECK ((state = 'running') = (worker_id IS NOT NULL AND lease_until IS NOT NULL)),
    CONSTRAINT scan_jobs_result_when_ready CHECK ((state = 'ready') = (result IS NOT NULL)),
    CONSTRAINT scan_jobs_finished_when_terminal
        CHECK ((state IN ('ready', 'failed', 'cancelled')) = (finished_at IS NOT NULL)),
    CONSTRAINT scan_jobs_code_when_unsuccessful
        CHECK (state NOT IN ('failed', 'cancelled') OR error_code IS NOT NULL),
    CONSTRAINT scan_jobs_stage_while_running CHECK (state = 'running' OR stage IS NULL)
);

-- Claiming: oldest queued job first, and running jobs whose lease ran out.
CREATE INDEX scan_jobs_queued_idx ON scan_jobs (created_at, id) WHERE state = 'queued';
CREATE INDEX scan_jobs_lease_idx ON scan_jobs (lease_until) WHERE state = 'running';
-- Owner lookups: quotas and the guest-to-account claim.
CREATE INDEX scan_jobs_guest_idx ON scan_jobs (owner_sid, created_at) WHERE owner_uid IS NULL;
CREATE INDEX scan_jobs_account_idx ON scan_jobs (owner_uid, created_at) WHERE owner_uid IS NOT NULL;
-- Retention.
CREATE INDEX scan_jobs_expires_idx ON scan_jobs (expires_at);
CREATE INDEX scan_jobs_originals_idx ON scan_jobs (finished_at)
    WHERE finished_at IS NOT NULL AND originals_deleted_at IS NULL;
