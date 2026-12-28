# SOP Onboarding Seller Baru — SAPAOPSHUB (Dedicated Single-Tenant)

Panduan cepat (±15 menit) untuk menyiapkan 1 instance **SAPAOPSHUB** baru yang terisolasi 100% untuk tiap seller komersial (Tahap 1–3 seller pertama).

---

## Arsitektur Per Seller
- **1 Git Repo bersama:** `sapapaid-ship-it/sapapaopshub` (branch `main`)
- **1 Supabase Project khusus seller:** Database omzet, HPP, SKU, resi & token marketplace terpisah fisik 100%.
- **1 Vercel Project khusus seller:** Env, Cron 00:00 WIB, dan subdomain sendiri (mis. `seller1.sapapa.id` atau domain seller sendiri).

---

## Langkah 1 — Buat Database Supabase Seller (5 Menit)
1. Buka Supabase Dashboard → **New Project** (Region: `Singapore / ap-southeast-1` agar latensi ke Vercel `sin1` minimal).
2. Setelah aktif, buka **SQL Editor → New Query**.
3. Copy-paste seluruh isi file `supabase/bootstrap_new_tenant.sql` lalu klik **Run**.
4. Catat 2 kunci dari **Project Settings → API**:
   - `NEXT_PUBLIC_SUPABASE_URL`
   - `SUPABASE_SERVICE_ROLE_KEY`

---

## Langkah 2 — Buat Vercel Project & Pasang Env (5 Menit)
1. Di Vercel Dashboard → **Add New → Project** → pilih repo `sapapaid-ship-it/sapapaopshub`.
2. Beri nama project khusus seller (mis. `sapaopshub-seller1`).
3. Tambahkan **Environment Variables (Production)**:

```env
# 1. Identitas & Mode Komersial (Wajib)
NEXT_PUBLIC_TENANT_MODE=commercial
NEXT_PUBLIC_APP_NAME=SAPAOPSHUB
NEXT_PUBLIC_TENANT_NAME=Nama Toko Seller
NEXT_PUBLIC_EXPORT_PREFIX=SAPAOPSHUB
NEXT_PUBLIC_SUPPORT_WA=628xxxxxxxxxx
NEXT_PUBLIC_SUPPORT_EMAIL=admin@sapapa.id

# 2. Feature Flags (Default commercial: Konveksi & Matrix Gilfan = false)
NEXT_PUBLIC_ENABLE_KONVEKSI=false
NEXT_PUBLIC_ENABLE_MATRIX_GILFAN=false
NEXT_PUBLIC_SHOW_COMPANY_LANDING=false

# 3. Masa Aktif Langganan (Opsional — ubah setiap perpanjangan lalu redeploy)
SUBSCRIPTION_PLAN_NAME=Founding Member
SUBSCRIPTION_EXPIRES_AT=2027-01-31
SUBSCRIPTION_GRACE_DAYS=3

# 4. Database Seller (Wajib — Unik per seller!)
NEXT_PUBLIC_SUPABASE_URL=https://xxxx.supabase.co
SUPABASE_SERVICE_ROLE_KEY=eyJ...

# 5. Keamanan & Cron (Wajib — Generate nilai acak unik 64-hex per seller!)
AUTH_SECRET=<random-64-hex>
CRON_SECRET=<random-64-hex>
BOT_API_SECRET=<random-64-hex>
INITIAL_OWNER_PASSWORD=<password-awal-owner-seller>

# 6. Opsional (Tracking & AI)
BINDERBYTE_API_KEY=<opsional>
GEMINI_API_KEY=<opsional>
```

> **Tip generate secret acak cepat (PowerShell / Node):**
> `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

4. Klik **Deploy**, lalu pasangkan Custom Domain / Subdomain di **Settings → Domains** (mis. `toko1.sapaopshub.id`).

---

## Langkah 3 — Login Pertama & Hubungkan Marketplace Seller (±15–30 Menit)
1. Buka `https://toko1.sapaopshub.id` → otomatis diarahkan ke `/login`.
2. Login pertama kali dengan:
   - Username: `owner`
   - Password: nilai `INITIAL_OWNER_PASSWORD`
   *(Akun Owner otomatis terbentuk di database seller saat login pertama — sarankan seller langsung ganti password di menu **Kelola Tim & Role**.)*
3. **Hubungkan TikTok Shop & Shopee (Tahap 1–3 Seller — Custom / In-House App):**
   - Bantu seller daftar **TikTok Shop Partner Center** (Custom / Seller In-House App) & **Shopee Open Platform** (In-House App) memakai data toko mereka sendiri.
   - Set **Redirect URL** pada portal developer marketplace ke:
     - TikTok: `https://<domain-seller>/api/integrations/tiktok/callback`
     - Shopee: `https://<domain-seller>/api/integrations/shopee/callback`
   - Set **Webhook URL** pada portal developer marketplace ke:
     - TikTok: `https://<domain-seller>/api/webhooks/tiktok`
     - Shopee: `https://<domain-seller>/api/webhooks/shopee`
   - Masuk menu `/integrasi` → **Tambah Toko** → masukkan `Service ID / Partner ID`, `App Key`, `App Secret` → klik **Hubungkan OAuth**.
4. Jalankan **Sinkron Katalog** (TikTok & Shopee), **Tarik Order**, dan uji **1x Cetak Resi + Scan Outbound**.

---

## Langkah 4 — Cara Perpanjang / Kelola Masa Aktif Langganan
- Saat `SUBSCRIPTION_EXPIRES_AT` tersisa `<= 7 hari`, banner kuning pengingat perpanjangan otomatis muncul di atas layar.
- Setelah melewati tanggal jatuh tempo + `SUBSCRIPTION_GRACE_DAYS` (default 3 hari), workspace otomatis masuk **Mode Baca/Export** (seller tetap bisa melihat & export data mereka sendiri, namun aksi simpan/sync dikunci dengan HTTP `402`).
- Untuk memperpanjang: cukup update env `SUBSCRIPTION_EXPIRES_AT` di Vercel Project seller ke bulan berikutnya lalu klik **Redeploy**.
