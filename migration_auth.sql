-- ============================================================================
-- SAPAPA Ops Hub - Migrasi Login & Multi-Role (Owner, Admin Gudang, Admin CS)
-- Jalankan file ini di Supabase SQL Editor jika database sudah dibuat sebelumnya
-- ============================================================================

CREATE TABLE IF NOT EXISTS app_users (
  id BIGSERIAL PRIMARY KEY,
  username TEXT NOT NULL UNIQUE,
  full_name TEXT NOT NULL,
  password_hash TEXT NOT NULL,
  role TEXT NOT NULL CHECK (role IN ('owner', 'admin_gudang', 'admin_cs')),
  is_active BOOLEAN NOT NULL DEFAULT TRUE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_app_users_username ON app_users(username);
CREATE INDEX IF NOT EXISTS idx_app_users_role ON app_users(role);
