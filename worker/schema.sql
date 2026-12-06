-- D1 schema for the Worker port.
--
-- One row per title. A title with a single file keeps it inline; titles with
-- several files (series, multi-copy movies) store them in `videos` as JSON
-- chunks of 100, because one row with every episode of a long series exceeds
-- D1's ~100 KB statement size limit.

-- Re-seeding replaces everything, so apply is repeatable.
DROP TABLE IF EXISTS videos;
DROP TABLE IF EXISTS titles;

CREATE TABLE IF NOT EXISTS titles (
    id TEXT PRIMARY KEY,
    type TEXT NOT NULL,
    name TEXT NOT NULL,
    norm TEXT NOT NULL,
    original_name TEXT,
    year INTEGER,
    category TEXT,
    size INTEGER,
    poster TEXT,
    background TEXT,
    url TEXT,
    filename TEXT,
    video_count INTEGER NOT NULL DEFAULT 0
);

CREATE INDEX IF NOT EXISTS idx_titles_type_norm ON titles (type, norm);
CREATE INDEX IF NOT EXISTS idx_titles_type_year ON titles (type, year);
CREATE INDEX IF NOT EXISTS idx_titles_url ON titles (url);

CREATE TABLE IF NOT EXISTS videos (
    item_id TEXT NOT NULL,
    chunk INTEGER NOT NULL,
    data TEXT NOT NULL,
    PRIMARY KEY (item_id, chunk)
);
