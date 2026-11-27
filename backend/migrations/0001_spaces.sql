CREATE TABLE spaces (
    id uuid PRIMARY KEY,
    owner_id uuid NOT NULL,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
    created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX spaces_owner_created_idx ON spaces(owner_id, created_at DESC);

CREATE TABLE scans (
    id uuid PRIMARY KEY,
    space_id uuid NOT NULL REFERENCES spaces(id) ON DELETE CASCADE,
    scene jsonb NOT NULL CHECK (jsonb_typeof(scene) = 'object'),
    created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE variants (
    id uuid PRIMARY KEY,
    scan_id uuid NOT NULL REFERENCES scans(id) ON DELETE CASCADE,
    title text NOT NULL CHECK (length(title) BETWEEN 1 AND 100),
    revision bigint NOT NULL DEFAULT 0 CHECK (revision >= 0),
    scene jsonb NOT NULL CHECK (jsonb_typeof(scene) = 'object'),
    updated_at timestamptz NOT NULL DEFAULT now()
);
