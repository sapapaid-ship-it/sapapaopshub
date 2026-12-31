'use client';

import { useCallback, useEffect, useState } from 'react';
import {
  Users,
  Plus,
  CheckCircle2,
  AlertCircle,
  KeyRound,
  ShieldCheck,
  Lock,
  Save,
  Trash2,
  Loader2,
  History,
  Sparkles,
} from 'lucide-react';
import { AppUserRow, UserRole } from '@/lib/types';
import {
  OWNER_ONLY_PERMISSION_SET,
  PermissionDefinition,
  PermissionKey,
  RoleDefinition,
} from '@/lib/permissions-catalog';
import ActivityLogTab from '@/components/ActivityLogTab';
import { getClientCache, getClientCacheAgeMs, setClientCache } from '@/lib/client-cache';

const SECTION_ORDER = [
  'Utama',
  'Omnichannel',
  'Pesanan & Pengiriman',
  'Katalog & Gudang',
  'Operasional & Tim',
  'Keuangan & Admin',
];

export default function UsersPage() {
  const [activeTab, setActiveTab] = useState<'users' | 'roles' | 'logs'>('users');
  const [users, setUsers] = useState<AppUserRow[]>([]);
  const [roles, setRoles] = useState<RoleDefinition[]>([]);
  const [catalog, setCatalog] = useState<PermissionDefinition[]>([]);
  const [isDemo, setIsDemo] = useState(false);
  const [loading, setLoading] = useState(true);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  // Form Tambah User
  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('admin_gudang');

  // Form Tambah Role Baru
  const [newRoleLabel, setNewRoleLabel] = useState('');
  const [newRoleDesc, setNewRoleDesc] = useState('');
  const [newRolePerms, setNewRolePerms] = useState<PermissionKey[]>([
    'dashboard',
    'absensi',
  ]);
  const [creatingRole, setCreatingRole] = useState(false);

  // Draft permissions per role untuk editing di matriks
  const [roleDrafts, setRoleDrafts] = useState<Record<string, PermissionKey[]>>(
    {}
  );
  const [savingRoleSlug, setSavingRoleSlug] = useState<string | null>(null);
  const [applyingDefaults, setApplyingDefaults] = useState(false);
  const [resetPwModal, setResetPwModal] = useState<{
    id: number;
    username: string;
    password: string;
  } | null>(null);

  const loadAll = useCallback(async (force = false) => {
    const cacheKey = 'users:and:roles';
    if (!force) {
      const cached = getClientCache<{
        uJson: { ok?: boolean; is_demo?: boolean; users?: AppUserRow[] };
        rJson: { ok?: boolean; roles?: RoleDefinition[]; catalog?: PermissionDefinition[] };
      }>(cacheKey, 180_000);
      if (cached?.uJson?.ok && cached?.rJson?.ok) {
        setIsDemo(Boolean(cached.uJson.is_demo));
        setUsers(cached.uJson.users ?? []);
        const list = cached.rJson.roles ?? [];
        setRoles(list);
        setCatalog(cached.rJson.catalog ?? []);
        const drafts: Record<string, PermissionKey[]> = {};
        for (const r of list) drafts[r.slug] = [...r.permissions];
        setRoleDrafts(drafts);
        setLoading(false);
        if (getClientCacheAgeMs(cacheKey) < 60_000) return;
      } else {
        setLoading(true);
      }
    } else {
      setLoading(true);
    }
    try {
      const [uRes, rRes] = await Promise.all([
        fetch('/api/users', { cache: 'no-store' }),
        fetch('/api/roles', { cache: 'no-store' }),
      ]);
      const uJson = await uRes.json();
      const rJson = await rRes.json();

      if (uJson.ok && rJson.ok) {
        setClientCache(cacheKey, { uJson, rJson });
      }
      if (uJson.ok) {
        setIsDemo(Boolean(uJson.is_demo));
        setUsers(uJson.users ?? []);
      } else {
        setFeedback({ type: 'error', text: uJson.error || 'Akses ditolak.' });
      }

      if (rJson.ok) {
        const list: RoleDefinition[] = rJson.roles ?? [];
        setRoles(list);
        setCatalog(rJson.catalog ?? []);
        const drafts: Record<string, PermissionKey[]> = {};
        for (const r of list) {
          drafts[r.slug] = [...r.permissions];
        }
        setRoleDrafts(drafts);
      }
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    loadAll();
  }, [loadAll]);

  const roleLabelMap = new Map<string, string>(
    roles.map((r) => [r.slug, r.label])
  );

  async function handleCreateUser(e: React.FormEvent) {
    e.preventDefault();
    setFeedback(null);
    const res = await fetch('/api/users', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        username,
        full_name: fullName,
        password,
        role,
      }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      setUsername('');
      setFullName('');
      setPassword('');
      await loadAll();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal membuat user.' });
    }
  }

  async function handleUpdateUser(
    id: number,
    updates: { role?: UserRole; is_active?: boolean; new_password?: string }
  ) {
    setFeedback(null);
    const res = await fetch('/api/users', {
      method: 'PATCH',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ id, ...updates }),
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      await loadAll();
    } else {
      setFeedback({
        type: 'error',
        text: json.error || 'Gagal memperbarui user.',
      });
    }
  }

  async function handleDeleteUser(id: number, uname: string) {
    if (!confirm(`Hapus akun tim "${uname}" secara permanen?`)) return;
    setFeedback(null);
    const res = await fetch(`/api/users?id=${id}`, { method: 'DELETE' });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      await loadAll();
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal menghapus akun.' });
    }
  }

  function toggleDraftPerm(slug: string, key: PermissionKey) {
    if (slug === 'owner') return;
    if (OWNER_ONLY_PERMISSION_SET.has(key)) return;
    setRoleDrafts((prev) => {
      const current = prev[slug] ?? [];
      const next = current.includes(key)
        ? current.filter((k) => k !== key)
        : [...current, key];
      return { ...prev, [slug]: next };
    });
  }

  function setDraftAll(slug: string, keys: PermissionKey[]) {
    if (slug === 'owner') return;
    const safeKeys = keys.filter((k) => !OWNER_ONLY_PERMISSION_SET.has(k));
    setRoleDrafts((prev) => ({ ...prev, [slug]: safeKeys }));
  }

  async function handleApplyRecommendedDefaults() {
    if (
      !confirm(
        'Terapkan pembagian tugas standar sesuai kapasitas (6 Role: Owner, Admin Gudang, Admin CS & Reseller, Admin Keuangan & Nota, Staff Packing & Scanner, Admin Marketplace & Stok)?\n\nSemua fitur Laba, Margin, HPP, Biaya Ads, dan Kelola Tim tetap terkunci khusus untuk Owner.'
      )
    ) {
      return;
    }
    setApplyingDefaults(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ action: 'apply_recommended_defaults' }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        await loadAll();
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menerapkan pembagian tugas standar.',
        });
      }
    } finally {
      setApplyingDefaults(false);
    }
  }

  async function handleSaveRolePermissions(r: RoleDefinition) {
    setSavingRoleSlug(r.slug);
    setFeedback(null);
    try {
      const perms = roleDrafts[r.slug] ?? r.permissions;
      const res = await fetch('/api/roles', {
        method: 'PATCH',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          slug: r.slug,
          label: r.label,
          description: r.description,
          permissions: perms,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        await loadAll();
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal menyimpan hak akses role.',
        });
      }
    } finally {
      setSavingRoleSlug(null);
    }
  }

  async function handleCreateRole(e: React.FormEvent) {
    e.preventDefault();
    setCreatingRole(true);
    setFeedback(null);
    try {
      const res = await fetch('/api/roles', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          label: newRoleLabel,
          description: newRoleDesc,
          permissions: newRolePerms,
        }),
      });
      const json = await res.json();
      if (json.ok) {
        setFeedback({ type: 'success', text: json.message });
        setNewRoleLabel('');
        setNewRoleDesc('');
        setNewRolePerms(['dashboard', 'absensi']);
        await loadAll();
      } else {
        setFeedback({
          type: 'error',
          text: json.error || 'Gagal membuat role baru.',
        });
      }
    } finally {
      setCreatingRole(false);
    }
  }

  async function handleDeleteRole(slug: string, label: string) {
    if (!confirm(`Hapus role kustom "${label}"?`)) return;
    setFeedback(null);
    const res = await fetch(`/api/roles?slug=${encodeURIComponent(slug)}`, {
      method: 'DELETE',
    });
    const json = await res.json();
    if (json.ok) {
      setFeedback({ type: 'success', text: json.message });
      await loadAll();
    } else {
      setFeedback({
        type: 'error',
        text: json.error || 'Gagal menghapus role.',
      });
    }
  }

  const assignableKeys = catalog
    .filter((c) => !OWNER_ONLY_PERMISSION_SET.has(c.key))
    .map((c) => c.key);

  return (
    <div className="space-y-6">
      {/* Header */}
      <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3">
        <div>
          <h1 className="text-2xl font-bold text-slate-900">
            Kelola Tim &amp; Hak Akses Role
          </h1>
          <p className="text-sm text-slate-500">
            Tambah anggota tim, buat role kustom, dan centang menu/fitur apa saja yang boleh diakses oleh setiap role.{isDemo && ' (Mode Demo)'}
          </p>
        </div>

        {/* Tab Switcher */}
        <div className="inline-flex rounded-xl bg-slate-100 p-1 border border-slate-200 self-start">
          <button
            onClick={() => setActiveTab('users')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === 'users'
                ? 'bg-white text-slate-900 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <Users className="w-4 h-4" />
            Anggota Tim ({users.length})
          </button>
          <button
            onClick={() => setActiveTab('roles')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === 'roles'
                ? 'bg-white text-indigo-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <ShieldCheck className="w-4 h-4" />
            Role &amp; Hak Akses ({roles.length})
          </button>
          <button
            onClick={() => setActiveTab('logs')}
            className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-2 text-xs font-semibold transition ${
              activeTab === 'logs'
                ? 'bg-white text-emerald-700 shadow-xs'
                : 'text-slate-600 hover:text-slate-900'
            }`}
          >
            <History className="w-4 h-4" />
            Audit Log Aktivitas
          </button>
        </div>
      </div>

      {feedback && (
        <div
          className={`p-3.5 rounded-xl border flex items-center gap-2.5 text-sm font-medium ${
            feedback.type === 'success'
              ? 'bg-emerald-50 border-emerald-200 text-emerald-800'
              : 'bg-rose-50 border-rose-200 text-rose-800'
          }`}
        >
          {feedback.type === 'success' ? (
            <CheckCircle2 className="w-4 h-4 shrink-0" />
          ) : (
            <AlertCircle className="w-4 h-4 shrink-0" />
          )}
          <span>{feedback.text}</span>
        </div>
      )}

      {/* ==================== TAB 1: ANGGOTA TIM ==================== */}
      {activeTab === 'users' && (
        <div className="space-y-6">
          <form
            onSubmit={handleCreateUser}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
              <Plus className="w-5 h-5 text-indigo-600" />
              Tambah Akun Tim Baru
            </h2>
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-5 gap-3">
              <input
                required
                value={username}
                onChange={(e) => setUsername(e.target.value)}
                placeholder="Username (tanpa spasi)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                required
                value={fullName}
                onChange={(e) => setFullName(e.target.value)}
                placeholder="Nama Lengkap"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                type="password"
                required
                minLength={6}
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder="Password (min. 6 karakter)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <select
                value={role}
                onChange={(e) => setRole(e.target.value)}
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
              >
                {roles.map((r) => (
                  <option key={r.slug} value={r.slug}>
                    {r.label} ({r.permissions.length} akses)
                  </option>
                ))}
              </select>
              <button
                type="submit"
                className="px-4 py-2 rounded-xl text-sm font-semibold bg-indigo-600 text-white hover:bg-indigo-700"
              >
                Buat Akun
              </button>
            </div>
          </form>

          {/* Daftar User */}
          <div className="bg-white rounded-2xl border border-slate-200 shadow-xs overflow-hidden">
            <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between">
              <div className="flex items-center gap-2">
                <Users className="w-5 h-5 text-indigo-600" />
                <h2 className="text-base font-bold text-slate-900">
                  Daftar Akun Tim ({users.length})
                </h2>
              </div>
              <button
                onClick={() => setActiveTab('roles')}
                className="text-xs font-semibold text-indigo-600 hover:underline"
              >
                Atur Hak Akses per Role →
              </button>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
                  <tr>
                    <th className="text-left px-4 py-3">Username</th>
                    <th className="text-left px-4 py-3">Nama Lengkap</th>
                    <th className="text-left px-4 py-3">Role &amp; Hak Akses</th>
                    <th className="text-center px-4 py-3">Status</th>
                    <th className="text-right px-4 py-3">Aksi</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100">
                  {users.map((u) => {
                    const roleObj = roles.find((r) => r.slug === u.role);
                    return (
                      <tr key={u.id} className="hover:bg-slate-50/60">
                        <td className="px-4 py-3 font-mono font-semibold text-slate-900">
                          {u.username}
                        </td>
                        <td className="px-4 py-3 text-slate-800">
                          {u.full_name}
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex items-center gap-2">
                            <select
                              value={u.role}
                              onChange={(e) =>
                                handleUpdateUser(u.id, { role: e.target.value })
                              }
                              className="px-2.5 py-1.5 rounded-lg border border-slate-200 text-xs bg-white font-medium"
                            >
                              {roles.map((r) => (
                                <option key={r.slug} value={r.slug}>
                                  {r.label}
                                </option>
                              ))}
                              {!roleLabelMap.has(u.role) && (
                                <option value={u.role}>{u.role}</option>
                              )}
                            </select>
                            {roleObj && (
                              <span className="text-[11px] text-slate-400">
                                {roleObj.permissions.length} menu
                              </span>
                            )}
                          </div>
                        </td>
                        <td className="px-4 py-3 text-center">
                          <span
                            className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                              u.is_active
                                ? 'bg-emerald-50 text-emerald-700'
                                : 'bg-slate-100 text-slate-500'
                            }`}
                          >
                            {u.is_active ? 'Aktif' : 'Nonaktif'}
                          </span>
                        </td>
                        <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                          <button
                            type="button"
                            onClick={() =>
                              setResetPwModal({ id: u.id, username: u.username, password: '' })
                            }
                            className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-medium border border-slate-200 text-slate-700 hover:bg-slate-50"
                          >
                            <KeyRound className="w-3.5 h-3.5" />
                            Reset PW
                          </button>
                          <button
                            onClick={() =>
                              handleUpdateUser(u.id, {
                                is_active: !u.is_active,
                              })
                            }
                            className={`px-2.5 py-1 rounded-lg text-xs font-medium ${
                              u.is_active
                                ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                                : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                            }`}
                          >
                            {u.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                          </button>
                          {u.role !== 'owner' && (
                            <button
                              onClick={() => handleDeleteUser(u.id, u.username)}
                              className="inline-flex items-center p-1.5 rounded-lg border border-slate-200 text-slate-400 hover:text-rose-600 hover:border-rose-200"
                              title="Hapus Akun"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </div>
      )}

      {/* ==================== TAB 2: ROLE & HAK AKSES ==================== */}
      {activeTab === 'roles' && (
        <div className="space-y-6">
          {/* Banner Proteksi Laba Owner-Only + Tombol Pembagian Tugas Sesuai Kapasitas */}
          <div className="rounded-2xl border border-[#E5E1D8] bg-gradient-to-br from-[#FAF9F6] to-[#F3F0EA] p-4 sm:p-5 flex flex-col lg:flex-row lg:items-center lg:justify-between gap-4">
            <div className="space-y-1">
              <div className="inline-flex items-center gap-1.5 text-xs font-bold text-[#1C1B19]">
                <Lock className="w-3.5 h-3.5" />
                Proteksi Laba, Margin &amp; HPP Khusus Owner (Aktif Permanen)
              </div>
              <p className="text-xs text-[#5C584F] leading-relaxed max-w-3xl">
                Seluruh angka <strong>Laba Bersih, Margin, HPP, Biaya Iklan/Ads, Rincian Potongan Settlement, dan Manajemen Tim</strong> otomatis disembunyikan dari semua role non-Owner di seluruh halaman &amp; API. Gunakan preset di samping untuk menyelaraskan pembagian tugas tim sesuai kapasitas kerja masing-masing divisi.
              </p>
            </div>
            <button
              type="button"
              disabled={applyingDefaults}
              onClick={handleApplyRecommendedDefaults}
              className="inline-flex items-center justify-center gap-2 rounded-xl bg-gradient-to-b from-[#282623] to-[#151413] hover:from-[#34322E] hover:to-[#1E1D1B] px-4 py-2.5 text-xs font-semibold text-[#FAF9F6] shadow-xs disabled:opacity-60 shrink-0"
            >
              {applyingDefaults ? (
                <Loader2 className="w-3.5 h-3.5 animate-spin" />
              ) : (
                <Sparkles className="w-3.5 h-3.5" />
              )}
              Terapkan Pembagian Tugas Standar (6 Role)
            </button>
          </div>

          {/* Form Tambah Role Kustom Baru */}
          <form
            onSubmit={handleCreateRole}
            className="bg-white rounded-2xl p-5 border border-slate-200 shadow-xs space-y-4"
          >
            <div>
              <h2 className="text-base font-bold text-slate-900 flex items-center gap-2">
                <Plus className="w-5 h-5 text-indigo-600" />
                Buat Role Baru (Kustom)
              </h2>
              <p className="text-xs text-slate-500 mt-0.5">
                Contoh: <em>Admin Packing</em>, <em>Admin Keuangan</em>, <em>Host Live</em>, atau <em>Staff Konveksi</em> — centang menu yang boleh diakses.
              </p>
            </div>
            <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
              <input
                required
                value={newRoleLabel}
                onChange={(e) => setNewRoleLabel(e.target.value)}
                placeholder="Nama Role (mis. Staff Packing / Admin Keuangan)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
              <input
                value={newRoleDesc}
                onChange={(e) => setNewRoleDesc(e.target.value)}
                placeholder="Deskripsi tugas role (opsional)"
                className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
              />
            </div>

            <div className="grid grid-cols-2 sm:grid-cols-3 lg:grid-cols-4 gap-2">
              {catalog.map((perm) => {
                const isOwnerLocked = OWNER_ONLY_PERMISSION_SET.has(perm.key);
                const checked = !isOwnerLocked && newRolePerms.includes(perm.key);
                return (
                  <label
                    key={perm.key}
                    className={`flex items-start gap-2 rounded-xl border p-2.5 text-xs transition ${
                      isOwnerLocked
                        ? 'border-[#E5E1D8] bg-[#FAF8F4] text-[#8A857B] cursor-not-allowed opacity-75'
                        : checked
                          ? 'border-[#1C1B19] bg-[#F4F1EA] text-[#1C1B19] cursor-pointer'
                          : 'border-slate-200 bg-white text-slate-600 hover:bg-slate-50 cursor-pointer'
                    }`}
                  >
                    <input
                      type="checkbox"
                      disabled={isOwnerLocked}
                      checked={checked}
                      onChange={() => {
                        if (isOwnerLocked) return;
                        setNewRolePerms((prev) =>
                          prev.includes(perm.key)
                            ? prev.filter((k) => k !== perm.key)
                            : [...prev, perm.key]
                        );
                      }}
                      className="mt-0.5 rounded border-slate-300 text-[#1C1B19]"
                    />
                    <span className="min-w-0">
                      <strong className="flex items-center gap-1 flex-wrap">
                        <span>{perm.label}</span>
                        {isOwnerLocked && (
                          <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.2 bg-[#ECE8DF] text-[#5C584F] text-[9px] font-bold">
                            <Lock className="w-2.5 h-2.5" />
                            Khusus Owner
                          </span>
                        )}
                      </strong>
                      <span className="text-[10px] text-slate-500">
                        {perm.section}
                      </span>
                    </span>
                  </label>
                );
              })}
            </div>

            <div className="flex justify-end">
              <button
                type="submit"
                disabled={creatingRole}
                className="inline-flex items-center gap-2 rounded-xl bg-indigo-600 px-4 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-60"
              >
                {creatingRole && <Loader2 className="w-3.5 h-3.5 animate-spin" />}
                Buat Role Baru ({newRolePerms.length} Menu)
              </button>
            </div>
          </form>

          {/* Kartu Pengaturan Hak Akses per Role */}
          {loading ? (
            <div className="p-8 text-center text-sm text-slate-500">
              Memuat daftar role...
            </div>
          ) : (
            <div className="space-y-4">
              {roles.map((r) => {
                const isOwnerRole = r.slug === 'owner';
                const draft = roleDrafts[r.slug] ?? r.permissions;
                const sortedOrig = [...r.permissions].sort().join(',');
                const sortedDraft = [...draft].sort().join(',');
                const isDirty = !isOwnerRole && sortedOrig !== sortedDraft;
                const memberCount = users.filter((u) => u.role === r.slug).length;

                return (
                  <div
                    key={r.slug}
                    className={`rounded-2xl border bg-white p-5 shadow-xs space-y-4 ${
                      isDirty ? 'border-indigo-400 ring-1 ring-indigo-200' : 'border-slate-200'
                    }`}
                  >
                    <div className="flex flex-col sm:flex-row sm:items-center sm:justify-between gap-2 pb-3 border-b border-slate-100">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="text-base font-bold text-slate-900">
                            {r.label}
                          </h3>
                          <span className="rounded-md bg-slate-100 px-2 py-0.5 font-mono text-[11px] text-slate-600">
                            {r.slug}
                          </span>
                          <span className="rounded-full bg-indigo-50 px-2 py-0.5 text-[11px] font-semibold text-indigo-700">
                            {draft.length} / {catalog.length} menu
                          </span>
                          <span className="text-[11px] text-slate-400">
                            · {memberCount} anggota
                          </span>
                        </div>
                        {r.description && (
                          <p className="text-xs text-slate-500 mt-0.5">
                            {r.description}
                          </p>
                        )}
                      </div>

                      <div className="flex flex-wrap items-center gap-2">
                        {isOwnerRole ? (
                          <span className="inline-flex items-center gap-1 rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white">
                            <Lock className="w-3.5 h-3.5" />
                            Akses Penuh (Terkunci)
                          </span>
                        ) : (
                          <>
                            <button
                              type="button"
                              onClick={() => setDraftAll(r.slug, assignableKeys)}
                              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                            >
                              Pilih Semua Operasional
                            </button>
                            <button
                              type="button"
                              onClick={() =>
                                setDraftAll(r.slug, ['dashboard', 'absensi'])
                              }
                              className="rounded-lg border border-slate-200 px-2.5 py-1.5 text-[11px] font-medium text-slate-600 hover:bg-slate-50"
                            >
                              Minimal
                            </button>
                            <button
                              type="button"
                              disabled={savingRoleSlug === r.slug || !isDirty}
                              onClick={() => handleSaveRolePermissions(r)}
                              className={`inline-flex items-center gap-1.5 rounded-lg px-3.5 py-1.5 text-xs font-semibold transition ${
                                isDirty
                                  ? 'bg-emerald-600 text-white hover:bg-emerald-700'
                                  : 'bg-slate-100 text-slate-400 cursor-not-allowed'
                              }`}
                            >
                              {savingRoleSlug === r.slug ? (
                                <Loader2 className="w-3.5 h-3.5 animate-spin" />
                              ) : (
                                <Save className="w-3.5 h-3.5" />
                              )}
                              Simpan Hak Akses
                            </button>
                            {!r.is_system && (
                              <button
                                type="button"
                                onClick={() => handleDeleteRole(r.slug, r.label)}
                                className="rounded-lg border border-rose-200 p-1.5 text-rose-500 hover:bg-rose-50"
                                title="Hapus Role Kustom"
                              >
                                <Trash2 className="w-3.5 h-3.5" />
                              </button>
                            )}
                          </>
                        )}
                      </div>
                    </div>

                    {/* Checklist Menu Dikelompokkan per Section */}
                    <div className="space-y-3">
                      {SECTION_ORDER.map((section) => {
                        const secItems = catalog.filter(
                          (c) => c.section === section
                        );
                        if (secItems.length === 0) return null;
                        return (
                          <div key={section}>
                            <div className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mb-1.5">
                              {section}
                            </div>
                            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-2">
                              {secItems.map((perm) => {
                                const isOwnerLocked =
                                  !isOwnerRole && OWNER_ONLY_PERMISSION_SET.has(perm.key);
                                const checked = isOwnerRole
                                  ? true
                                  : !isOwnerLocked && draft.includes(perm.key);
                                return (
                                  <label
                                    key={perm.key}
                                    className={`flex items-start gap-2.5 rounded-xl border p-2.5 text-xs transition ${
                                      isOwnerRole
                                        ? 'border-slate-200 bg-slate-50/70 text-slate-700 cursor-not-allowed'
                                        : isOwnerLocked
                                          ? 'border-[#E5E1D8] bg-[#FAF8F4] text-[#8A857B] cursor-not-allowed opacity-75'
                                          : checked
                                            ? 'border-emerald-300 bg-emerald-50/60 text-slate-900 cursor-pointer'
                                            : 'border-slate-200 bg-white text-slate-500 hover:bg-slate-50 cursor-pointer'
                                    }`}
                                  >
                                    <input
                                      type="checkbox"
                                      disabled={isOwnerRole || isOwnerLocked}
                                      checked={checked}
                                      onChange={() =>
                                        toggleDraftPerm(r.slug, perm.key)
                                      }
                                      className="mt-0.5 rounded border-slate-300 text-emerald-600"
                                    />
                                    <div className="min-w-0">
                                      <div className="font-semibold text-slate-800 flex items-center gap-1.5 flex-wrap">
                                        <span>{perm.label}</span>
                                        {isOwnerLocked && (
                                          <span className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 bg-[#ECE8DF] text-[#5C584F] text-[9.5px] font-bold">
                                            <Lock className="w-2.5 h-2.5" />
                                            Khusus Owner
                                          </span>
                                        )}
                                      </div>
                                      <div className="text-[11px] text-slate-500 leading-snug">
                                        {perm.description}
                                      </div>
                                    </div>
                                  </label>
                                );
                              })}
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>
      )}
      {/* ==================== TAB 3: AUDIT LOG AKTIVITAS TIM ==================== */}
      {activeTab === 'logs' && <ActivityLogTab />}

      {/* Modal Reset Password Terenkripsi (Menggantikan window.prompt teks terbuka) */}
      {resetPwModal && (
        <div className="fixed inset-0 z-50 bg-black/50 backdrop-blur-[2px] flex items-center justify-center p-4">
          <form
            onSubmit={async (e) => {
              e.preventDefault();
              if (resetPwModal.password.trim().length < 6) {
                setFeedback({ type: 'error', text: 'Password baru minimal 6 karakter.' });
                return;
              }
              await handleUpdateUser(resetPwModal.id, {
                new_password: resetPwModal.password.trim(),
              });
              setResetPwModal(null);
            }}
            className="bg-white rounded-2xl border border-[#DDD7CB] shadow-xl max-w-sm w-full p-5 space-y-4"
          >
            <div className="flex items-center gap-2.5">
              <div className="w-9 h-9 rounded-xl bg-[#F4F1EA] flex items-center justify-center text-[#1C1B19]">
                <KeyRound className="w-4 h-4" />
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#1C1B19]">Reset Password Akun</h3>
                <p className="text-[11px] text-[#6B675E]">
                  Username: <strong className="font-mono">{resetPwModal.username}</strong>
                </p>
              </div>
            </div>
            <div>
              <label className="block text-xs font-semibold text-[#3F3C37] mb-1.5">
                Password Baru (min. 6 karakter)
              </label>
              <input
                type="password"
                required
                minLength={6}
                autoFocus
                autoComplete="new-password"
                value={resetPwModal.password}
                onChange={(e) =>
                  setResetPwModal((prev) => (prev ? { ...prev, password: e.target.value } : null))
                }
                placeholder="Masukkan password kuat..."
                className="w-full px-3 py-2 rounded-xl border border-[#DDD7CB] bg-[#FAF9F6] text-sm focus:bg-white focus:border-[#1C1B19] focus:outline-none"
              />
            </div>
            <div className="flex items-center justify-end gap-2 pt-2 border-t border-[#EFECE4]">
              <button
                type="button"
                onClick={() => setResetPwModal(null)}
                className="px-3.5 py-2 rounded-xl border border-[#DDD7CB] text-xs font-semibold text-[#524F48] hover:bg-[#F4F1EA]"
              >
                Batal
              </button>
              <button
                type="submit"
                disabled={resetPwModal.password.trim().length < 6}
                className="px-4 py-2 rounded-xl bg-[#1C1B19] hover:bg-[#312F2B] text-white text-xs font-semibold disabled:opacity-50"
              >
                Simpan Password
              </button>
            </div>
          </form>
        </div>
      )}
    </div>
  );
}
