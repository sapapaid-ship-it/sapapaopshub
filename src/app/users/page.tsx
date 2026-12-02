'use client';

import { useEffect, useState } from 'react';
import {
  Users,
  Plus,
  CheckCircle2,
  AlertCircle,
  KeyRound,
} from 'lucide-react';
import { AppUserRow, UserRole } from '@/lib/types';

const ROLE_LABELS: Record<UserRole, string> = {
  owner: 'Owner (Akses Penuh)',
  admin_gudang: 'Admin Gudang',
  admin_cs: 'Admin CS',
};

export default function UsersPage() {
  const [users, setUsers] = useState<AppUserRow[]>([]);
  const [isDemo, setIsDemo] = useState(false);
  const [feedback, setFeedback] = useState<{
    type: 'success' | 'error';
    text: string;
  } | null>(null);

  const [username, setUsername] = useState('');
  const [fullName, setFullName] = useState('');
  const [password, setPassword] = useState('');
  const [role, setRole] = useState<UserRole>('admin_gudang');

  async function loadUsers() {
    const res = await fetch('/api/users', { cache: 'no-store' });
    const json = await res.json();
    if (json.ok) {
      setIsDemo(Boolean(json.is_demo));
      setUsers(json.users ?? []);
    } else {
      setFeedback({ type: 'error', text: json.error || 'Akses ditolak.' });
    }
  }

  useEffect(() => {
    loadUsers();
  }, []);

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
      if (json.is_demo) {
        setUsers((prev) => [
          ...prev,
          {
            id: Date.now(),
            username: username.toLowerCase(),
            full_name: fullName,
            role,
            is_active: true,
            created_at: new Date().toISOString(),
          },
        ]);
      } else {
        loadUsers();
      }
      setUsername('');
      setFullName('');
      setPassword('');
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
      if (json.is_demo) {
        setUsers((prev) =>
          prev.map((u) =>
            u.id === id
              ? {
                  ...u,
                  role: updates.role ?? u.role,
                  is_active:
                    updates.is_active !== undefined ? updates.is_active : u.is_active,
                }
              : u
          )
        );
      } else {
        loadUsers();
      }
    } else {
      setFeedback({ type: 'error', text: json.error || 'Gagal memperbarui user.' });
    }
  }

  return (
    <div className="space-y-6">
      <div>
        <h1 className="text-2xl font-bold text-slate-900">
          Manajemen User &amp; Hak Akses
        </h1>
        <p className="text-sm text-slate-500">
          Khusus Owner: tambah akun admin gudang / CS, ubah role, reset password,
          atau nonaktifkan akun.{isDemo && ' (Mode Demo)'}
        </p>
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

      {/* Form Tambah User */}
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
            minLength={4}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            placeholder="Password (min 4 char)"
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm"
          />
          <select
            value={role}
            onChange={(e) => setRole(e.target.value as UserRole)}
            className="px-3 py-2 rounded-xl border border-slate-200 text-sm bg-white"
          >
            <option value="admin_gudang">Admin Gudang</option>
            <option value="admin_cs">Admin CS</option>
            <option value="owner">Owner</option>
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
        <div className="px-5 py-4 border-b border-slate-200 flex items-center gap-2">
          <Users className="w-5 h-5 text-indigo-600" />
          <h2 className="text-base font-bold text-slate-900">
            Daftar Akun ({users.length})
          </h2>
        </div>

        <div className="overflow-x-auto">
          <table className="w-full text-sm text-left">
            <thead className="bg-slate-50 text-slate-600 text-xs uppercase">
              <tr>
                <th className="px-4 py-3">Username</th>
                <th className="px-4 py-3">Nama Lengkap</th>
                <th className="px-4 py-3">Role</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3 text-right">Aksi</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-100">
              {users.map((u) => (
                <tr key={u.id} className="hover:bg-slate-50">
                  <td className="px-4 py-3 font-mono text-xs font-bold text-slate-900">
                    {u.username}
                  </td>
                  <td className="px-4 py-3 font-medium text-slate-800">
                    {u.full_name}
                  </td>
                  <td className="px-4 py-3">
                    <select
                      value={u.role}
                      onChange={(e) =>
                        handleUpdateUser(u.id, { role: e.target.value as UserRole })
                      }
                      className="px-2.5 py-1 rounded-lg border border-slate-200 text-xs font-semibold bg-white"
                    >
                      <option value="owner">{ROLE_LABELS.owner}</option>
                      <option value="admin_gudang">
                        {ROLE_LABELS.admin_gudang}
                      </option>
                      <option value="admin_cs">{ROLE_LABELS.admin_cs}</option>
                    </select>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`px-2.5 py-0.5 rounded-full text-xs font-semibold ${
                        u.is_active
                          ? 'bg-emerald-100 text-emerald-700'
                          : 'bg-rose-100 text-rose-700'
                      }`}
                    >
                      {u.is_active ? 'Aktif' : 'Nonaktif'}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right space-x-1.5 whitespace-nowrap">
                    <button
                      onClick={() => {
                        const pwd = window.prompt(
                          `Masukkan password baru untuk ${u.username} (min 4 karakter):`
                        );
                        if (pwd && pwd.length >= 4) {
                          handleUpdateUser(u.id, { new_password: pwd });
                        }
                      }}
                      className="inline-flex items-center gap-1 px-2.5 py-1 rounded-lg text-xs font-semibold bg-slate-100 text-slate-700 hover:bg-slate-200"
                    >
                      <KeyRound className="w-3.5 h-3.5" />
                      Reset PW
                    </button>
                    <button
                      onClick={() =>
                        handleUpdateUser(u.id, { is_active: !u.is_active })
                      }
                      className={`px-2.5 py-1 rounded-lg text-xs font-semibold ${
                        u.is_active
                          ? 'bg-rose-50 text-rose-700 hover:bg-rose-100'
                          : 'bg-emerald-50 text-emerald-700 hover:bg-emerald-100'
                      }`}
                    >
                      {u.is_active ? 'Nonaktifkan' : 'Aktifkan'}
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
}
