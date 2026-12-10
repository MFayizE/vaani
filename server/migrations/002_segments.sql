-- One row per finalized utterance, with its position in the recording. Used for timestamped views and
-- subtitle export. Editing a transcription's text removes its segments (they would no longer match).
CREATE TABLE IF NOT EXISTS segments (
  id                BIGSERIAL PRIMARY KEY,
  transcription_id  BIGINT NOT NULL REFERENCES transcriptions (id) ON DELETE CASCADE,
  idx               INTEGER NOT NULL,
  start_ms          INTEGER NOT NULL CHECK (start_ms >= 0),
  end_ms            INTEGER NOT NULL CHECK (end_ms >= start_ms),
  text              TEXT NOT NULL,
  speaker           VARCHAR(16),
  UNIQUE (transcription_id, idx)
);
