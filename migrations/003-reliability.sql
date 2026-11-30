BEGIN;

ALTER TABLE public.processed_updates
  ADD COLUMN IF NOT EXISTS state text NOT NULL DEFAULT 'completed'
  CHECK (state IN ('processing', 'applying', 'completed', 'retryable', 'needs_review'));

CREATE UNIQUE INDEX IF NOT EXISTS events_series_instant_unique
  ON public.events (recurring_id, event_at) WHERE recurring_id IS NOT NULL;

CREATE TABLE IF NOT EXISTS public.calendar_event_requests (
  chat_id bigint NOT NULL,
  request_id uuid NOT NULL,
  event_id integer NOT NULL,
  event_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (chat_id, request_id)
);
CREATE INDEX IF NOT EXISTS calendar_event_requests_created_at_idx
  ON public.calendar_event_requests (created_at);
ALTER TABLE public.calendar_event_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON TABLE public.calendar_event_requests FROM anon, authenticated;

COMMIT;
