import React, { useState } from 'react';
import {
  collection,
  deleteDoc,
  doc,
  getDoc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  updateDoc,
  writeBatch,
} from 'firebase/firestore';
import {
  Check,
  Copy,
  Edit3,
  Eye,
  FileUp,
  GraduationCap,
  Play,
  Plus,
  Trash2,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import { apiUrl } from '../utils/api';
import type {
  AppSection,
  Classroom,
  Exam,
  ExamAnswerKeyEntry,
  ExamQuestion,
  ExamSubmission,
  QuestionItem,
  QuestionType,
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

interface AnswerKeyMapDoc {
  examId: string;
  teacherId: string;
  keys: Record<
    string,
    {
      type: QuestionType;
      correctAnswer: string;
      explanation: string;
      points: number;
      orderIndex: number;
    }
  >;
}

async function syncExamVaultToServer(
  examId: string,
  meta: {
    durationMinutes: number;
    allowReview: boolean;
    startAt?: string;
    endAt?: string;
    maxAttempts?: number;
  },
  answerKeys: ExamAnswerKeyEntry[],
): Promise<{ ok: boolean; error?: string }> {
  try {
    const token = await auth.currentUser?.getIdToken();
    if (!token) {
      return { ok: false, error: 'Chưa xác thực phiên đăng nhập để đồng bộ khóa đáp án.' };
    }
    if (answerKeys.length === 0) {
      return { ok: false, error: 'Đề thi chưa có danh sách câu hỏi/đáp án để đồng bộ.' };
    }
    const res = await fetch(apiUrl(`/api/exams/${examId}/vault`), {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify({
        durationMinutes: meta.durationMinutes,
        allowReview: meta.allowReview,
        startAt: meta.startAt || '',
        endAt: meta.endAt || '',
        maxAttempts: meta.maxAttempts || 1,
        answerKeys,
      }),
    });
    if (!res.ok) {
      const payload = (await res.json().catch(() => ({}))) as { error?: string };
      return {
        ok: false,
        error: payload.error || `Không thể đồng bộ khóa chấm bài lên máy chủ (HTTP ${res.status}).`,
      };
    }
    return { ok: true };
  } catch (err) {
    console.warn('Vault sync warning:', err);
    return {
      ok: false,
      error: 'Không kết nối được máy chủ cục bộ để đồng bộ khóa đáp án.',
    };
  }
}

async function loadExamQuestionsWithKeys(examId: string): Promise<ExamQuestion[]> {
  const [qSnap, keySnap] = await Promise.all([
    getDocs(
      query(
        collection(db, 'exams', examId, 'questions'),
        orderBy('orderIndex', 'asc'),
        limit(150),
      ),
    ),
    getDoc(doc(db, 'exams', examId, 'answerKeys', 'main')).catch(() => null),
  ]);

  const keyData = keySnap && keySnap.exists() ? (keySnap.data() as AnswerKeyMapDoc) : null;

  return qSnap.docs.map((d) => {
    const base = { id: d.id, ...(d.data() as Omit<ExamQuestion, 'id'>) };
    const storedKey = keyData?.keys?.[d.id];
    if (storedKey) {
      return {
        ...base,
        correctAnswer: storedKey.correctAnswer ?? base.correctAnswer,
        explanation: storedKey.explanation ?? base.explanation,
      };
    }
    return base;
  });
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
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [selectedQuestionIds, setSelectedQuestionIds] = useState<string[]>([]);
  const [publishNow, setPublishNow] = useState(true);
  const [allowReview, setAllowReview] = useState(true);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');
  const [errorMsg, setErrorMsg] = useState('');

  // Preview state
  const [previewExam, setPreviewExam] = useState<Exam | null>(null);
  const [previewQuestions, setPreviewQuestions] = useState<ExamQuestion[]>([]);
  const [loadingPreview, setLoadingPreview] = useState(false);

  // Edit existing exam state
  const [editingExam, setEditingExam] = useState<Exam | null>(null);
  const [editTitle, setEditTitle] = useState('');
  const [editDescription, setEditDescription] = useState('');
  const [editSubject, setEditSubject] = useState(SUBJECT_OPTIONS[0]);
  const [editDuration, setEditDuration] = useState(45);
  const [editMaxAttempts, setEditMaxAttempts] = useState(1);
  const [editStartAt, setEditStartAt] = useState('');
  const [editEndAt, setEditEndAt] = useState('');
  const [editAllowReview, setEditAllowReview] = useState(true);
  const [editQuestions, setEditQuestions] = useState<ExamQuestion[]>([]);
  const [deletedQuestionIds, setDeletedQuestionIds] = useState<string[]>([]);
  const [loadingEdit, setLoadingEdit] = useState(false);
  const [savingEdit, setSavingEdit] = useState(false);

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
    setErrorMsg('');
    const chosenQuestions = questions.filter((q) => selectedQuestionIds.includes(q.id));
    const totalPoints =
      Math.round(chosenQuestions.reduce((acc, q) => acc + (Number(q.points) || 1), 0) * 100) / 100;
    const examId = `exam_${Date.now()}`;
    const safeDuration = Math.max(1, Math.min(300, Number(durationMinutes) || 45));
    const safeMaxAttempts = Math.max(1, Math.min(20, Number(maxAttempts) || 1));

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      const examPayload: Record<string, unknown> = {
        title: title.trim().slice(0, 160),
        description: description.trim().slice(0, 1000),
        subject,
        classId: targetClass.id,
        className: targetClass.name,
        teacherId: profile.uid,
        teacherName: profile.displayName,
        durationMinutes: safeDuration,
        status: publishNow ? 'published' : 'draft',
        questionCount: chosenQuestions.length,
        totalPoints,
        sourceType: 'manual',
        allowReview,
        maxAttempts: safeMaxAttempts,
        createdAt: now,
        updatedAt: now,
      };
      if (startAt.trim()) examPayload.startAt = startAt.trim();
      if (endAt.trim()) examPayload.endAt = endAt.trim();

      batch.set(doc(db, 'exams', examId), examPayload);

      const answerKeyMap: AnswerKeyMapDoc['keys'] = {};
      const vaultEntries: ExamAnswerKeyEntry[] = [];

      chosenQuestions.forEach((q, idx) => {
        const qDocId = `eq_${idx + 1}_${Date.now()}`;
        const qDoc: Record<string, unknown> = {
          examId,
          teacherId: profile.uid,
          orderIndex: idx,
          type: q.type,
          content: q.content,
          options: q.options,
          correctAnswer: '',
          explanation: '',
          points: q.points,
          latexValid: q.latexValid,
        };
        if (q.images && q.images.length > 0) qDoc.images = q.images;
        if (q.sharedPassage) qDoc.sharedPassage = q.sharedPassage;
        if (q.passageId) qDoc.passageId = q.passageId;

        batch.set(doc(db, 'exams', examId, 'questions', qDocId), qDoc);

        answerKeyMap[qDocId] = {
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
          orderIndex: idx,
        };
        vaultEntries.push({
          questionId: qDocId,
          orderIndex: idx,
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
        });
      });

      batch.set(doc(db, 'exams', examId, 'answerKeys', 'main'), {
        examId,
        teacherId: profile.uid,
        keys: answerKeyMap,
        updatedAt: now,
      });

      await batch.commit();
      const vaultSync = await syncExamVaultToServer(
        examId,
        {
          durationMinutes: safeDuration,
          allowReview,
          startAt: startAt.trim(),
          endAt: endAt.trim(),
          maxAttempts: safeMaxAttempts,
        },
        vaultEntries,
      );

      setTitle('');
      setDescription('');
      setStartAt('');
      setEndAt('');
      setMaxAttempts(1);
      setSelectedQuestionIds([]);
      setShowBuilder(false);
      if (!vaultSync.ok && vaultSync.error) {
        setErrorMsg(`Đã lưu đề thi trên Firestore nhưng đồng bộ khóa đáp án máy chủ gặp lỗi: ${vaultSync.error}`);
      } else {
        setNotice('Đã tạo đề thi thành công và đồng bộ khóa chấm an toàn lên máy chủ.');
      }
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `exams/${examId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleOpenEdit = async (exam: Exam) => {
    setPreviewExam(null);
    setEditingExam(exam);
    setEditTitle(exam.title);
    setEditDescription(exam.description || '');
    setEditSubject(exam.subject);
    setEditDuration(exam.durationMinutes);
    setEditMaxAttempts(exam.maxAttempts || 1);
    setEditStartAt(exam.startAt || '');
    setEditEndAt(exam.endAt || '');
    setEditAllowReview(exam.allowReview !== false);
    setDeletedQuestionIds([]);
    setLoadingEdit(true);
    setErrorMsg('');
    setNotice('');

    try {
      const loaded = await loadExamQuestionsWithKeys(exam.id);
      setEditQuestions(loaded);
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, `exams/${exam.id}/questions`);
    } finally {
      setLoadingEdit(false);
    }
  };

  const handleSaveEdit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!editingExam || editQuestions.length === 0 || !editTitle.trim()) return;

    setSavingEdit(true);
    setNotice('');
    setErrorMsg('');

    const totalPoints =
      Math.round(editQuestions.reduce((acc, q) => acc + (Number(q.points) || 1), 0) * 100) / 100;
    const safeDuration = Math.max(1, Math.min(300, Number(editDuration) || 45));
    const safeMaxAttempts = Math.max(1, Math.min(20, Number(editMaxAttempts) || 1));

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      const examUpdatePayload: Record<string, unknown> = {
        title: editTitle.trim().slice(0, 160),
        description: editDescription.trim().slice(0, 1000),
        subject: editSubject,
        durationMinutes: safeDuration,
        questionCount: editQuestions.length,
        totalPoints,
        allowReview: editAllowReview,
        maxAttempts: safeMaxAttempts,
        startAt: editStartAt.trim(),
        endAt: editEndAt.trim(),
        updatedAt: now,
      };

      batch.update(doc(db, 'exams', editingExam.id), examUpdatePayload);

      for (const delId of deletedQuestionIds) {
        batch.delete(doc(db, 'exams', editingExam.id, 'questions', delId));
      }

      const answerKeyMap: AnswerKeyMapDoc['keys'] = {};
      const vaultEntries: ExamAnswerKeyEntry[] = [];

      editQuestions.forEach((q, idx) => {
        const qId = q.id;
        const isNew = qId.startsWith('new_');
        const targetId = isNew ? `eq_${idx + 1}_${Date.now()}` : qId;
        const sanitizedDoc: Record<string, unknown> = {
          examId: editingExam.id,
          teacherId: editingExam.teacherId,
          orderIndex: idx,
          type: q.type,
          content: q.content.trim().slice(0, 8000) || `Câu ${idx + 1}`,
          options: (q.options || []).map((o) => o.trim()).filter(Boolean).slice(0, 8),
          correctAnswer: '',
          explanation: '',
          points: Math.max(0.25, Number(q.points) || 1),
          latexValid: q.latexValid !== false,
        };
        if (q.images && q.images.length > 0) sanitizedDoc.images = q.images;
        if (q.sharedPassage) sanitizedDoc.sharedPassage = q.sharedPassage;
        if (q.passageId) sanitizedDoc.passageId = q.passageId;

        batch.set(doc(db, 'exams', editingExam.id, 'questions', targetId), sanitizedDoc);

        answerKeyMap[targetId] = {
          type: q.type,
          correctAnswer: (q.correctAnswer || '').slice(0, 1500),
          explanation: (q.explanation || '').slice(0, 4000),
          points: Math.max(0.25, Number(q.points) || 1),
          orderIndex: idx,
        };
        vaultEntries.push({
          questionId: targetId,
          orderIndex: idx,
          type: q.type,
          correctAnswer: (q.correctAnswer || '').slice(0, 1500),
          explanation: (q.explanation || '').slice(0, 4000),
          points: Math.max(0.25, Number(q.points) || 1),
        });
      });

      batch.set(doc(db, 'exams', editingExam.id, 'answerKeys', 'main'), {
        examId: editingExam.id,
        teacherId: editingExam.teacherId,
        keys: answerKeyMap,
        updatedAt: now,
      });

      await batch.commit();
      const vaultSync = await syncExamVaultToServer(
        editingExam.id,
        {
          durationMinutes: safeDuration,
          allowReview: editAllowReview,
          startAt: editStartAt.trim(),
          endAt: editEndAt.trim(),
          maxAttempts: safeMaxAttempts,
        },
        vaultEntries,
      );

      setEditingExam(null);
      if (!vaultSync.ok && vaultSync.error) {
        setErrorMsg(`Đã cập nhật đề thi nhưng đồng bộ khóa máy chủ gặp lỗi: ${vaultSync.error}`);
      } else {
        setNotice('Đã cập nhật đề thi và đồng bộ lại khóa đáp án.');
      }
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `exams/${editingExam.id}`);
    } finally {
      setSavingEdit(false);
    }
  };

  const handleCloneExam = async (exam: Exam) => {
    setErrorMsg('');
    setNotice('');
    try {
      const sourceQuestions = await loadExamQuestionsWithKeys(exam.id);
      if (sourceQuestions.length === 0) {
        setErrorMsg('Đề thi gốc chưa có câu hỏi để sao chép.');
        return;
      }

      const newExamId = `exam_${Date.now()}`;
      const batch = writeBatch(db);
      const now = serverTimestamp();

      const targetClass = classes.find((c) => c.id === exam.classId) || classes[0];
      if (!targetClass) {
        setErrorMsg('Chưa có lớp học để gắn bản sao đề thi.');
        return;
      }

      const clonePayload: Record<string, unknown> = {
        title: `Bản sao - ${exam.title}`.slice(0, 160),
        description: exam.description || '',
        subject: exam.subject,
        classId: targetClass.id,
        className: targetClass.name,
        teacherId: profile.uid,
        teacherName: profile.displayName,
        durationMinutes: exam.durationMinutes,
        status: 'draft',
        questionCount: sourceQuestions.length,
        totalPoints: exam.totalPoints,
        sourceType: exam.sourceType,
        allowReview: exam.allowReview !== false,
        maxAttempts: exam.maxAttempts || 1,
        createdAt: now,
        updatedAt: now,
      };
      if (exam.startAt) clonePayload.startAt = exam.startAt;
      if (exam.endAt) clonePayload.endAt = exam.endAt;

      batch.set(doc(db, 'exams', newExamId), clonePayload);

      const answerKeyMap: AnswerKeyMapDoc['keys'] = {};
      const vaultEntries: ExamAnswerKeyEntry[] = [];

      sourceQuestions.forEach((q, idx) => {
        const qId = `eq_${idx + 1}_${Date.now()}`;
        const qDoc: Record<string, unknown> = {
          examId: newExamId,
          teacherId: profile.uid,
          orderIndex: idx,
          type: q.type,
          content: q.content,
          options: q.options,
          correctAnswer: '',
          explanation: '',
          points: q.points,
          latexValid: q.latexValid,
        };
        if (q.images && q.images.length > 0) qDoc.images = q.images;
        if (q.sharedPassage) qDoc.sharedPassage = q.sharedPassage;
        if (q.passageId) qDoc.passageId = q.passageId;

        batch.set(doc(db, 'exams', newExamId, 'questions', qId), qDoc);

        answerKeyMap[qId] = {
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
          orderIndex: idx,
        };
        vaultEntries.push({
          questionId: qId,
          orderIndex: idx,
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
        });
      });

      batch.set(doc(db, 'exams', newExamId, 'answerKeys', 'main'), {
        examId: newExamId,
        teacherId: profile.uid,
        keys: answerKeyMap,
        updatedAt: now,
      });

      await batch.commit();
      await syncExamVaultToServer(
        newExamId,
        {
          durationMinutes: exam.durationMinutes,
          allowReview: exam.allowReview !== false,
          startAt: exam.startAt,
          endAt: exam.endAt,
          maxAttempts: exam.maxAttempts || 1,
        },
        vaultEntries,
      );

      setNotice(`Đã nhân bản đề "${exam.title}" thành bản nháp mới.`);
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, 'exams/clone');
    }
  };

  const handleToggleStatus = async (exam: Exam, nextStatus: 'published' | 'closed') => {
    setErrorMsg('');
    setNotice('');
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        status: nextStatus,
        updatedAt: serverTimestamp(),
      });
      if (nextStatus === 'published') {
        const qs = await loadExamQuestionsWithKeys(exam.id);
        const vaultSync = await syncExamVaultToServer(
          exam.id,
          {
            durationMinutes: exam.durationMinutes,
            allowReview: exam.allowReview !== false,
            startAt: exam.startAt,
            endAt: exam.endAt,
            maxAttempts: exam.maxAttempts || 1,
          },
          qs.map((q, idx) => ({
            questionId: q.id,
            orderIndex: idx,
            type: q.type,
            correctAnswer: q.correctAnswer,
            explanation: q.explanation,
            points: q.points,
          })),
        );
        if (!vaultSync.ok && vaultSync.error) {
          setErrorMsg(`Đã mở đề nhưng chưa đồng bộ được khóa đáp án lên máy chủ: ${vaultSync.error}`);
        }
      }
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.UPDATE, `exams/${exam.id}`);
    }
  };

  const handleToggleAllowReview = async (exam: Exam) => {
    const nextAllowReview = exam.allowReview === false;
    try {
      await updateDoc(doc(db, 'exams', exam.id), {
        allowReview: nextAllowReview,
        updatedAt: serverTimestamp(),
      });
      const qs = await loadExamQuestionsWithKeys(exam.id);
      await syncExamVaultToServer(
        exam.id,
        {
          durationMinutes: exam.durationMinutes,
          allowReview: nextAllowReview,
          startAt: exam.startAt,
          endAt: exam.endAt,
          maxAttempts: exam.maxAttempts || 1,
        },
        qs.map((q, idx) => ({
          questionId: q.id,
          orderIndex: idx,
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
        })),
      );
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
    setEditingExam(null);
    setPreviewExam(exam);
    setLoadingPreview(true);
    try {
      const merged = await loadExamQuestionsWithKeys(exam.id);
      setPreviewQuestions(merged);
      // Proactively sync vault on teacher preview so backend always has keys ready
      await syncExamVaultToServer(
        exam.id,
        {
          durationMinutes: exam.durationMinutes,
          allowReview: exam.allowReview !== false,
          startAt: exam.startAt,
          endAt: exam.endAt,
          maxAttempts: exam.maxAttempts || 1,
        },
        merged.map((q, idx) => ({
          questionId: q.id,
          orderIndex: idx,
          type: q.type,
          correctAnswer: q.correctAnswer,
          explanation: q.explanation,
          points: q.points,
        })),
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
              ? 'Tạo, chỉnh sửa, nhân bản đề thi theo lịch trình hoặc nhập nhanh từ tài liệu bằng AI.'
              : 'Tham gia các kỳ thi được mở trong lớp của bạn và xem kết quả khi được phép.'}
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

          <div className="grid grid-cols-1 sm:grid-cols-5 gap-4">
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
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Số lượt làm tối đa
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={maxAttempts}
                onChange={(e) => setMaxAttempts(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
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
                Mở từ lúc (tùy chọn)
              </label>
              <input
                type="datetime-local"
                value={startAt}
                onChange={(e) => setStartAt(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Hạn chót (tùy chọn)
              </label>
              <input
                type="datetime-local"
                value={endAt}
                onChange={(e) => setEndAt(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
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

      {/* Edit Existing Exam Drawer */}
      {isTeacherOrAdmin && editingExam && (
        <form
          onSubmit={handleSaveEdit}
          className="bg-white dark:bg-slate-900 border border-indigo-200 dark:border-indigo-900 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between border-b border-slate-200 dark:border-slate-800 pb-3">
            <h3 className="text-base font-bold text-slate-900 dark:text-white">
              Chỉnh sửa đề thi: {editingExam.title}
            </h3>
            <button
              type="button"
              onClick={() => setEditingExam(null)}
              className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Đóng
            </button>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div className="sm:col-span-2">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Tên kỳ thi
              </label>
              <input
                type="text"
                required
                value={editTitle}
                onChange={(e) => setEditTitle(e.target.value)}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Môn học
              </label>
              <select
                value={editSubject}
                onChange={(e) => setEditSubject(e.target.value)}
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
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Thời gian (phút)
              </label>
              <input
                type="number"
                min={1}
                max={300}
                value={editDuration}
                onChange={(e) => setEditDuration(Number(e.target.value))}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </div>
          </div>

          <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Mở từ lúc
              </label>
              <input
                type="datetime-local"
                value={editStartAt}
                onChange={(e) => setEditStartAt(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Hạn chót
              </label>
              <input
                type="datetime-local"
                value={editEndAt}
                onChange={(e) => setEditEndAt(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Số lượt làm
              </label>
              <input
                type="number"
                min={1}
                max={20}
                value={editMaxAttempts}
                onChange={(e) => setEditMaxAttempts(Number(e.target.value))}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                Ghi chú
              </label>
              <input
                type="text"
                value={editDescription}
                onChange={(e) => setEditDescription(e.target.value)}
                className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
              />
            </div>
          </div>

          <label className="inline-flex items-center gap-2 text-xs text-slate-700 dark:text-slate-300">
            <input
              type="checkbox"
              checked={editAllowReview}
              onChange={(e) => setEditAllowReview(e.target.checked)}
              className="rounded border-slate-300 text-indigo-600"
            />
            <span>Cho phép học sinh xem đáp án &amp; lời giải sau khi nộp bài</span>
          </label>

          {loadingEdit ? (
            <p className="text-xs text-slate-500">Đang tải câu hỏi...</p>
          ) : (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-xs font-semibold text-slate-700 dark:text-slate-300">
                  Danh sách câu hỏi ({editQuestions.length})
                </span>
                <button
                  type="button"
                  onClick={() =>
                    setEditQuestions((prev) => [
                      ...prev,
                      {
                        id: `new_${Date.now()}`,
                        examId: editingExam.id,
                        teacherId: editingExam.teacherId,
                        orderIndex: prev.length,
                        type: 'multiple_choice',
                        content: 'Câu hỏi mới',
                        options: ['A. ', 'B. ', 'C. ', 'D. '],
                        correctAnswer: 'A',
                        explanation: '',
                        points: 1,
                        latexValid: true,
                      },
                    ])
                  }
                  className="text-xs text-indigo-600 hover:underline font-medium"
                >
                  + Thêm câu hỏi
                </button>
              </div>
              <div className="space-y-3 max-h-[420px] overflow-y-auto pr-1">
                {editQuestions.map((q, idx) => (
                  <div
                    key={q.id}
                    className="p-3.5 rounded-lg border border-slate-200 dark:border-slate-800 bg-slate-50 dark:bg-slate-950 space-y-2 text-xs"
                  >
                    <div className="flex items-center justify-between gap-2">
                      <span className="font-semibold text-indigo-600">Câu {idx + 1}</span>
                      <div className="flex items-center gap-2">
                        <select
                          value={q.type}
                          onChange={(e) => {
                            const next = [...editQuestions];
                            next[idx] = { ...q, type: e.target.value as QuestionType };
                            setEditQuestions(next);
                          }}
                          className="px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                        >
                          <option value="multiple_choice">Trắc nghiệm (1 đáp án)</option>
                          <option value="multi_choice">Trắc nghiệm (nhiều đáp án)</option>
                          <option value="true_false">Đúng / Sai</option>
                          <option value="fill_blank">Điền khuyết</option>
                          <option value="essay">Tự luận</option>
                        </select>
                        <input
                          type="number"
                          step="0.25"
                          min={0.25}
                          value={q.points}
                          onChange={(e) => {
                            const next = [...editQuestions];
                            next[idx] = { ...q, points: Number(e.target.value) || 1 };
                            setEditQuestions(next);
                          }}
                          className="w-16 px-2 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                        />
                        {editQuestions.length > 1 && (
                          <button
                            type="button"
                            onClick={() => {
                              if (!q.id.startsWith('new_')) {
                                setDeletedQuestionIds((d) => [...d, q.id]);
                              }
                              setEditQuestions((prev) => prev.filter((_, i) => i !== idx));
                            }}
                            className="text-red-600 hover:underline"
                          >
                            Xóa
                          </button>
                        )}
                      </div>
                    </div>
                    <textarea
                      rows={2}
                      value={q.content}
                      onChange={(e) => {
                        const next = [...editQuestions];
                        next[idx] = { ...q, content: e.target.value };
                        setEditQuestions(next);
                      }}
                      className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                    />
                    {(q.type === 'multiple_choice' ||
                      q.type === 'multi_choice' ||
                      q.type === 'true_false') && (
                      <textarea
                        rows={2}
                        value={q.options.join('\n')}
                        onChange={(e) => {
                          const next = [...editQuestions];
                          next[idx] = { ...q, options: e.target.value.split('\n') };
                          setEditQuestions(next);
                        }}
                        className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                      />
                    )}
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                      <input
                        type="text"
                        value={q.correctAnswer}
                        onChange={(e) => {
                          const next = [...editQuestions];
                          next[idx] = { ...q, correctAnswer: e.target.value };
                          setEditQuestions(next);
                        }}
                        placeholder="Đáp án đúng"
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                      <input
                        type="text"
                        value={q.explanation}
                        onChange={(e) => {
                          const next = [...editQuestions];
                          next[idx] = { ...q, explanation: e.target.value };
                          setEditQuestions(next);
                        }}
                        placeholder="Lời giải chi tiết"
                        className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                      />
                    </div>
                  </div>
                ))}
              </div>
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setEditingExam(null)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={savingEdit || editQuestions.length === 0}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50"
            >
              {savingEdit ? 'Đang lưu...' : 'Lưu thay đổi'}
            </button>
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
            const examSubCount = submissions.filter(
              (s) => s.examId === exam.id && (s.status === 'submitted' || s.status === 'graded'),
            ).length;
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
                    {isTeacherOrAdmin && (
                      <>
                        <span aria-hidden="true">·</span>
                        <span>{examSubCount} bài nộp</span>
                      </>
                    )}
                  </div>
                  {(exam.startAt || exam.endAt) && (
                    <p className="text-[11px] text-slate-500 dark:text-slate-400">
                      Lịch: {exam.startAt ? `Từ ${new Date(exam.startAt).toLocaleString('vi-VN')}` : 'Mở ngay'}
                      {exam.endAt ? ` → Hạn ${new Date(exam.endAt).toLocaleString('vi-VN')}` : ''}
                    </p>
                  )}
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
                        <button
                          type="button"
                          onClick={() => handleOpenEdit(exam)}
                          className="inline-flex items-center gap-1 text-slate-700 dark:text-slate-200 hover:underline font-medium"
                        >
                          <Edit3 className="w-3.5 h-3.5" />
                          <span>Sửa</span>
                        </button>
                        <button
                          type="button"
                          onClick={() => handleCloneExam(exam)}
                          className="inline-flex items-center gap-1 text-slate-600 dark:text-slate-300 hover:underline font-medium"
                        >
                          <Copy className="w-3.5 h-3.5" />
                          <span>Nhân bản</span>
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
                  {q.sharedPassage && (
                    <div className="p-2.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                      <MathText text={q.sharedPassage} />
                    </div>
                  )}
                  <div className="text-sm text-slate-900 dark:text-white">
                    <MathText text={q.content} images={q.images} />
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
                      Đáp án: <strong>{q.correctAnswer}</strong>
                    </p>
                  )}
                  {q.explanation && (
                    <div className="text-xs text-slate-600 dark:text-slate-300">
                      <span className="font-semibold">Lời giải: </span>
                      <MathText text={q.explanation} />
                    </div>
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
