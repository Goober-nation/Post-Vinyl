CREATE TABLE download_providers (
    id TEXT PRIMARY KEY NOT NULL,
    position INTEGER NOT NULL UNIQUE CHECK (position >= 0),
    enabled INTEGER NOT NULL CHECK (enabled IN (0, 1)),
    settings_encrypted TEXT,
    CHECK (
        (id = 'slskd' AND settings_encrypted IS NULL)
        OR (id <> 'slskd' AND settings_encrypted IS NOT NULL)
    )
);

CREATE TABLE download_provider_attempts (
    request_id INTEGER NOT NULL REFERENCES requests(id) ON DELETE CASCADE,
    provider_id TEXT NOT NULL,
    outcome TEXT NOT NULL CHECK (outcome IN ('notFound', 'notDownloaded', 'badDownload')),
    retry_at INTEGER,
    PRIMARY KEY (request_id, provider_id)
);
