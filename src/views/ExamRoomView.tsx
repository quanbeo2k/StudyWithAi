import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
} from 'firebase/firestore';
import {
  AlertTriangle,
  ArrowLeft,
  CheckCircle2,
  Clock,
  Flag,
  Save,
  Send,
  Sparkles,
} from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import { calculateAutoScore } from '../utils/latex';
import type {
  Exam,
  ExamQuestion,
  ExamSubmission,
  UserProfile,
} from '../types/study';
import { QUESTION_TYPE_LABELS } from '../types/study';

interface ExamRoomViewProps {
  profile: UserProfile;
  exam: Exam;
  onExit: () => void;
  onSubmitted: () => Promise<void>;
  onAskTutor: (contextText: string, subject: string) => void;
}

export function ExamRoomView({
  profile,
  exam,
  onExit,
  onSubmitted,
  onAskTutor,
}: ExamRoomViewProps) {
  const submissionId = `${exam.id}_${profile.uid}`;
  const draftStorageKey = `studyai_draft_${submissionId}`;

  const [questions, setQuestions] = useState<ExamQuestion[]>([]);
  const [submission, setSubmission] = useState<ExamSubmission | null>(null);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [flaggedIds, setFlaggedIds] = useState<Record<string, boolean>>({});
  const [currentIdx, setCurrentIdx] = useState(0);
  const [loading, setLoading] = useState(true);
  const [submitting, setSubmitting] = useState(false);
  const [savingDraft, setSavingDraft] = useState(false);
  const [lastSavedAt, setLastSavedAt] = useState<string>('');
  const [secondsLeft, setSecondsLeft] = useState(exam.durationMinutes * 60);
  const [confirmSubmit, setConfirmSubmit] = useState(false);
  const [closedBlocked, setClosedBlocked] = useState(false);

  const answersRef = useRef(answers);
  answersRef.current = answers;
  const saveTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const autoSubmittedRef = useRef(false);

  // Load exam questions + existing or new submission
  useEffect(() => {
    let active = true;
    async function initRoom() {
      setLoading(true);
      setClosedBlocked(false);
      try {
        const subRef = doc(db, 'submissions', submissionId);
        const subSnap = await getDoc(subRef);
        const existingSub = subSnap.exists()
          ? ({
              id: subSnap.id,
              ...(subSnap.data() as Omit<ExamSubmission, 'id'>),
            } as ExamSubmission)
          : null;

        const hasCompletedSubmission =
          existingSub !== null &&
          (existingSub.status === 'submitted' || existingSub.status === 'graded');

        // Block entering or starting an unsubmitted attempt when the exam is no longer published
        if (exam.status !== 'published' && !hasCompletedSubmission) {
          if (!active) return;
          setQuestions([]);
          setSubmission(existingSub);
          setClosedBlocked(true);
          return;
        }

        const qSnap = await getDocs(
          query(
            collection(db, 'exams', exam.id, 'questions'),
            orderBy('orderIndex', 'asc'),
            limit(150),
          ),
        );
        const loadedQuestions: ExamQuestion[] = qSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ExamQuestion, 'id'>),
        }));

        let activeSub: ExamSubmission;
        if (existingSub) {
          activeSub = existingSub;
        } else {
          const maxScore =
            Math.round(loadedQuestions.reduce((a, q) => a + (Number(q.points) || 1), 0) * 100) /
            100;
          await setDoc(subRef, {
            examId: exam.id,
            examTitle: exam.title,
            subject: exam.subject,
            classId: exam.classId,
            teacherId: exam.teacherId,
            studentId: profile.uid,
            studentName: profile.displayName,
            status: 'in_progress',
            answers: {},
            autoScore: 0,
            essayScore: 0,
            totalScore: 0,
            maxScore: maxScore || exam.totalPoints || 10,
            teacherFeedback: '',
            startedAt: serverTimestamp(),
            updatedAt: serverTimestamp(),
          });
          const createdSnap = await getDoc(subRef);
          activeSub = {
            id: createdSnap.id,
            ...(createdSnap.data() as Omit<ExamSubmission, 'id'>),
          };
        }

        if (!active) return;

        // Recover local draft if newer / in_progress
        let mergedAnswers = activeSub.answers || {};
        if (activeSub.status === 'in_progress') {
          try {
            const rawLocal = localStorage.getItem(draftStorageKey);
            if (rawLocal) {
              const parsedLocal = JSON.parse(rawLocal) as Record<string, string>;
              mergedAnswers = { ...mergedAnswers, ...parsedLocal };
            }
          } catch {
            // ignore storage errors
          }
        }

        // Compute remaining time from startedAt
        const startedMillis =
          (activeSub.startedAt as { toMillis?: () => number })?.toMillis?.() ?? Date.now();
        const elapsedSec = Math.max(0, Math.floor((Date.now() - startedMillis) / 1000));
        const remaining = Math.max(0, exam.durationMinutes * 60 - elapsedSec);

        setQuestions(loadedQuestions);
        setSubmission(activeSub);
        setAnswers(mergedAnswers);
        setSecondsLeft(remaining);
      } catch (error) {
        handleFirestoreError(error, OperationType.GET, `submissions/${submissionId}`);
      } finally {
        if (active) setLoading(false);
      }
    }
    initRoom();
    return () => {
      active = false;
      if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    };
  }, [exam.id, exam.title, exam.subject, exam.classId, exam.teacherId, exam.durationMinutes, exam.totalPoints, exam.status, profile.uid, profile.displayName, submissionId, draftStorageKey]);

  const persistDraftToFirestore = useCallback(
    async (draftAnswers: Record<string, string>) => {
      if (!submission || submission.status !== 'in_progress') return;
      setSavingDraft(true);
      try {
        await updateDoc(doc(db, 'submissions', submissionId), {
          answers: draftAnswers,
          updatedAt: serverTimestamp(),
        });
        setLastSavedAt(
          new Date().toLocaleTimeString('vi-VN', {
            hour: '2-digit',
            minute: '2-digit',
            second: '2-digit',
          }),
        );
      } catch (error) {
        handleFirestoreError(error, OperationType.UPDATE, `submissions/${submissionId}`);
      } finally {
        setSavingDraft(false);
      }
    },
    [submission, submissionId],
  );

  const handleAnswerChange = (questionId: string, value: string) => {
    if (!submission || submission.status !== 'in_progress') return;
    const next = { ...answers, [questionId]: value };
    setAnswers(next);
    try {
      localStorage.setItem(draftStorageKey, JSON.stringify(next));
    } catch {
      // ignore storage quota errors
    }

    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);
    saveTimerRef.current = setTimeout(() => {
      persistDraftToFirestore(answersRef.current);
    }, 1500);
  };

  const handleFinalSubmit = useCallback(async () => {
    if (!submission || submission.status !== 'in_progress' || submitting) return;
    if (saveTimerRef.current) clearTimeout(saveTimerRef.current);

    setSubmitting(true);
    try {
      const currentAnswers = answersRef.current;
      const graded = calculateAutoScore(questions, currentAnswers);
      const nextStatus = graded.hasEssay ? 'submitted' : 'graded';

      await updateDoc(doc(db, 'submissions', submissionId), {
        answers: currentAnswers,
        status: nextStatus,
        autoScore: graded.autoScore,
        totalScore: graded.autoScore,
        submittedAt: serverTimestamp(),
        updatedAt: serverTimestamp(),
      });

      try {
        localStorage.removeItem(draftStorageKey);
      } catch {
        // ignore
      }

      const refreshed = await getDoc(doc(db, 'submissions', submissionId));
      setSubmission({
        id: refreshed.id,
        ...(refreshed.data() as Omit<ExamSubmission, 'id'>),
      });
      setConfirmSubmit(false);
      await onSubmitted();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `submissions/${submissionId}`);
    } finally {
      setSubmitting(false);
    }
  }, [submission, submitting, questions, submissionId, draftStorageKey, onSubmitted]);

  // Countdown timer
  useEffect(() => {
    if (loading || !submission || submission.status !== 'in_progress') return;

    if (secondsLeft <= 0 && !autoSubmittedRef.current) {
      autoSubmittedRef.current = true;
      handleFinalSubmit();
      return;
    }

    const timer = setInterval(() => {
      setSecondsLeft((prev) => {
        if (prev <= 1) {
          clearInterval(timer);
          return 0;
        }
        return prev - 1;
      });
    }, 1000);

    return () => clearInterval(timer);
  }, [loading, submission, secondsLeft, handleFinalSubmit]);

  const formattedClock = useMemo(() => {
    const mins = Math.floor(secondsLeft / 60);
    const secs = secondsLeft % 60;
    return `${String(mins).padStart(2, '0')}:${String(secs).padStart(2, '0')}`;
  }, [secondsLeft]);

  if (loading) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500">
        Đang chuẩn bị phòng thi và tải câu hỏi...
      </div>
    );
  }

  if (closedBlocked) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Kỳ thi này đã đóng và bạn chưa hoàn thành nộp bài, nên không thể truy cập nội dung đề thi.
        </p>
        <button
          type="button"
          onClick={onExit}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
        >
          Quay lại danh sách kỳ thi
        </button>
      </div>
    );
  }

  if (!submission || questions.length === 0) {
    return (
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center space-y-4">
        <p className="text-sm text-slate-600 dark:text-slate-300">
          Đề thi chưa có câu hỏi hoặc không thể khởi tạo phiên làm bài.
        </p>
        <button
          type="button"
          onClick={onExit}
          className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
        >
          Quay lại
        </button>
      </div>
    );
  }

  const isCompleted = submission.status !== 'in_progress';
  const canViewResults = exam.allowReview !== false;
  const scoreBreakdown =
    isCompleted && canViewResults ? calculateAutoScore(questions, submission.answers || {}) : null;

  // Post-submit Review View (Read-only, respects closed exams and exam.allowReview)
  if (isCompleted) {
    return (
      <div className="space-y-6">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <button
            type="button"
            onClick={onExit}
            className="inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-100 dark:hover:bg-slate-800"
          >
            <ArrowLeft className="w-4 h-4" />
            <span>Quay lại danh sách kỳ thi</span>
          </button>

          <button
            type="button"
            onClick={() =>
              onAskTutor(
                canViewResults
                  ? `Tôi vừa hoàn thành bài thi "${exam.title}" (${exam.subject}) với điểm ${submission.totalScore}/${submission.maxScore}. Hãy giúp tôi ôn tập các phần kiến thức trọng tâm của môn này.`
                  : `Tôi vừa hoàn thành bài thi "${exam.title}" (${exam.subject}). Hãy giúp tôi ôn tập các phần kiến thức trọng tâm của môn này.`,
                exam.subject,
              )
            }
            className="inline-flex items-center gap-2 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            <Sparkles className="w-4 h-4" />
            <span>Hỏi Gia sư AI về bài thi</span>
          </button>
        </div>

        {!canViewResults && (
          <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-xl p-4 text-xs text-amber-800 dark:text-amber-200">
            Giáo viên chưa mở chế độ xem kết quả chi tiết, đáp án đúng và lời giải cho kỳ thi này. Bạn vẫn có thể xem lại câu hỏi và bài làm đã nộp của mình.
          </div>
        )}

        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 grid grid-cols-1 sm:grid-cols-4 gap-6">
          <div>
            <p className="text-xs text-slate-500">Tổng điểm hiện tại</p>
            <p className="text-3xl font-bold text-slate-900 dark:text-white font-mono tabular-nums mt-1">
              {canViewResults ? `${submission.totalScore} / ${submission.maxScore}` : 'Đang ẩn'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Điểm chấm tự động</p>
            <p className="text-xl font-semibold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums mt-1">
              {canViewResults ? submission.autoScore : 'Đang ẩn'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Điểm tự luận</p>
            <p className="text-xl font-semibold text-indigo-600 dark:text-indigo-400 font-mono tabular-nums mt-1">
              {!canViewResults
                ? 'Đang ẩn'
                : submission.status === 'graded'
                  ? submission.essayScore
                  : 'Chờ chấm'}
            </p>
          </div>
          <div>
            <p className="text-xs text-slate-500">Trạng thái bài thi</p>
            <p className="text-sm font-semibold text-slate-900 dark:text-white mt-2">
              {submission.status === 'graded' ? 'Đã hoàn tất chấm điểm' : 'Đã nộp · Chờ chấm tự luận'}
            </p>
          </div>
        </div>

        {canViewResults && submission.teacherFeedback && (
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-1">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Nhận xét của giáo viên
            </h3>
            <div className="text-sm text-slate-700 dark:text-slate-200">
              <MathText text={submission.teacherFeedback} />
            </div>
          </div>
        )}

        <div className="space-y-4">
          {questions.map((q, idx) => {
            const stuAns = submission.answers?.[q.id] || '';
            const info = scoreBreakdown?.breakdown[q.id];
            return (
              <div
                key={q.id}
                className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3"
              >
                <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                  <span className="font-semibold text-slate-900 dark:text-white">
                    Câu {idx + 1} · {QUESTION_TYPE_LABELS[q.type]}
                  </span>
                  <div className="flex items-center gap-3">
                    {!canViewResults ? (
                      <span className="text-slate-500 dark:text-slate-400 font-medium tabular-nums">
                        Đã nộp ({q.points}đ)
                      </span>
                    ) : q.type === 'essay' ? (
                      <span className="text-indigo-600 dark:text-indigo-400 font-medium">
                        Tự luận ({q.points}đ)
                      </span>
                    ) : info?.isCorrect ? (
                      <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 font-medium tabular-nums">
                        <CheckCircle2 className="w-3.5 h-3.5" />
                        <span>Đúng (+{info.earned}/{info.max}đ)</span>
                      </span>
                    ) : (
                      <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400 font-medium tabular-nums">
                        <AlertTriangle className="w-3.5 h-3.5" />
                        <span>
                          {info && info.earned > 0
                            ? `Đúng một phần (+${info.earned}/${info.max}đ)`
                            : `Chưa đúng (0/${info?.max ?? q.points}đ)`}
                        </span>
                      </span>
                    )}
                    <button
                      type="button"
                      onClick={() =>
                        onAskTutor(
                          canViewResults
                            ? `Hãy giải thích chi tiết câu hỏi sau và chỉ ra cách làm đúng:\nĐề bài: ${q.content}\nPhương án: ${q.options.join(' | ')}\nĐáp án của tôi: ${stuAns || '(Bỏ trống)'}\nĐáp án chuẩn: ${q.correctAnswer}`
                            : `Hãy giúp tôi hiểu kiến thức liên quan đến câu hỏi sau:\nĐề bài: ${q.content}\nPhương án: ${q.options.join(' | ')}\nBài làm của tôi: ${stuAns || '(Bỏ trống)'}`,
                          exam.subject,
                        )
                      }
                      className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                    >
                      Hỏi Gia sư AI
                    </button>
                  </div>
                </div>

                <div className="text-sm text-slate-900 dark:text-white">
                  <MathText text={q.content} />
                </div>

                <div className={`grid grid-cols-1 ${canViewResults ? 'sm:grid-cols-2' : ''} gap-3 text-xs`}>
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                    <p className="text-slate-500 mb-1">Bài làm của bạn</p>
                    <div className="font-medium text-slate-900 dark:text-white">
                      {stuAns ? <MathText text={stuAns} /> : <span className="italic text-slate-400">Chưa trả lời</span>}
                    </div>
                  </div>
                  {canViewResults && (
                    <div className="p-3 rounded-lg bg-emerald-50/50 dark:bg-emerald-950/20 border border-emerald-200 dark:border-emerald-900">
                      <p className="text-emerald-700 dark:text-emerald-400 mb-1">
                        {q.type === 'essay' ? 'Hướng dẫn chấm / Đáp án mẫu' : 'Đáp án chuẩn'}
                      </p>
                      <div className="font-medium text-slate-900 dark:text-white">
                        {q.correctAnswer ? <MathText text={q.correctAnswer} /> : 'Chấm theo biểu điểm giáo viên'}
                      </div>
                    </div>
                  )}
                </div>

                {canViewResults && q.explanation && (
                  <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 text-xs text-slate-700 dark:text-slate-300">
                    <span className="font-semibold">Lời giải chi tiết: </span>
                    <MathText text={q.explanation} />
                  </div>
                )}
              </div>
            );
          })}
        </div>
      </div>
    );
  }

  // Active Exam Taking Interface
  const currentQ = questions[currentIdx];
  const currentAns = answers[currentQ.id] || '';
  const answeredCount = questions.filter((q) => (answers[q.id] || '').trim() !== '').length;

  return (
    <div className="space-y-6">
      {/* Top Exam Sticky Bar */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl px-5 py-3.5 flex flex-wrap items-center justify-between gap-4">
        <div className="min-w-0">
          <h2 className="text-base font-bold text-slate-900 dark:text-white truncate">
            {exam.title}
          </h2>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            {exam.subject} · Đã trả lời{' '}
            <span className="font-mono tabular-nums">
              {answeredCount}/{questions.length}
            </span>
            {savingDraft
              ? ' · Đang lưu nháp...'
              : lastSavedAt
                ? ` · Đã lưu lúc ${lastSavedAt}`
                : ''}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <div
            className={`inline-flex items-center gap-2 px-3.5 py-2 rounded-lg border font-mono text-sm font-semibold tabular-nums ${
              secondsLeft <= 300
                ? 'bg-red-50 dark:bg-red-950/40 border-red-200 dark:border-red-900 text-red-600 dark:text-red-400'
                : 'bg-slate-50 dark:bg-slate-950 border-slate-200 dark:border-slate-700 text-slate-900 dark:text-white'
            }`}
          >
            <Clock className="w-4 h-4" />
            <span>{formattedClock}</span>
          </div>

          <button
            type="button"
            onClick={() => persistDraftToFirestore(answersRef.current)}
            className="inline-flex items-center gap-1.5 px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
          >
            <Save className="w-3.5 h-3.5" />
            <span className="hidden sm:inline">Lưu nháp</span>
          </button>

          <button
            type="button"
            onClick={() => setConfirmSubmit(true)}
            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            <Send className="w-3.5 h-3.5" />
            <span>Nộp bài</span>
          </button>
        </div>
      </div>

      {/* Confirm Submit Banner */}
      {confirmSubmit && (
        <div className="bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 rounded-xl p-4 flex flex-col sm:flex-row sm:items-center justify-between gap-4">
          <div className="text-sm text-amber-900 dark:text-amber-200">
            Bạn đã hoàn thành <strong>{answeredCount}/{questions.length}</strong> câu hỏi. Sau khi nộp bài sẽ không thể chỉnh sửa câu trả lời.
          </div>
          <div className="flex items-center gap-3 shrink-0">
            <button
              type="button"
              onClick={() => setConfirmSubmit(false)}
              className="px-3.5 py-2 rounded-lg border border-amber-300 dark:border-amber-800 text-xs font-medium"
            >
              Làm tiếp
            </button>
            <button
              type="button"
              disabled={submitting}
              onClick={handleFinalSubmit}
              className="px-4 py-2 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700 disabled:opacity-50"
            >
              {submitting ? 'Đang nộp...' : 'Xác nhận nộp bài'}
            </button>
          </div>
        </div>
      )}

      {/* Main Split: Question Stage + Navigator Palette */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
        <div className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-6">
          <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-3">
            <div className="text-xs text-slate-500 dark:text-slate-400">
              <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                Câu {currentIdx + 1} / {questions.length}
              </span>
              {' · '}
              <span>{QUESTION_TYPE_LABELS[currentQ.type]}</span>
              {' · '}
              <span className="font-mono tabular-nums">{currentQ.points} điểm</span>
            </div>

            <button
              type="button"
              onClick={() =>
                setFlaggedIds((prev) => ({ ...prev, [currentQ.id]: !prev[currentQ.id] }))
              }
              className={`inline-flex items-center gap-1.5 px-2.5 py-1 rounded-lg text-xs font-medium border ${
                flaggedIds[currentQ.id]
                  ? 'border-amber-300 bg-amber-50 text-amber-700 dark:border-amber-800 dark:bg-amber-950/40 dark:text-amber-300'
                  : 'border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300'
              }`}
            >
              <Flag className="w-3.5 h-3.5" />
              <span>{flaggedIds[currentQ.id] ? 'Đã đánh dấu' : 'Đánh dấu xem lại'}</span>
            </button>
          </div>

          <div className="text-base text-slate-900 dark:text-white leading-relaxed">
            <MathText text={currentQ.content} />
          </div>

          {/* Question Type Input */}
          {currentQ.type === 'multiple_choice' && (
            <div className="space-y-2.5">
              {currentQ.options.map((opt, idx) => {
                const letter = String.fromCharCode(65 + idx);
                const selected = currentAns === letter;
                return (
                  <button
                    key={idx}
                    type="button"
                    onClick={() => handleAnswerChange(currentQ.id, letter)}
                    className={`w-full text-left p-4 rounded-xl border transition-colors flex items-start gap-3 ${
                      selected
                        ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 text-slate-900 dark:text-white'
                        : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                    }`}
                  >
                    <span
                      className={`w-6 h-6 rounded-md flex items-center justify-center text-xs font-bold shrink-0 ${
                        selected
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-700 dark:text-slate-300'
                      }`}
                    >
                      {letter}
                    </span>
                    <div className="flex-1 text-sm">
                      <MathText text={opt.replace(/^[A-D][.)]\s*/i, '')} />
                    </div>
                  </button>
                );
              })}
            </div>
          )}

          {currentQ.type === 'true_false' && (
            <div className="space-y-3">
              {currentQ.correctAnswer.includes(',') || currentQ.options.length > 2 ? (
                <div className="space-y-2.5">
                  {currentQ.options.map((stmt, sIdx) => {
                    const currentParts = currentAns.split(',');
                    const val = currentParts[sIdx] || '';
                    const setStatementVal = (tf: 'Đ' | 'S') => {
                      const nextParts = Array.from(
                        { length: currentQ.options.length },
                        (_, i) => currentParts[i] || '',
                      );
                      nextParts[sIdx] = tf;
                      handleAnswerChange(currentQ.id, nextParts.join(','));
                    };
                    return (
                      <div
                        key={sIdx}
                        className="p-3.5 rounded-xl border border-slate-200 dark:border-slate-800 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                      >
                        <div className="text-sm flex-1">
                          <MathText text={stmt} />
                        </div>
                        <div className="flex items-center gap-2 shrink-0">
                          {(['Đ', 'S'] as const).map((choice) => (
                            <button
                              key={choice}
                              type="button"
                              onClick={() => setStatementVal(choice)}
                              className={`px-3.5 py-1.5 rounded-lg text-xs font-semibold border transition-colors ${
                                val === choice
                                  ? 'bg-indigo-600 border-indigo-600 text-white'
                                  : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300'
                              }`}
                            >
                              {choice === 'Đ' ? 'Đúng' : 'Sai'}
                            </button>
                          ))}
                        </div>
                      </div>
                    );
                  })}
                </div>
              ) : (
                <div className="grid grid-cols-2 gap-3">
                  {['Đúng', 'Sai'].map((label) => (
                    <button
                      key={label}
                      type="button"
                      onClick={() => handleAnswerChange(currentQ.id, label)}
                      className={`p-4 rounded-xl border text-sm font-medium transition-colors ${
                        currentAns === label
                          ? 'border-indigo-600 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300'
                          : 'border-slate-200 dark:border-slate-800 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                      }`}
                    >
                      {label}
                    </button>
                  ))}
                </div>
              )}
            </div>
          )}

          {currentQ.type === 'fill_blank' && (
            <div className="space-y-2">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Nhập đáp án ngắn gọn
              </label>
              <input
                type="text"
                value={currentAns}
                onChange={(e) => handleAnswerChange(currentQ.id, e.target.value)}
                placeholder="Nhập câu trả lời của bạn..."
                className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>
          )}

          {currentQ.type === 'essay' && (
            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-600 dark:text-slate-300">
                Trình bày bài tự luận (hỗ trợ công thức LaTeX $...$)
              </label>
              <textarea
                rows={7}
                value={currentAns}
                onChange={(e) => handleAnswerChange(currentQ.id, e.target.value)}
                placeholder="Nhập lời giải chi tiết..."
                className="w-full px-4 py-3 rounded-xl border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
              {currentAns.trim() && (
                <div className="p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm">
                  <p className="text-[11px] text-slate-500 mb-1">Xem trước công thức:</p>
                  <MathText text={currentAns} />
                </div>
              )}
            </div>
          )}

          <div className="pt-4 border-t border-slate-100 dark:border-slate-800 flex items-center justify-between">
            <button
              type="button"
              disabled={currentIdx === 0}
              onClick={() => {
                persistDraftToFirestore(answersRef.current);
                setCurrentIdx((i) => Math.max(0, i - 1));
              }}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium disabled:opacity-40"
            >
              Câu trước
            </button>
            <button
              type="button"
              disabled={currentIdx === questions.length - 1}
              onClick={() => {
                persistDraftToFirestore(answersRef.current);
                setCurrentIdx((i) => Math.min(questions.length - 1, i + 1));
              }}
              className="px-4 py-2 rounded-lg bg-slate-900 dark:bg-slate-100 text-white dark:text-slate-900 text-xs font-medium disabled:opacity-40"
            >
              Câu tiếp theo
            </button>
          </div>
        </div>

        {/* Right Question Navigator */}
        <aside className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
            Danh sách câu hỏi
          </h3>
          <div className="grid grid-cols-5 gap-2">
            {questions.map((q, idx) => {
              const answered = (answers[q.id] || '').trim() !== '';
              const flagged = !!flaggedIds[q.id];
              const isCurrent = idx === currentIdx;
              return (
                <button
                  key={q.id}
                  type="button"
                  onClick={() => {
                    persistDraftToFirestore(answersRef.current);
                    setCurrentIdx(idx);
                  }}
                  className={`h-10 rounded-lg text-xs font-mono font-semibold border transition-colors tabular-nums relative ${
                    isCurrent
                      ? 'border-indigo-600 ring-2 ring-indigo-500/30 bg-indigo-600 text-white'
                      : answered
                        ? 'border-emerald-300 bg-emerald-50 text-emerald-700 dark:border-emerald-800 dark:bg-emerald-950/40 dark:text-emerald-300'
                        : 'border-slate-200 dark:border-slate-700 text-slate-700 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800'
                  }`}
                >
                  {idx + 1}
                  {flagged && (
                    <span className="absolute top-0.5 right-1 text-[9px] text-amber-500">●</span>
                  )}
                </button>
              );
            })}
          </div>
          <div className="pt-3 border-t border-slate-100 dark:border-slate-800 space-y-1.5 text-xs text-slate-500 dark:text-slate-400">
            <p>Đã trả lời: {answeredCount} câu</p>
            <p>Chưa trả lời: {questions.length - answeredCount} câu</p>
            <p className="text-[11px]">
              Hệ thống tự động lưu bài làm mỗi 1,5 giây và khi chuyển câu.
            </p>
          </div>
        </aside>
      </div>
    </div>
  );
}
