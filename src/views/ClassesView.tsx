import React, { useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  increment,
  limit,
  query,
  serverTimestamp,
  writeBatch,
} from 'firebase/firestore';
import { BookOpen, Check, Copy, Plus, UserPlus, Users } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import type {
  ClassMember,
  Classroom,
  StudentEnrollment,
  UserProfile,
} from '../types/study';
import { SUBJECT_OPTIONS } from '../types/study';

interface ClassesViewProps {
  profile: UserProfile;
  classes: Classroom[];
  enrollments: StudentEnrollment[];
  onRefresh: () => Promise<void>;
}

function generateJoinCode(): string {
  const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  let out = '';
  for (let i = 0; i < 6; i++) {
    out += chars[Math.floor(Math.random() * chars.length)];
  }
  return out;
}

export function ClassesView({
  profile,
  classes,
  enrollments,
  onRefresh,
}: ClassesViewProps) {
  const isTeacherOrAdmin = profile.role === 'teacher' || profile.role === 'admin';

  const [showCreateForm, setShowCreateForm] = useState(false);
  const [name, setName] = useState('');
  const [subject, setSubject] = useState(SUBJECT_OPTIONS[0]);
  const [gradeLevel, setGradeLevel] = useState('Lớp 12');
  const [description, setDescription] = useState('');
  const [saving, setSaving] = useState(false);

  const [joinCodeInput, setJoinCodeInput] = useState('');
  const [joining, setJoining] = useState(false);
  const [feedbackMsg, setFeedbackMsg] = useState<{ type: 'ok' | 'err'; text: string } | null>(null);

  const [selectedClass, setSelectedClass] = useState<Classroom | null>(null);
  const [members, setMembers] = useState<ClassMember[]>([]);
  const [loadingMembers, setLoadingMembers] = useState(false);
  const [copiedCode, setCopiedCode] = useState<string | null>(null);

  const handleCreateClass = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!name.trim()) return;
    setSaving(true);
    setFeedbackMsg(null);
    const classId = `cls_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const joinCode = generateJoinCode();

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.set(doc(db, 'classes', classId), {
        name: name.trim().slice(0, 120),
        subject: subject.trim().slice(0, 80),
        gradeLevel: gradeLevel.trim().slice(0, 40),
        description: description.trim().slice(0, 600),
        joinCode,
        teacherId: profile.uid,
        teacherName: profile.displayName.slice(0, 100),
        memberCount: 0,
        createdAt: now,
        updatedAt: now,
      });

      batch.set(doc(db, 'classCodes', joinCode), {
        joinCode,
        classId,
        className: name.trim().slice(0, 120),
        subject: subject.trim().slice(0, 80),
        gradeLevel: gradeLevel.trim().slice(0, 40),
        teacherId: profile.uid,
        teacherName: profile.displayName.slice(0, 100),
        createdAt: now,
      });

      await batch.commit();
      setName('');
      setDescription('');
      setShowCreateForm(false);
      setFeedbackMsg({ type: 'ok', text: `Đã tạo lớp học với mã tham gia ${joinCode}.` });
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `classes/${classId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleJoinClass = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = joinCodeInput.trim().toUpperCase();
    if (!/^[A-Z0-9]{6,12}$/.test(code)) {
      setFeedbackMsg({ type: 'err', text: 'Mã lớp gồm 6–12 ký tự chữ hoa hoặc số.' });
      return;
    }

    setJoining(true);
    setFeedbackMsg(null);
    try {
      const codeSnap = await getDoc(doc(db, 'classCodes', code));
      if (!codeSnap.exists()) {
        setFeedbackMsg({ type: 'err', text: 'Không tìm thấy lớp học với mã này.' });
        setJoining(false);
        return;
      }

      const data = codeSnap.data() as {
        classId: string;
        className: string;
        subject: string;
        gradeLevel: string;
        teacherId: string;
        teacherName: string;
        joinCode: string;
      };

      const existingEnroll = enrollments.find((en) => en.classId === data.classId);
      if (existingEnroll) {
        setFeedbackMsg({ type: 'err', text: 'Bạn đã tham gia lớp học này rồi.' });
        setJoining(false);
        return;
      }

      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.set(doc(db, 'classes', data.classId, 'members', profile.uid), {
        studentId: profile.uid,
        classId: data.classId,
        studentName: profile.displayName.slice(0, 100),
        joinedAt: now,
      });

      batch.set(doc(db, 'users', profile.uid, 'enrollments', data.classId), {
        classId: data.classId,
        className: data.className,
        subject: data.subject,
        gradeLevel: data.gradeLevel,
        teacherId: data.teacherId,
        teacherName: data.teacherName,
        joinCode: data.joinCode,
        joinedAt: now,
      });

      batch.update(doc(db, 'classes', data.classId), {
        memberCount: increment(1),
        updatedAt: now,
      });

      await batch.commit();
      setJoinCodeInput('');
      setFeedbackMsg({ type: 'ok', text: `Đã tham gia lớp "${data.className}".` });
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.WRITE, `classCodes/${code}`);
    } finally {
      setJoining(false);
    }
  };

  const handleLoadMembers = async (cls: Classroom) => {
    setSelectedClass(cls);
    setLoadingMembers(true);
    try {
      const snap = await getDocs(
        query(collection(db, 'classes', cls.id, 'members'), limit(100)),
      );
      const list: ClassMember[] = snap.docs.map((d) => d.data() as ClassMember);
      setMembers(list);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `classes/${cls.id}/members`);
    } finally {
      setLoadingMembers(false);
    }
  };

  const handleCopyCode = (code: string) => {
    navigator.clipboard?.writeText(code);
    setCopiedCode(code);
    setTimeout(() => setCopiedCode(null), 2000);
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">Quản lý lớp học</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isTeacherOrAdmin
              ? 'Tạo lớp học mới, chia sẻ mã tham gia và theo dõi danh sách học sinh.'
              : 'Nhập mã lớp do giáo viên cung cấp để truy cập bài tập và kỳ thi.'}
          </p>
        </div>

        {isTeacherOrAdmin && (
          <button
            type="button"
            onClick={() => setShowCreateForm((v) => !v)}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Tạo lớp học mới</span>
          </button>
        )}
      </div>

      {feedbackMsg && (
        <div
          className={`p-3.5 rounded-lg border text-sm ${
            feedbackMsg.type === 'ok'
              ? 'bg-emerald-50 dark:bg-emerald-950/40 border-emerald-200 dark:border-emerald-900 text-emerald-700 dark:text-emerald-300'
              : 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-700 dark:text-red-300'
          }`}
        >
          {feedbackMsg.text}
        </div>
      )}

      {/* Student Join Code Box */}
      {!isTeacherOrAdmin && (
        <form
          onSubmit={handleJoinClass}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col sm:flex-row items-stretch sm:items-end gap-3"
        >
          <div className="flex-1">
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Mã tham gia lớp học
            </label>
            <input
              type="text"
              value={joinCodeInput}
              onChange={(e) => setJoinCodeInput(e.target.value.toUpperCase())}
              placeholder="Ví dụ: A9K3M2"
              maxLength={12}
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono uppercase focus:outline-none focus:ring-2 focus:ring-indigo-500"
            />
          </div>
          <button
            type="submit"
            disabled={joining}
            className="inline-flex items-center justify-center gap-2 px-5 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <UserPlus className="w-4 h-4" />
            <span>{joining ? 'Đang tham gia...' : 'Tham gia lớp'}</span>
          </button>
        </form>
      )}

      {/* Teacher Create Class Form */}
      {isTeacherOrAdmin && showCreateForm && (
        <form
          onSubmit={handleCreateClass}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Thông tin lớp học mới
          </h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Tên lớp học
              </label>
              <input
                type="text"
                required
                value={name}
                onChange={(e) => setName(e.target.value)}
                placeholder="Ví dụ: 12A1 — Ôn thi THPT"
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Môn học
              </label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                {SUBJECT_OPTIONS.map((s) => (
                  <option key={s} value={s}>
                    {s}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Khối / Trình độ
              </label>
              <input
                type="text"
                required
                value={gradeLevel}
                onChange={(e) => setGradeLevel(e.target.value)}
                placeholder="Lớp 12"
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Mô tả ngắn (tùy chọn)
            </label>
            <textarea
              rows={2}
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Mục tiêu học tập, lịch kiểm tra định kỳ..."
              className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </div>

          <div className="flex items-center justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowCreateForm(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-300"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
            >
              {saving ? 'Đang lưu...' : 'Tạo lớp học'}
            </button>
          </div>
        </form>
      )}

      {/* Class Grid */}
      {isTeacherOrAdmin ? (
        classes.length === 0 ? (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-3">
            <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
            <p className="text-sm text-slate-600 dark:text-slate-300">
              Bạn chưa tạo lớp học nào. Nhấn &ldquo;Tạo lớp học mới&rdquo; để bắt đầu.
            </p>
          </div>
        ) : (
          <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
            {classes.map((cls) => (
              <div
                key={cls.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-xs text-slate-500 dark:text-slate-400">
                      {cls.subject} · {cls.gradeLevel}
                    </span>
                    <button
                      type="button"
                      onClick={() => handleCopyCode(cls.joinCode)}
                      className="inline-flex items-center gap-1.5 text-xs font-mono font-semibold text-indigo-600 dark:text-indigo-400 hover:underline"
                    >
                      <span>{cls.joinCode}</span>
                      {copiedCode === cls.joinCode ? (
                        <Check className="w-3.5 h-3.5 text-emerald-600" />
                      ) : (
                        <Copy className="w-3.5 h-3.5" />
                      )}
                    </button>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {cls.name}
                  </h3>
                  {cls.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                      {cls.description}
                    </p>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between text-xs">
                  <span className="text-slate-500 dark:text-slate-400 tabular-nums">
                    {cls.memberCount} học sinh
                  </span>
                  <button
                    type="button"
                    onClick={() => handleLoadMembers(cls)}
                    className="inline-flex items-center gap-1.5 font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
                  >
                    <Users className="w-3.5 h-3.5" />
                    <span>Danh sách</span>
                  </button>
                </div>
              </div>
            ))}
          </div>
        )
      ) : enrollments.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
          <BookOpen className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Bạn chưa tham gia lớp học nào. Hãy nhập mã lớp ở khung phía trên.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {enrollments.map((en) => (
            <div
              key={en.classId}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2"
            >
              <div className="flex items-center justify-between text-xs text-slate-500 dark:text-slate-400">
                <span>
                  {en.subject} · {en.gradeLevel}
                </span>
                <span className="font-mono">{en.joinCode}</span>
              </div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                {en.className}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Giáo viên: {en.teacherName}
              </p>
            </div>
          ))}
        </div>
      )}

      {/* Class Members Modal / Drawer */}
      {selectedClass && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <div>
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Thành viên lớp: {selectedClass.name}
              </h3>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Mã tham gia: <span className="font-mono font-semibold">{selectedClass.joinCode}</span>
              </p>
            </div>
            <button
              type="button"
              onClick={() => setSelectedClass(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Đóng
            </button>
          </div>

          {loadingMembers ? (
            <p className="text-xs text-slate-500">Đang tải danh sách học sinh...</p>
          ) : members.length === 0 ? (
            <p className="text-xs text-slate-500">Chưa có học sinh nào tham gia lớp này.</p>
          ) : (
            <div className="overflow-x-auto">
              <table className="w-full text-sm">
                <thead>
                  <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                    <th className="py-2 pr-4 font-medium">Họ và tên</th>
                    <th className="py-2 font-medium">Mã học sinh</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                  {members.map((m) => (
                    <tr key={m.studentId} className="h-10">
                      <td className="py-2 pr-4 font-medium text-slate-900 dark:text-white">
                        {m.studentName}
                      </td>
                      <td className="py-2 font-mono text-xs text-slate-500 dark:text-slate-400">
                        {m.studentId.slice(0, 12)}...
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </div>
  );
}
