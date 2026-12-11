-- Run manually in the TAM database after approval. Existing TAM tables are unchanged.
BEGIN;

CREATE TABLE IF NOT EXISTS public.excel_upload_tokens (
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  token_hash text PRIMARY KEY CHECK (token_hash ~ '^[0-9a-f]{64}$'),
  is_active boolean NOT NULL DEFAULT true
);

CREATE INDEX IF NOT EXISTS excel_upload_tokens_user_id_idx
  ON public.excel_upload_tokens (user_id);

CREATE TABLE IF NOT EXISTS public.excel_upload_requests (
  user_id text NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
  request_key text NOT NULL CHECK (request_key ~ '^[A-Za-z0-9_-]{16,100}$'),
  import_id uuid NOT NULL UNIQUE,
  fingerprint text NOT NULL CHECK (fingerprint ~ '^[0-9a-f]{64}$'),
  month text NOT NULL CHECK (month ~ '^[0-9]{4}-(0[1-9]|1[0-2])$' AND left(month, 4) <> '0000'),
  transaction_result jsonb CHECK (jsonb_typeof(transaction_result) = 'object'),
  asset_result jsonb CHECK (jsonb_typeof(asset_result) = 'object'),
  PRIMARY KEY (user_id, request_key),
  CHECK (asset_result IS NULL OR transaction_result IS NOT NULL)
);

ALTER TABLE public.excel_upload_tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.excel_upload_requests ENABLE ROW LEVEL SECURITY;
REVOKE ALL ON public.excel_upload_tokens, public.excel_upload_requests FROM PUBLIC;

-- Supabase Data API roles must not read or write these tables.
DO $$
DECLARE
  app_role text;
BEGIN
  FOREACH app_role IN ARRAY ARRAY['anon', 'authenticated', 'service_role'] LOOP
    IF EXISTS (SELECT FROM pg_roles WHERE rolname = app_role) THEN
      EXECUTE format('REVOKE ALL ON public.excel_upload_tokens, public.excel_upload_requests FROM %I', app_role);
    END IF;
  END LOOP;
END;
$$;

COMMIT;
