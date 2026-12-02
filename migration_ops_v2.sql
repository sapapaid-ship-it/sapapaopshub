-- ============================================================================
-- SAPAPA Ops Hub - Migrasi v2: Host Konten, Absensi Selfie & Upload Foto Agent
-- Jalankan file ini di Supabase SQL Editor (https://supabase.com/dashboard)
-- ============================================================================

-- 1. Tambah kolom jumlah konten diupload pada hosts_affiliates
ALTER TABLE hosts_affiliates
  ADD COLUMN IF NOT EXISTS content_uploaded_count INTEGER NOT NULL DEFAULT 0;

-- 2. Tabel Absensi Karyawan / Tim dengan Foto Selfie (attendances)
CREATE TABLE IF NOT EXISTS attendances (
  id BIGSERIAL PRIMARY KEY,
  user_id BIGINT,
  employee_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'admin_gudang',
  attendance_date DATE NOT NULL DEFAULT CURRENT_DATE,
  check_in_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  check_out_at TIMESTAMPTZ,
  shift_status TEXT NOT NULL DEFAULT 'hadir' CHECK (shift_status IN ('hadir', 'terlambat', 'izin', 'sakit')),
  selfie_data_url TEXT,
  location_note TEXT,
  notes TEXT,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_attendances_date ON attendances(attendance_date DESC);
CREATE INDEX IF NOT EXISTS idx_attendances_employee ON attendances(employee_name);

-- 3. Tabel Upload Dokumen / Foto untuk Diolah Agent (document_uploads)
CREATE TABLE IF NOT EXISTS document_uploads (
  id BIGSERIAL PRIMARY KEY,
  upload_type TEXT NOT NULL CHECK (
    upload_type IN (
      'barang_keluar_marketplace',
      'barang_keluar_reseller',
      'barang_masuk'
    )
  ),
  channel TEXT DEFAULT 'shopee',
  file_name TEXT NOT NULL,
  file_data_url TEXT NOT NULL,
  notes TEXT,
  ai_status TEXT NOT NULL DEFAULT 'pending_agent' CHECK (ai_status IN ('pending_agent', 'processed', 'failed')),
  ai_extracted_json JSONB,
  uploaded_by TEXT DEFAULT 'admin',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE INDEX IF NOT EXISTS idx_document_uploads_status ON document_uploads(ai_status);
CREATE INDEX IF NOT EXISTS idx_document_uploads_created ON document_uploads(created_at DESC);
