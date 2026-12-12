import React, { useEffect, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { Check, Edit3, Info, Search, ShieldCheck, X } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type { UserProfile, UserRole, UserWithEmail } from '../types/study';
import { ROLE_LABELS } from '../types/study';

interface AdminUsersViewProps {
  currentAdmin: UserProfile;
}

export function AdminUsersView({ currentAdmin }: AdminUsersViewProps) {
  const [users, setUsers] = useState<UserWithEmail[]>([]);
  const [loading, setLoading] = useState(true);
  const [search, setSearch] = useState('');
  const [roleFilter, setRoleFilter] = useState<'all' | UserRole>('all');
  const [updatingUid, setUpdatingUid] = useState<string | null>(null);
  const [editingUid, setEditingUid] = useState<string | null>(null);
  const [editingName, setEditingName] = useState('');
  const [notice, setNotice] = useState('');

  const loadUsers = async () => {
    setLoading(true);
    try {
      const snap = await getDocs(query(collection(db, 'users'), limit(100)));
      const list = await Promise.all(
        snap.docs.map(async (d) => {
          const profile = d.data() as UserProfile;
          let email = '';
          try {
            const privSnap = await getDoc(doc(db, 'users', d.id, 'private', 'info'));
            if (privSnap.exists()) {
              email = (privSnap.data() as { email?: string }).email || '';
            }
          } catch {
            // ignore missing private info
          }
          return { ...profile, uid: d.id, email };
        }),
      );
      setUsers(list);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'users');
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    loadUsers();
  }, []);

  const handleSaveDisplayName = async (target: UserWithEmail) => {
    const trimmed = editingName.trim().slice(0, 100);
    if (!trimmed) return;
    setUpdatingUid(target.uid);
    setNotice('');
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        displayName: trimmed,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      setEditingUid(null);
      setEditingName('');
      setNotice(`Đã đổi tên hiển thị thành "${trimmed}".`);
      await loadUsers();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    } finally {
      setUpdatingUid(null);
    }
  };

  const handleUpdateRole = async (target: UserWithEmail, nextRole: UserRole) => {
    setUpdatingUid(target.uid);
    setNotice('');
    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.update(doc(db, 'users', target.uid), {
        role: nextRole,
        updatedAt: now,
      });

      if (nextRole === 'admin') {
        batch.set(doc(db, 'admins', target.uid), {
          uid: target.uid,
          grantedBy: currentAdmin.uid,
          createdAt: now,
        });
      } else if (target.role === 'admin' && target.uid !== currentAdmin.uid) {
        batch.delete(doc(db, 'admins', target.uid));
      }

      await batch.commit();
      setNotice(`Đã cập nhật vai trò của ${target.displayName} thành ${ROLE_LABELS[nextRole]}.`);
      await loadUsers();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    } finally {
      setUpdatingUid(null);
    }
  };

  const handleToggleActive = async (target: UserWithEmail) => {
    if (target.uid === currentAdmin.uid) return;
    setUpdatingUid(target.uid);
    setNotice('');
    try {
      const batch = writeBatch(db);
      batch.update(doc(db, 'users', target.uid), {
        isActive: !target.isActive,
        updatedAt: serverTimestamp(),
      });
      await batch.commit();
      setNotice(
        `Đã ${!target.isActive ? 'kích hoạt' : 'tạm khóa'} tài khoản ${target.displayName}.`,
      );
      await loadUsers();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `users/${target.uid}`);
    } finally {
      setUpdatingUid(null);
    }
  };

  const filtered = users.filter((u) => {
    if (roleFilter !== 'all' && u.role !== roleFilter) return false;
    const q = search.trim().toLowerCase();
    if (
      q &&
      !u.displayName.toLowerCase().includes(q) &&
      !(u.email || '').toLowerCase().includes(q)
    ) {
      return false;
    }
    return true;
  });

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Quản trị người dùng &amp; Phân quyền
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Cập nhật họ tên, cấp quyền Giáo viên / Quản trị viên hoặc khóa/mở tài khoản.
          </p>
        </div>
        <div className="inline-flex items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
          <ShieldCheck className="w-4 h-4 text-indigo-600" />
          <span>Tổng cộng {users.length} tài khoản</span>
        </div>
      </div>

      <div className="bg-slate-50 dark:bg-slate-900/70 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex items-start gap-3 text-xs text-slate-600 dark:text-slate-300">
        <Info className="w-4 h-4 text-indigo-600 shrink-0 mt-0.5" />
        <p>
          Người dùng mới đăng nhập bằng Google / đăng ký qua màn hình xác thực Firebase Auth sẽ mặc định có vai trò <strong>Học sinh</strong>. Tại đây Admin có thể sửa tên hiển thị, nâng quyền lên <strong>Giáo viên</strong> hoặc <strong>Quản trị viên</strong> và khóa/mở khóa tài khoản.
        </p>
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            placeholder="Tìm theo họ tên hoặc email..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
          />
        </div>
        <select
          value={roleFilter}
          onChange={(e) => setRoleFilter(e.target.value as 'all' | UserRole)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
        >
          <option value="all">Tất cả vai trò</option>
          <option value="admin">Quản trị viên</option>
          <option value="teacher">Giáo viên</option>
          <option value="student">Học sinh</option>
        </select>
      </div>

      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5">
        {loading ? (
          <p className="text-xs text-slate-500 py-6 text-center">Đang tải danh sách tài khoản...</p>
        ) : filtered.length === 0 ? (
          <p className="text-xs text-slate-500 py-6 text-center">Không tìm thấy tài khoản phù hợp.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Họ và tên</th>
                  <th className="py-2.5 pr-4 font-medium">Email</th>
                  <th className="py-2.5 pr-4 font-medium">Vai trò</th>
                  <th className="py-2.5 pr-4 font-medium">Trạng thái</th>
                  <th className="py-2.5 font-medium text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {filtered.map((u) => {
                  const isSelf = u.uid === currentAdmin.uid;
                  const isEditing = editingUid === u.uid;
                  return (
                    <tr key={u.uid} className="h-12">
                      <td className="py-2 pr-4 font-medium text-slate-900 dark:text-white">
                        {isEditing ? (
                          <div className="flex items-center gap-1.5">
                            <input
                              type="text"
                              value={editingName}
                              onChange={(e) => setEditingName(e.target.value)}
                              maxLength={100}
                              className="px-2 py-1 rounded border border-slate-300 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs w-44"
                            />
                            <button
                              type="button"
                              disabled={updatingUid === u.uid || !editingName.trim()}
                              onClick={() => handleSaveDisplayName(u)}
                              className="p-1 text-emerald-600 hover:bg-emerald-50 dark:hover:bg-emerald-950/40 rounded"
                              title="Lưu tên"
                            >
                              <Check className="w-3.5 h-3.5" />
                            </button>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUid(null);
                                setEditingName('');
                              }}
                              className="p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800 rounded"
                              title="Hủy"
                            >
                              <X className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        ) : (
                          <div className="inline-flex items-center gap-2">
                            <span>
                              {u.displayName} {isSelf ? '(Bạn)' : ''}
                            </span>
                            <button
                              type="button"
                              onClick={() => {
                                setEditingUid(u.uid);
                                setEditingName(u.displayName);
                              }}
                              className="text-slate-400 hover:text-indigo-600"
                              title="Sửa tên hiển thị"
                            >
                              <Edit3 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="py-2 pr-4 text-xs text-slate-500 dark:text-slate-400">
                        {u.email || '—'}
                      </td>
                      <td className="py-2 pr-4">
                        <select
                          disabled={isSelf || updatingUid === u.uid}
                          value={u.role}
                          onChange={(e) => handleUpdateRole(u, e.target.value as UserRole)}
                          className="px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs disabled:opacity-50"
                        >
                          <option value="student">Học sinh</option>
                          <option value="teacher">Giáo viên</option>
                          <option value="admin">Quản trị viên</option>
                        </select>
                      </td>
                      <td className="py-2 pr-4 text-xs">
                        <span
                          className={
                            u.isActive
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : 'text-red-600 dark:text-red-400 font-medium'
                          }
                        >
                          {u.isActive ? 'Hoạt động' : 'Đã khóa'}
                        </span>
                      </td>
                      <td className="py-2 text-right">
                        {!isSelf && (
                          <button
                            type="button"
                            disabled={updatingUid === u.uid}
                            onClick={() => handleToggleActive(u)}
                            className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline disabled:opacity-50"
                          >
                            {u.isActive ? 'Tạm khóa' : 'Mở khóa'}
                          </button>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
