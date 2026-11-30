-- Схема базы «Мои делишки» (Supabase Postgres). Даты — timestamptz (UTC).

-- повторяющиеся дела: шаблоны; ближайшие экземпляры материализуются в events
CREATE TABLE IF NOT EXISTS recurring_events (
  id SERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  title TEXT NOT NULL,
  emoji TEXT DEFAULT '📌',
  weekday INT,                              -- 0..6, может быть NULL (daily/monthly/yearly)
  time TEXT,                                -- 'HH:MM' местное время чата
  remind_offset_minutes INT NOT NULL DEFAULT 0, -- -1: отключено; 0: в момент; >0: за N минут
  frequency TEXT NOT NULL DEFAULT 'weekly', -- daily | weekly | monthly | yearly
  month_day INT,
  month INT,
  day_before BOOLEAN NOT NULL DEFAULT FALSE, -- второе напоминание накануне в 12:00 (дни рождения)
  created_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

CREATE TABLE IF NOT EXISTS events (
  id SERIAL PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  title TEXT NOT NULL,
  emoji TEXT DEFAULT '📌',
  event_at TIMESTAMPTZ NOT NULL,
  remind_at TIMESTAMPTZ,                   -- NULL: оба напоминания выключены (в том числе у старых записей)
  reminded BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  recurring_id INT REFERENCES recurring_events(id) ON DELETE SET NULL,
  done_at TIMESTAMPTZ,                      -- отметка «Сделано» (кнопка под напоминанием)
  reminded2 BOOLEAN NOT NULL DEFAULT FALSE, -- второе напоминание «накануне в 12:00» уже отправлено
  is_doc BOOLEAN NOT NULL DEFAULT FALSE     -- дело создано по картинке документа (кнопка «Напомнить позже»)
);

-- для уже существующей базы:
--   ALTER TABLE events ADD COLUMN IF NOT EXISTS done_at TIMESTAMPTZ;
--   ALTER TABLE events ADD COLUMN IF NOT EXISTS reminded2 BOOLEAN NOT NULL DEFAULT FALSE;
--   ALTER TABLE events ADD COLUMN IF NOT EXISTS is_doc BOOLEAN NOT NULL DEFAULT FALSE;
--   ALTER TABLE recurring_events ADD COLUMN IF NOT EXISTS day_before BOOLEAN NOT NULL DEFAULT FALSE;

CREATE INDEX IF NOT EXISTS idx_events_remind
  ON events (remind_at)
  WHERE reminded = FALSE;

CREATE INDEX IF NOT EXISTS idx_events_chat
  ON events (chat_id, event_at);

-- память диалога (живёт 1 час)
CREATE TABLE IF NOT EXISTS chat_context (
  chat_id BIGINT PRIMARY KEY,
  context JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- часовой пояс чата, формат '+05:00'
CREATE TABLE IF NOT EXISTS user_settings (
  chat_id BIGINT PRIMARY KEY,
  tz_offset TEXT NOT NULL,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT now()
);

-- квитанции Telegram для безопасного повтора
CREATE TABLE IF NOT EXISTS processed_updates (
  update_id BIGINT PRIMARY KEY,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  state TEXT NOT NULL DEFAULT 'completed'
    CHECK (state IN ('processing', 'applying', 'completed', 'retryable', 'needs_review'))
);

-- Immutable, expiring document confirmation steps; consumed atomically with event creation.
CREATE TABLE IF NOT EXISTS document_steps (
  token TEXT PRIMARY KEY,
  chat_id BIGINT NOT NULL,
  payload JSONB NOT NULL,
  consumed BOOLEAN NOT NULL DEFAULT FALSE,
  expires_at TIMESTAMPTZ NOT NULL DEFAULT now() + interval '60 minutes'
);
ALTER TABLE document_steps ENABLE ROW LEVEL SECURITY;

CREATE INDEX IF NOT EXISTS document_steps_expiry_idx ON document_steps (expires_at);

CREATE UNIQUE INDEX IF NOT EXISTS events_series_instant_unique
  ON events (recurring_id, event_at) WHERE recurring_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS calendar_event_requests (
  chat_id BIGINT NOT NULL,
  request_id UUID NOT NULL,
  event_id INTEGER NOT NULL,
  event_at TIMESTAMPTZ NOT NULL,
  created_at TIMESTAMPTZ NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, request_id)
);

ALTER TABLE recurring_events ENABLE ROW LEVEL SECURITY;
ALTER TABLE events ENABLE ROW LEVEL SECURITY;
ALTER TABLE chat_context ENABLE ROW LEVEL SECURITY;
ALTER TABLE user_settings ENABLE ROW LEVEL SECURITY;
ALTER TABLE processed_updates ENABLE ROW LEVEL SECURITY;
CREATE INDEX IF NOT EXISTS calendar_event_requests_created_at_idx
  ON calendar_event_requests (created_at);
ALTER TABLE calendar_event_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE calendar_event_requests FROM anon, authenticated;
