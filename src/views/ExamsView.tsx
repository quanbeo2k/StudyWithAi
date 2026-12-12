import React, { useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import { Check, Eye, FileUp, GraduationCap, Play, Plus, Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import type {
  AppSection,
  Classroom,
  Exam,
  ExamQuestion,
  ExamSubmission,
  QuestionItem,
  UserProfile,
} from '../types/study';
import { QUESTION_TYPE_LABELS, SUBJECT_OPTIONS } from '../types/study';

interface ExamsViewProps {
  profile: UserProfile;
  classes: Classroom[];
  exams: Exam[];
  questions: QuestionItem[];
  submissions: ExamSubmission[];
  onRefresh: () => Promise<void>;
  onStartExam: (exam: Exam) => void;
  onNavigate: (section: AppSection) => void;
}

export function ExamsView({
  profile,
  classes,
  exams,
  questions,
  submissions,
  onRefresh,
  onStartExam,
  onNavigate,
}: ExamsViewProps) {
  const isTeacherOrAdmin = profile.role === 'teacher' || profile.role === 'admin';
  const [showBuilder, setShowBuilder] = useState(false);
  const [title, setTitle] = useState('');
  const [description, setDescription] = useState('');
  const [subject, setSubject] = useState(SUBJECT_OPTIONS[0]);
  const [classId, setClassId] = useState(classes[0]?.id || '');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [publishNow, setPublishNow] = useState(true);
  const [allowReview, setAllowReview] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const [previewExam, setPreviewExam] = useState<Exam | null>(null);
  const [previewQuestions, setPreviewQuestions] = useState<ExamQuestion[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);

  const toggleQuestion = (qId: string) => {
    setSelectedQuestionIds((prev) =>
      prev.includes(qId) ? prev.filter((id) => id !== qId) : [...prev, qId],
    );
  };

  const handleCreateExam = async (e: React.FormEvent) => {
    e.preventDefault();
    const targetClass = classes.find((c) => c.id === (classId || classes[0]?.id));
    if (!targetClass || !title.trim() || selectedQuestionIds.length === 0) return;

    setSaving(true);
    setNotice('');
    const chosenQuestions = questions.filter((q) => selectedQuestionIds.includes(q.id));
    const totalPoints =
      Math.round(chosenQuestions.reduce((acc, q) => acc + (Number(q.points) || 1), 0) * 100) / 100;
    const examId = `exam_${Date.now()}`;

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      batch.set(doc(db, 'exams', examId), {
        title: title.trim().slice(0, 160),
        description: description.trim().slice(0, 1000),
        subject,
        classId: targetClass.id,
        className: targetClass.name,
        teacherId: profile.uid,
        teacherName: profile.displayName,
        durationMinutes: Math.max(1, Math.min(300, Number(durationMinutes) || 45)),
        status: publishNow ? 'published' : 'draft',
        questionCount: chosenQuestions.length,
        totalPoints,
        sourceType: 'manual',
        allowReview,
        createdAt: now,
        updatedAt: now,
      });

      chosenQuestions.forEach((q, idx) => {
        const qDocId = `eq_${idx + 1}_${Date.now()}`;
        batch.set(doc(db, 'exams', examId, 'questions', qDocId), {
          examId,
          teacherId: profile.uid,
          orderIndex: idx,
          type: q.type,
          content: q.content,
          options: q.options,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
          latexValid: q.latexValid,
        });
      });

      await batch.commit();
      setTitle('');
      setDescription('');
      setSelectedQuestionIds([]);
      setShowBuilder(false);
      setNotice('Đã tạo đề thi thành công.');
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `exams/${examId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleToggleStatus = async (exam: Exam, nextStatus: 'published' | 'closed') => {
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `exams/${exam.id}`);
    }
  };

  const handleToggleAllowReview = async (exam: Exam) => {
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        allowReview: exam.allowReview === false,
        updatedAt: serverTimestamp(),
      });
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `exams/${exam.id}`);
    }
  };

  const handleDeleteExam = async (examId: string) => {
    try {
      await deleteDoc(doc(db, 'exams', examId));
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `exams/${examId}`);
    }
  };

  const handlePreviewExam = async (exam: Exam) => {
    setPreviewExam(exam);
    setLoadingPreview(true);
    try {
      const snap = await getDocs(
        query(
          collection(db, 'exams', exam.id, 'questions'),
          orderBy('orderIndex', 'asc'),
          limit(150),
        ),
      );
      setPreviewQuestions(
        snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) })),
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `exams/${exam.id}/questions`);
    } finally {
      setLoadingPreview(false);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">Kỳ thi trực tuyến</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isTeacherOrAdmin
              ? 'Tạo đề thi từ ngân hàng câu hỏi hoặc nhập nhanh từ tài liệu bằng AI.'
              : 'Tham gia các kỳ thi được mở trong lớp của bạn và xem kết quả chấm tự động.'}
          </p>
        </div>

        {isTeacherOrAdmin && (
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => onNavigate('ai_importer')}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 whitespace-nowrap"
            >
              <FileUp className="w-4 h-4" />
              <span>Nhập từ file AI</span>
            </button>
            <button
              type="button"
              disabled={classes.length === 0 || questions.length === 0}
              onClick={() => {
                setClassId(classes[0]?.id || '');
                setShowBuilder((v) => !v);
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 whitespace-nowrap"
            >
              <Plus className="w-4 h-4" />
              <span>Tạo đề từ ngân hàng</span>
            </button>
          </div>
        )}
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {isTeacherOrAdmin && (classes.length === 0 || questions.length === 0) && (
        <div className="p-4 rounded-xl bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-600 dark:text-slate-300">
          Lưu ý: Để tạo đề thi thủ công từ ngân hàng câu hỏi, bạn cần có ít nhất 1 lớp học và 1 câu hỏi trong ngân hàng. Hoặc dùng <strong>Nhập từ file AI</strong> để tạo trực tiếp từ tài liệu (cần có ít nhất 1 lớp học).
        </div>
      )}

      {/* Manual Exam Builder */}
      {isTeacherOrAdmin && showBuilder && (
        <form
          onSubmit={handleCreateExam}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
        >
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Lắp đề thi từ ngân hàng câu hỏi
          </h3>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Tên kỳ thi
              </label>
              <input
                type="text"
                required
                value={title}
                onChange={(e) => setTitle(e.target.value)}
                placeholder="Ví dụ: Kiểm tra giữa kỳ I — Giải tích 12"
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Lớp áp dụng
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
                Thời gian (phút)
              </label>
              <input
                type="number"
                min={1}
                max={300}
                value={durationMinutes}
                onChange={(e) => setDurationMinutes(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Môn học
              </label>
              <select
                value={subject}
                onChange={(e) => setSubject(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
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
                Ghi chú cho học sinh
              </label>
              <input
                type="text"
                value={description}
                onChange={(e) => setDescription(e.target.value)}
                placeholder="Quy định làm bài..."
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
          </div>

          <div className="space-y-2">
            <p className="text-xs font-medium text-slate-700 dark:text-slate-300">
              Chọn câu hỏi ({selectedQuestionIds.length} đã chọn)
            </p>
            <div className="max-h-64 overflow-y-auto divide-y divide-slate-200 dark:divide-slate-800 border border-slate-200 dark:border-slate-800 rounded-lg">
              {questions.map((q) => {
                const checked = selectedQuestionIds.includes(q.id);
                return (
                  <label
                    key={q.id}
                    className="flex items-start gap-3 p-3 cursor-pointer hover:bg-slate-50 dark:hover:bg-slate-800/50"
                  >
                    <input
                      type="checkbox"
                      checked={checked}
                      onChange={() => toggleQuestion(q.id)}
                      className="mt-1 rounded border-slate-300 text-indigo-600 focus:ring-indigo-500"
                    />
                    <div className="flex-1 min-w-0 text-xs space-y-1">
                      <div className="text-slate-500 dark:text-slate-400">
                        {QUESTION_TYPE_LABELS[q.type]} · {q.subject} · {q.points}đ
                      </div>
                      <div className="text-sm text-slate-900 dark:text-white line-clamp-2">
                        <MathText text={q.content} />
                      </div>
                    </div>
                  </label>
                );
              })}
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-4">
            <div className="flex flex-wrap items-center gap-4">
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={publishNow}
                  onChange={(e) => setPublishNow(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span>Xuất bản ngay để học sinh vào thi</span>
              </label>
              <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={allowReview}
                  onChange={(e) => setAllowReview(e.target.checked)}
                  className="rounded border-slate-300 text-indigo-600"
                />
                <span>Cho phép học sinh xem đáp án &amp; lời giải sau khi nộp</span>
              </label>
            </div>
            <div className="flex gap-3">
              <button
                type="button"
                onClick={() => setShowBuilder(false)}
                className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
              >
                Hủy
              </button>
              <button
                type="submit"
                disabled={saving || selectedQuestionIds.length === 0}
                className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
              >
                {saving ? 'Đang tạo...' : 'Lưu đề thi'}
              </button>
            </div>
          </div>
        </form>
      )}

      {/* Exam List */}
      {exams.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-2">
          <GraduationCap className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            {isTeacherOrAdmin
              ? 'Chưa có đề thi nào. Hãy dùng Nhập từ file AI hoặc Tạo đề từ ngân hàng.'
              : 'Chưa có kỳ thi nào đang mở trong các lớp bạn tham gia.'}
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          {exams.map((exam) => {
            const mySub = submissions.find(
              (s) => s.examId === exam.id && s.studentId === profile.uid,
            );
            return (
              <div
                key={exam.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 flex flex-col justify-between space-y-4"
              >
                <div className="space-y-2">
                  <div className="flex items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                    <span>
                      {exam.className} · {exam.subject}
                    </span>
                    <span
                      className={`font-medium ${
                        exam.status === 'published'
                          ? 'text-emerald-600 dark:text-emerald-400'
                          : exam.status === 'draft'
                            ? 'text-amber-600 dark:text-amber-400'
                            : 'text-slate-500'
                      }`}
                    >
                      {exam.status === 'published'
                        ? 'Đang mở'
                        : exam.status === 'draft'
                          ? 'Bản nháp'
                          : 'Đã đóng'}
                    </span>
                  </div>
                  <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                    {exam.title}
                  </h3>
                  {exam.description && (
                    <p className="text-xs text-slate-500 dark:text-slate-400 line-clamp-2">
                      {exam.description}
                    </p>
                  )}
                  <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400 tabular-nums">
                    <span>{exam.durationMinutes} phút</span>
                    <span aria-hidden="true">·</span>
                    <span>{exam.questionCount} câu hỏi</span>
                    <span aria-hidden="true">·</span>
                    <span>Thang {exam.totalPoints} điểm</span>
                  </div>
                </div>

                <div className="pt-3 border-t border-slate-100 dark:border-slate-800 flex flex-wrap items-center justify-between gap-2">
                  {isTeacherOrAdmin ? (
                    <>
                      <div className="flex flex-wrap items-center gap-3 text-xs">
                        <button
                          type="button"
                          onClick={() => handlePreviewExam(exam)}
                          className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                        >
                          <Eye className="w-3.5 h-3.5" />
                          <span>Xem đề</span>
                        </button>
                        {exam.status !== 'published' ? (
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(exam, 'published')}
                            className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline font-medium"
                          >
                            <Check className="w-3.5 h-3.5" />
                            <span>Mở thi</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            onClick={() => handleToggleStatus(exam, 'closed')}
                            className="text-amber-600 dark:text-amber-400 hover:underline font-medium"
                          >
                            Đóng đề
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() => handleToggleAllowReview(exam)}
                          className="text-slate-600 dark:text-slate-300 hover:underline font-medium"
                        >
                          {exam.allowReview === false ? 'Mở đáp án' : 'Ẩn đáp án'}
                        </button>
                      </div>
                      <button
                        type="button"
                        onClick={() => handleDeleteExam(exam.id)}
                        className="inline-flex items-center gap-1 text-xs text-red-600 dark:text-red-400 hover:underline"
                      >
                        <Trash2 className="w-3.5 h-3.5" />
                        <span>Xóa</span>
                      </button>
                    </>
                  ) : (
                    <div className="w-full flex items-center justify-between gap-3">
                      {(() => {
                        const hasSubmitted =
                          mySub?.status === 'submitted' || mySub?.status === 'graded';
                        const canEnter = exam.status === 'published' || hasSubmitted;
                        const canViewResults = exam.allowReview !== false;
                        return (
                          <>
                            {mySub ? (
                              <span className="text-xs text-slate-600 dark:text-slate-300 tabular-nums">
                                {mySub.status === 'in_progress'
                                  ? 'Đang làm dở'
                                  : canViewResults
                                    ? `Điểm: ${mySub.totalScore}/${mySub.maxScore}`
                                    : 'Đã nộp · Đang ẩn kết quả'}
                              </span>
                            ) : (
                              <span className="text-xs text-slate-500">Chưa làm bài</span>
                            )}
                            {canEnter ? (
                              <button
                                type="button"
                                onClick={() => onStartExam(exam)}
                                className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
                              >
                                <Play className="w-3.5 h-3.5" />
                                <span>
                                  {mySub?.status === 'in_progress'
                                    ? 'Tiếp tục làm'
                                    : hasSubmitted
                                      ? 'Xem chi tiết'
                                      : 'Bắt đầu làm bài'}
                                </span>
                              </button>
                            ) : (
                              <span className="text-xs font-medium text-slate-400">Đã đóng</span>
                            )}
                          </>
                        );
                      })()}
                    </div>
                  )}
                </div>
              </div>
            );
          })}
        </div>
      )}

      {/* Preview Modal */}
      {previewExam && (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <div>
              <h3 className="text-base font-bold text-slate-900 dark:text-white">
                Xem trước đề thi: {previewExam.title}
              </h3>
              <p className="text-xs text-slate-500">
                {previewExam.questionCount} câu hỏi · {previewExam.durationMinutes} phút
              </p>
            </div>
            <button
              type="button"
              onClick={() => setPreviewExam(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Đóng
            </button>
          </div>
          {loadingPreview ? (
            <p className="text-xs text-slate-500">Đang tải danh sách câu hỏi...</p>
          ) : (
            <div className="space-y-4">
              {previewQuestions.map((q, idx) => (
                <div
                  key={q.id}
                  className="p-4 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 space-y-2"
                >
                  <div className="text-xs text-slate-500 flex items-center justify-between">
                    <span>
                      Câu {idx + 1} · {QUESTION_TYPE_LABELS[q.type]}
                    </span>
                    <span className="font-mono">{q.points} điểm</span>
                  </div>
                  <div className="text-sm text-slate-900 dark:text-white">
                    <MathText text={q.content} />
                  </div>
                  {q.options.length > 0 && (
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs">
                      {q.options.map((opt, oIdx) => (
                        <div key={oIdx} className="p-2 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800">
                          <MathText text={opt} />
                        </div>
                      ))}
                    </div>
                  )}
                  {q.correctAnswer && (
                    <p className="text-xs text-emerald-600 dark:text-emerald-400">
                      Đáp án: {q.correctAnswer}
                    </p>
                  )}
                </div>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
