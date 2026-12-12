import React, { useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import { CheckCircle2, ClipboardList, Plus, Send } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import type {
  Assignment,
  AssignmentSubmission,
  Classroom,
  StudentEnrollment,
  UserProfile,
} from '../types/study';

interface AssignmentsViewProps {
  profile: UserProfile;
  classes: Classroom[];
  enrollments: StudentEnrollment[];
  assignments: Assignment[];
  onRefresh: () => Promise<void>;
}

export function AssignmentsView({
  profile,
  classes,
  enrollments,
  assignments,
  onRefresh,
}: AssignmentsViewProps) {
  const isTeacherOrAdmin = profile.role === 'teacher' || profile.role === 'admin';
  const [showForm, setShowForm] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [classId, setClassId] = useState(classes[0]?.id || '');
  const [dueDate, setDueDate] = useState(() => {
    const d = new Date(Date.now() + 7 * 86400000);
    return d.toISOString().slice(0, 10);
  });
  const [maxPoints, setMaxPoints] = useState(10);
  const [saving, setSaving] = useState(false);

  const [activeAssignment, setActiveAssignment] = useState<Assignment | null>(null);
  const [studentAnswer, setStudentAnswer] = useState('');
  const [submittingWork, setSubmittingWork] = useState(false);
  const [workList, setWorkList] = useState<AssignmentSubmission[]>([]);
  const [loadingWork, setLoadingWork] = useState(false);
  const [gradingMap, setGradingMap] = useState<Record<string, { score: string; feedback: string }>>({});
  const [notice, setNotice] = useState('');

  const handleCreateAssignment = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetClass = classes.find((c) => c.id === (classId || classes[0]?.id));
    if (!targetClass || !title.trim() || !description.trim()) return;

    setSaving(true);
    setNotice('');
    const assignmentId = `asg_${Date.now()}`;
    try {
      await setDoc(doc(db, 'assignments', assignmentId), {
        title: title.trim().slice(0, 160),
        description: description.trim().slice(0, 6000),
        classId: targetClass.id,
        className: targetClass.name,
        teacherId: profile.uid,
        teacherName: profile.displayName,
        dueDate,
        maxPoints: Number(maxPoints) || 10,
        status: 'active',
        createdAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });
      setTitle('');
      setDescription('');
      setShowForm(false);
      setNotice('Đã giao bài tập mới cho lớp.');
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `assignments/${assignmentId}`);
    } finally {
      setSaving(false);
    }
  };

  const openAssignment = async (asg: Assignment) => {
    setActiveAssignment(asg);
    setNotice('');
    setLoadingWork(true);
    try {
      if (isTeacherOrAdmin) {
        const snap = await getDocs(
          query(collection(db, 'assignments', asg.id, 'studentWork'), limit(100)),
        );
        const list = snap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<AssignmentSubmission, 'id'>),
        }));
        setWorkList(list);
        const myWork = list.find((w) => w.studentId === profile.uid);
        setStudentAnswer(myWork?.content || '');

        const gMap: Record<string, { score: string; feedback: string }> = {};
        for (const w of list) {
          gMap[w.studentId] = { score: String(w.score ?? 0), feedback: w.feedback ?? '' };
        }
        setGradingMap(gMap);
      } else {
        const workRef = doc(db, 'assignments', asg.id, 'studentWork', profile.uid);
        const snap = await getDoc(workRef);
        if (snap.exists()) {
          const myWork: AssignmentSubmission = {
            id: snap.id,
            ...(snap.data() as Omit<AssignmentSubmission, 'id'>),
          };
          setWorkList([myWork]);
          setStudentAnswer(myWork.content || '');
        } else {
          setWorkList([]);
          setStudentAnswer('');
        }
        setGradingMap({});
      }
    } catch (error) {
      handleFirestoreError(
        error,
        isTeacherOrAdmin ? OperationType.LIST : OperationType.GET,
        isTeacherOrAdmin
          ? `assignments/${asg.id}/studentWork`
          : `assignments/${asg.id}/studentWork/${profile.uid}`,
      );
    } finally {
      setLoadingWork(false);
    }
  };

  const handleSubmitStudentWork = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeAssignment || !studentAnswer.trim()) return;
    setSubmittingWork(true);
    setNotice('');
    const existing = workList.find((w) => w.studentId === profile.uid);
    try {
      if (existing) {
        await updateDoc(doc(db, 'assignments', activeAssignment.id, 'studentWork', profile.uid), {
          content: studentAnswer.trim().slice(0, 15000),
          updatedAt: serverTimestamp(),
        });
      } else {
        await setDoc(doc(db, 'assignments', activeAssignment.id, 'studentWork', profile.uid), {
          assignmentId: activeAssignment.id,
          classId: activeAssignment.classId,
          teacherId: activeAssignment.teacherId,
          studentId: profile.uid,
          studentName: profile.displayName,
          content: studentAnswer.trim().slice(0, 15000),
          status: 'submitted',
          score: 0,
          feedback: '',
          submittedAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
      }
      setNotice('Đã nộp bài tập thành công.');
      await openAssignment(activeAssignment);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.WRITE,
        `assignments/${activeAssignment.id}/studentWork/${profile.uid}`,
      );
    } finally {
      setSubmittingWork(false);
    }
  };

  const handleGradeWork = async (studentId: string) => {
    if (!activeAssignment) return;
    const entry = gradingMap[studentId];
    if (!entry) return;
    const numericScore = Math.max(0, Math.min(activeAssignment.maxPoints, Number(entry.score) || 0));
    try {
      await updateDoc(doc(db, 'assignments', activeAssignment.id, 'studentWork', studentId), {
        status: 'graded',
        score: numericScore,
        feedback: entry.feedback.trim().slice(0, 3000),
        updatedAt: serverTimestamp(),
      });
      setNotice('Đã lưu điểm và nhận xét bài tập.');
      await openAssignment(activeAssignment);
    } catch (error) {
      handleFirestoreError(
        error,
        OperationType.UPDATE,
        `assignments/${activeAssignment.id}/studentWork/${studentId}`,
      );
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">Bài tập về nhà</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isTeacherOrAdmin
              ? 'Giao bài tập có công thức KaTeX cho từng lớp và chấm bài nộp.'
              : 'Xem đề bài tập từ lớp học và gửi bài làm trực tiếp.'}
          </p>
        </div>

        {isTeacherOrAdmin && (
          <button
            type="button"
            disabled={classes.length === 0}
            onClick={() => {
              setClassId(classes[0]?.id || '');
              setShowForm((v) => !v);
            }}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap shrink-0"
          >
            <Plus className="w-4 h-4" />
            <span>Giao bài tập mới</span>
          </button>
        )}
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {isTeacherOrAdmin && showForm && (
        <form
          onSubmit={handleCreateAssignment}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4"
        >
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">Tạo bài tập</h3>
          <div className="grid grid-cols-1 sm:grid-cols-3 gap-4">
            <div className="sm:col-span-1">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Lớp học
              </label>
              <select
                value={classId || classes[0]?.id || ''}
                onChange={(e) => setClassId(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                    {profile.role === 'admin' ? ` — GV: ${c.teacherName}` : ''}
                  </option>
                ))}
              </select>
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Hạn nộp
              </label>
              <input
                type="date"
                required
                value={dueDate}
                onChange={(e) => setDueDate(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Thang điểm tối đa
              </label>
              <input
                type="number"
                min={1}
                max={100}
                value={maxPoints}
                onChange={(e) => setMaxPoints(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </div>
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Tiêu đề bài tập
            </label>
            <input
              type="text"
              required
              value={title}
              onChange={(e) => setTitle(e.target.value)}
              placeholder="Ví dụ: Bài tập Khảo sát hàm số (Tuần 3)"
              className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </div>

          <div>
            <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
              Nội dung yêu cầu (Hỗ trợ LaTeX $...$ và $$...$$)
            </label>
            <textarea
              rows={4}
              required
              value={description}
              onChange={(e) => setDescription(e.target.value)}
              placeholder="Ví dụ: Tìm các điểm cực trị của hàm số $y = x^3 - 3x + 2$."
              className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
            />
          </div>

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowForm(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
            >
              {saving ? 'Đang lưu...' : 'Giao bài tập'}
            </button>
          </div>
        </form>
      )}

      {/* List & Detail Split */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Danh sách bài tập ({assignments.length})
          </h3>
          {assignments.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <ClipboardList className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="text-xs text-slate-500 dark:text-slate-400">
                {isTeacherOrAdmin
                  ? classes.length === 0
                    ? 'Hãy tạo ít nhất một lớp học trước khi giao bài tập.'
                    : 'Chưa có bài tập nào được giao.'
                  : enrollments.length === 0
                    ? 'Hãy tham gia một lớp học để xem bài tập.'
                    : 'Chưa có bài tập nào trong lớp của bạn.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {assignments.map((asg) => {
                const selected = activeAssignment?.id === asg.id;
                return (
                  <button
                    key={asg.id}
                    type="button"
                    onClick={() => openAssignment(asg)}
                    className={`w-full text-left py-3 px-3 -mx-1 rounded-lg transition-colors ${
                      selected
                        ? 'bg-indigo-50 dark:bg-indigo-950/50'
                        : 'hover:bg-slate-50 dark:hover:bg-slate-800/60'
                    }`}
                  >
                    <p className="text-sm font-medium text-slate-900 dark:text-white">
                      {asg.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 mt-0.5">
                      {asg.className} · Hạn {asg.dueDate} · {asg.maxPoints} điểm
                    </p>
                  </button>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          {!activeAssignment ? (
            <div className="py-14 text-center text-sm text-slate-500 dark:text-slate-400">
              Chọn một bài tập bên trái để xem chi tiết và {isTeacherOrAdmin ? 'chấm bài nộp' : 'nộp bài làm'}.
            </div>
          ) : (
            <div className="space-y-6">
              <div className="space-y-2 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div className="text-xs text-slate-500 dark:text-slate-400">
                  {activeAssignment.className} · Hạn nộp {activeAssignment.dueDate} · Tối đa{' '}
                  <span className="font-mono tabular-nums">{activeAssignment.maxPoints}</span> điểm
                </div>
                <h3 className="text-lg font-bold text-slate-900 dark:text-white">
                  {activeAssignment.title}
                </h3>
                <div className="text-sm text-slate-700 dark:text-slate-200 pt-1">
                  <MathText text={activeAssignment.description} />
                </div>
              </div>

              {loadingWork ? (
                <p className="text-xs text-slate-500">Đang tải bài nộp...</p>
              ) : isTeacherOrAdmin ? (
                <div className="space-y-4">
                  <h4 className="text-sm font-semibold text-slate-900 dark:text-white">
                    Bài nộp của học sinh ({workList.length})
                  </h4>
                  {workList.length === 0 ? (
                    <p className="text-xs text-slate-500">Chưa có học sinh nào nộp bài tập này.</p>
                  ) : (
                    <div className="space-y-4">
                      {workList.map((w) => {
                        const gm = gradingMap[w.studentId] || { score: '0', feedback: '' };
                        return (
                          <div
                            key={w.studentId}
                            className="border border-slate-200 dark:border-slate-800 rounded-lg p-4 space-y-3"
                          >
                            <div className="flex items-center justify-between text-xs">
                              <span className="font-semibold text-slate-900 dark:text-white">
                                {w.studentName}
                              </span>
                              <span
                                className={
                                  w.status === 'graded'
                                    ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                                    : 'text-amber-600 dark:text-amber-400 font-medium'
                                }
                              >
                                {w.status === 'graded' ? `Đã chấm: ${w.score}đ` : 'Chờ chấm'}
                              </span>
                            </div>

                            <div className="text-sm text-slate-700 dark:text-slate-200 bg-slate-50 dark:bg-slate-950 p-3 rounded-lg">
                              <MathText text={w.content} />
                            </div>

                            <div className="grid grid-cols-1 sm:grid-cols-4 gap-3 items-end">
                              <div>
                                <label className="block text-[11px] text-slate-500 mb-1">Điểm số</label>
                                <input
                                  type="number"
                                  step="0.25"
                                  min={0}
                                  max={activeAssignment.maxPoints}
                                  value={gm.score}
                                  onChange={(e) =>
                                    setGradingMap((prev) => ({
                                      ...prev,
                                      [w.studentId]: { ...gm, score: e.target.value },
                                    }))
                                  }
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                                />
                              </div>
                              <div className="sm:col-span-2">
                                <label className="block text-[11px] text-slate-500 mb-1">Nhận xét</label>
                                <input
                                  type="text"
                                  value={gm.feedback}
                                  onChange={(e) =>
                                    setGradingMap((prev) => ({
                                      ...prev,
                                      [w.studentId]: { ...gm, feedback: e.target.value },
                                    }))
                                  }
                                  placeholder="Nhận xét cho học sinh..."
                                  className="w-full px-2.5 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                                />
                              </div>
                              <button
                                type="button"
                                onClick={() => handleGradeWork(w.studentId)}
                                className="inline-flex items-center justify-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
                              >
                                <CheckCircle2 className="w-3.5 h-3.5" />
                                <span>Lưu điểm</span>
                              </button>
                            </div>
                          </div>
                        );
                      })}
                    </div>
                  )}
                </div>
              ) : (
                <div className="space-y-4">
                  {(() => {
                    const myWork = workList.find((w) => w.studentId === profile.uid);
                    if (myWork?.status === 'graded') {
                      return (
                        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 space-y-2">
                          <p className="text-sm font-semibold text-emerald-700 dark:text-emerald-300">
                            Đã chấm điểm: {myWork.score} / {activeAssignment.maxPoints}
                          </p>
                          {myWork.feedback && (
                            <p className="text-xs text-slate-700 dark:text-slate-200">
                              Nhận xét của giáo viên: {myWork.feedback}
                            </p>
                          )}
                          <div className="pt-2 border-t border-emerald-200/70 dark:border-emerald-800 text-sm">
                            <MathText text={myWork.content} />
                          </div>
                        </div>
                      );
                    }

                    return (
                      <form onSubmit={handleSubmitStudentWork} className="space-y-3">
                        <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                          Bài làm của bạn (hỗ trợ công thức LaTeX $...$)
                        </label>
                        <textarea
                          rows={6}
                          required
                          value={studentAnswer}
                          onChange={(e) => setStudentAnswer(e.target.value)}
                          placeholder="Trình bày lời giải chi tiết..."
                          className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                        />
                        {studentAnswer.trim() && (
                          <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm">
                            <p className="text-[11px] font-medium text-slate-500 mb-1">
                              Xem trước KaTeX:
                            </p>
                            <MathText text={studentAnswer} />
                          </div>
                        )}
                        <button
                          type="submit"
                          disabled={submittingWork}
                          className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
                        >
                          <Send className="w-3.5 h-3.5" />
                          <span>
                            {submittingWork
                              ? 'Đang gửi...'
                              : myWork
                                ? 'Cập nhật bài nộp'
                                : 'Nộp bài tập'}
                          </span>
                        </button>
                      </form>
                    );
                  })()}
                </div>
              )}
            </div>
          )}
        </div>
      </div>
    </div>
  );
}
