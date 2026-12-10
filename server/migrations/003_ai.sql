-- AI summaries and translations. Both are derived from the text, so editing the text removes them
-- (like segments). title_custom tells AI title suggestions apart from titles a person chose.
ALTER TABLE transcriptions
  ADD COLUMN IF NOT EXISTS title_custom BOOLEAN NOT NULL DEFAULT FALSE,
  ADD COLUMN IF NOT EXISTS summary TEXT,
  ADD COLUMN IF NOT EXISTS action_items JSONB,
  ADD COLUMN IF NOT EXISTS summary_language VARCHAR(16);

CREATE TABLE IF NOT EXISTS translations (
  id                BIGSERIAL PRIMARY KEY,
  transcription_id  BIGINT NOT NULL REFERENCES transcriptions (id) ON DELETE CASCADE,
  language          VARCHAR(16) NOT NULL,
  text              TEXT NOT NULL,
  -- Translated segment texts, same order and count as the transcription's segments (empty when it has none).
  segments          JSONB NOT NULL DEFAULT '[]',
  created_at        TIMESTAMPTZ NOT NULL DEFAULT now(),
  UNIQUE (transcription_id, language)
);
