-- ============================================================================
-- SAPAPA OPS HUB — MIGRATION: PENGATURAN APLIKASI (API KEY BINDERBYTE & AI)
-- ============================================================================

CREATE TABLE IF NOT EXISTS public.app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT '',
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

COMMENT ON TABLE public.app_settings IS
  'Menyimpan konfigurasi aplikasi milik Owner seperti BINDERBYTE_API_KEY dan GEMINI_API_KEY';
