CREATE TABLE downloads (
  gid TEXT PRIMARY KEY NOT NULL,
  source_type TEXT NOT NULL CHECK (source_type IN ('magnet', 'torrent')),
  name TEXT NOT NULL,
  status TEXT NOT NULL,
  total_bytes INTEGER NOT NULL DEFAULT 0 CHECK (total_bytes >= 0),
  completed_bytes INTEGER NOT NULL DEFAULT 0 CHECK (completed_bytes >= 0),
  download_speed INTEGER NOT NULL DEFAULT 0 CHECK (download_speed >= 0),
  error_code TEXT,
  error_message TEXT,
  directory TEXT,
  files_json TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
) STRICT;

CREATE INDEX downloads_updated_at_idx ON downloads(updated_at DESC);
