CREATE TABLE IF NOT EXISTS events (
  site TEXT NOT NULL CHECK (site IN ('jewel', 'charlie', 'titan')),
  id TEXT NOT NULL,
  type TEXT NOT NULL CHECK (type IN ('page_view', 'outbound_click', 'quiz_filter', 'advisor_open', 'advisor_unanswered')),
  path TEXT NOT NULL,
  asin TEXT,
  placement TEXT,
  received_at INTEGER NOT NULL,
  PRIMARY KEY (site, id)
) STRICT;

CREATE INDEX IF NOT EXISTS events_received_at_idx ON events (received_at);
CREATE INDEX IF NOT EXISTS events_site_received_at_idx ON events (site, received_at);
