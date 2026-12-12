import React, { useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
} from 'firebase/firestore';
import { CheckCircle2, ClipboardCheck, Sparkles } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import type { ExamQuestion, ExamSubmission } from '../types/study';

interface GradingQueueViewProps {
  submissions: ExamSubmission[];
  onRefresh: () => Promise<void>;
}

interface AiEssaySuggestion {
  suggestedScore: number;
  feedback: string;
  strengths: string[];
  improvements: string[];
}

export function GradingQueueView({ submissions, onRefresh }: GradingQueueViewProps) {
  const [filter, setFilter] = useState<'pending' | 'all'>('pending');
  const [selectedSub, setSelectedSub] = useState<ExamSubmission | null>(null);
  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [loadingQuestions, setLoadingQuestions] = useState(false);

  const [essayScoreInput, setEssayScoreInput] = useState('0');
  const [teacherFeedback, setTeacherFeedback] = useState('');
  const [saving, setSaving] = useState(false);
  const [aiLoadingId, setAiLoadingId] = useState<string | null>(null);
  const [aiSuggestions, setAiSuggestions] = useState<Record<string, AiEssaySuggestion>>({});
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  const visibleSubmissions = submissions.filter((s) => {
    if (s.status === 'in_progress') return false;
    if (filter === 'pending') return s.status === 'submitted';
    return true;
  });

  const openSubmission = async (sub: ExamSubmission) => {
    setSelectedSub(sub);
    setEssayScoreInput(String(sub.essayScore ?? 0));
    setTeacherFeedback(sub.teacherFeedback ?? '');
    setAiSuggestions({});
    setNotice('');
    setErrorMsg('');
    setLoadingQuestions(true);

    try {
      const snap = await getDocs(
        query(
          collection(db, 'exams', sub.examId, 'questions'),
          orderBy('orderIndex', 'asc'),
          limit(150),
        ),
      );
      setQuestions(
        snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) })),
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `exams/${sub.examId}/questions`);
    } finally {
      setLoadingQuestions(false);
    }
  };

  const handleRequestAiSuggestion = async (q: ExamQuestion) => {
    if (!selectedSub) return;
    setAiLoadingId(q.id);
    setErrorMsg('');
    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Phiên đăng nhập không hợp lệ.');

      const res = await fetch('/api/ai/grade-essay', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          questionContent: q.content,
          rubricOrAnswer: q.correctAnswer,
          maxPoints: q.points,
          studentAnswer: selectedSub.answers?.[q.id] || '',
          subject: selectedSub.subject,
        }),
      });
      const data = (await res.json()) as AiEssaySuggestion & { error?: string };
      if (!res.ok) throw new Error(data.error || 'Không thể lấy gợi ý từ AI.');

      setAiSuggestions((prev) => ({ ...prev, [q.id]: data }));
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi kết nối AI chấm bài.');
    } finally {
      setAiLoadingId(null);
    }
  };

  const applyAiSuggestion = (suggestion: AiEssaySuggestion) => {
    setEssayScoreInput(String(suggestion.suggestedScore));
    setTeacherFeedback((prev) => {
      const prefix = prev.trim() ? `${prev.trim()}\n\n` : '';
      return `${prefix}${suggestion.feedback}`;
    });
  };

  const handleSaveGrade = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!selectedSub) return;
    setSaving(true);
    setNotice('');
    setErrorMsg('');

    const essayPts = Math.max(0, Number(essayScoreInput) || 0);
    const totalScore = Math.round((selectedSub.autoScore + essayPts) * 100) / 100;

    try {
      await updateDoc(doc(db, 'submissions', selectedSub.id), {
        essayScore: essayPts,
        totalScore,
        teacherFeedback: teacherFeedback.trim().slice(0, 5000),
        status: 'graded',
        updatedAt: serverTimestamp(),
      });
      setNotice('Đã lưu điểm và hoàn tất chấm bài.');
      await onRefresh();
      setSelectedSub((prev) =>
        prev
          ? {
              ...prev,
              essayScore: essayPts,
              totalScore,
              teacherFeedback: teacherFeedback.trim(),
              status: 'graded',
            }
          : null,
      );
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `submissions/${selectedSub.id}`);
    } finally {
      setSaving(false);
    }
  };

  const essayQuestions = questions.filter((q) => q.type === 'essay');
  const maxEssayPoints =
    Math.round(essayQuestions.reduce((acc, q) => acc + (Number(q.points) || 0), 0) * 100) / 100;

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Chấm bài &amp; Duyệt điểm
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Xem điểm trắc nghiệm tự động và dùng Gemini AI gợi ý chấm điểm, nhận xét bài tự luận.
          </p>
        </div>

        <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg shrink-0">
          <button
            type="button"
            onClick={() => setFilter('pending')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              filter === 'pending'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Chờ chấm tự luận
          </button>
          <button
            type="button"
            onClick={() => setFilter('all')}
            className={`px-3 py-1.5 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
              filter === 'all'
                ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                : 'text-slate-600 dark:text-slate-300'
            }`}
          >
            Tất cả bài nộp
          </button>
        </div>
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}
      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Danh sách bài nộp ({visibleSubmissions.length})
          </h3>
          {visibleSubmissions.length === 0 ? (
            <div className="py-10 text-center space-y-2">
              <ClipboardCheck className="w-7 h-7 text-slate-400 mx-auto" />
              <p className="text-xs text-slate-500">
                {filter === 'pending'
                  ? 'Hiện không có bài thi nào chờ chấm tự luận.'
                  : 'Chưa có học sinh nào nộp bài.'}
              </p>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {visibleSubmissions.map((sub) => (
                <button
                  key={sub.id}
                  type="button"
                  onClick={() => openSubmission(sub)}
                  className={`w-full text-left py-3 px-3 -mx-1 rounded-lg transition-colors ${
                    selectedSub?.id === sub.id
                      ? 'bg-indigo-50 dark:bg-indigo-950/50'
                      : 'hover:bg-slate-50 dark:hover:bg-slate-800/50'
                  }`}
                >
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-semibold text-slate-900 dark:text-white">
                      {sub.studentName}
                    </span>
                    <span
                      className={
                        sub.status === 'graded'
                          ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                          : 'text-amber-600 dark:text-amber-400 font-medium'
                      }
                    >
                      {sub.status === 'graded' ? 'Đã chấm' : 'Chờ chấm'}
                    </span>
                  </div>
                  <p className="text-xs text-slate-500 dark:text-slate-400 truncate mt-0.5">
                    {sub.examTitle} · Điểm hiện tại:{' '}
                    <span className="font-mono tabular-nums">
                      {sub.totalScore}/{sub.maxScore}
                    </span>
                  </p>
                </button>
              ))}
            </div>
          )}
        </div>

        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6">
          {!selectedSub ? (
            <div className="py-16 text-center text-sm text-slate-500">
              Chọn một bài nộp bên trái để xem chi tiết câu trả lời và chấm điểm.
            </div>
          ) : loadingQuestions ? (
            <p className="text-xs text-slate-500">Đang tải nội dung bài làm...</p>
          ) : (
            <form onSubmit={handleSaveGrade} className="space-y-6">
              <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-200 dark:border-slate-800 pb-4">
                <div>
                  <h3 className="text-base font-bold text-slate-900 dark:text-white">
                    {selectedSub.studentName} — {selectedSub.examTitle}
                  </h3>
                  <p className="text-xs text-slate-500 tabular-nums">
                    Điểm tự động (khách quan): <strong>{selectedSub.autoScore}</strong> · Điểm tự luận tối đa: <strong>{maxEssayPoints}</strong>
                  </p>
                </div>
              </div>

              {essayQuestions.length === 0 ? (
                <p className="text-xs text-slate-500">
                  Đề thi này không có câu tự luận. Bạn vẫn có thể cập nhật nhận xét chung cho học sinh.
                </p>
              ) : (
                <div className="space-y-4">
                  {essayQuestions.map((q, idx) => {
                    const suggestion = aiSuggestions[q.id];
                    return (
                      <div
                        key={q.id}
                        className="p-4 rounded-xl border border-slate-200 dark:border-slate-800 space-y-3"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                            Câu tự luận {idx + 1} ({q.points} điểm)
                          </span>
                          <button
                            type="button"
                            disabled={aiLoadingId === q.id}
                            onClick={() => handleRequestAiSuggestion(q)}
                            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium hover:bg-indigo-100 dark:hover:bg-indigo-900/60 disabled:opacity-50"
                          >
                            <Sparkles className="w-3.5 h-3.5" />
                            <span>
                              {aiLoadingId === q.id ? 'AI đang phân tích...' : 'Gợi ý chấm bằng AI Gemini'}
                            </span>
                          </button>
                        </div>

                        <div className="text-sm text-slate-900 dark:text-white">
                          <MathText text={q.content} />
                        </div>

                        <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm">
                          <p className="text-[11px] text-slate-500 mb-1">Bài làm học sinh:</p>
                          <MathText text={selectedSub.answers?.[q.id] || '(Bỏ trống)'} />
                        </div>

                        {suggestion && (
                          <div className="p-3.5 rounded-lg bg-indigo-50/70 dark:bg-indigo-950/30 border border-indigo-200 dark:border-indigo-900 space-y-2 text-xs">
                            <div className="flex items-center justify-between">
                              <span className="font-semibold text-indigo-800 dark:text-indigo-300">
                                Điểm AI đề xuất: {suggestion.suggestedScore} / {q.points}
                              </span>
                              <button
                                type="button"
                                onClick={() => applyAiSuggestion(suggestion)}
                                className="px-2.5 py-1 rounded bg-indigo-600 text-white font-medium hover:bg-indigo-700"
                              >
                                Áp dụng gợi ý này
                              </button>
                            </div>
                            <div className="text-slate-700 dark:text-slate-200">
                              <MathText text={suggestion.feedback} />
                            </div>
                          </div>
                        )}
                      </div>
                    );
                  })}
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-3 gap-4 pt-2 border-t border-slate-200 dark:border-slate-800">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Tổng điểm tự luận
                  </label>
                  <input
                    type="number"
                    step="0.25"
                    min={0}
                    max={Math.max(100, maxEssayPoints)}
                    value={essayScoreInput}
                    onChange={(e) => setEssayScoreInput(e.target.value)}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                  />
                </div>
                <div className="sm:col-span-2">
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Nhận xét gửi học sinh
                  </label>
                  <textarea
                    rows={2}
                    value={teacherFeedback}
                    onChange={(e) => setTeacherFeedback(e.target.value)}
                    placeholder="Ghi chú đánh giá bài làm..."
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                </div>
              </div>

              <div className="flex justify-end">
                <button
                  type="submit"
                  disabled={saving}
                  className="inline-flex items-center gap-2 px-5 py-2.5 rounded-lg bg-emerald-600 text-white text-xs font-semibold hover:bg-emerald-700 disabled:opacity-50"
                >
                  <CheckCircle2 className="w-4 h-4" />
                  <span>{saving ? 'Đang lưu...' : 'Lưu điểm & Hoàn tất chấm'}</span>
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </div>
  );
}
