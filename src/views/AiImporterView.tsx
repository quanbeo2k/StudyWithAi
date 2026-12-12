import React, { useMemo, useRef, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  Image as ImageIcon,
  Plus,
  Sparkles,
  Trash2,
  Upload,
  Wand2,
  XCircle,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import { apiUrl, parseJsonResponse } from '../utils/api';
import { evaluateImportedQuestions } from '../utils/examImport';
import { normalizeChoiceLetters } from '../utils/latex';
import type {
  AppSection,
  Classroom,
  ExamAnswerKeyEntry,
  ImportAnalysisResult,
  ImportedQuestionDraft,
  ImportQualityStatus,
  QuestionType,
  UserProfile,
} from '../types/study';
import { QUESTION_TYPE_LABELS, SUBJECT_OPTIONS } from '../types/study';

interface AiImporterViewProps {
  profile: UserProfile;
  classes: Classroom[];
  onPublished: () => Promise<void>;
  onNavigate: (section: AppSection) => void;
}

type FilterTab = 'all' | ImportQualityStatus;

const SAMPLE_VIETNAMESE_EXAM = `ĐỀ KIỂM TRA GIỮA HỌC KỲ I - MÔN TOÁN 12
Thời gian: 45 phút

Câu 1: Cho hàm số y = (2x + 1)/(x - 1). Tiệm cận ngang của đồ thị hàm số là đường thẳng nào sau đây?
A. y = 2
B. x = 1
C. y = -1
D. x = 2
Đáp án: A

Câu 2 (Nhiều đáp án): Chọn tất cả các khẳng định đúng về hàm số $f(x) = x^2 - 4$:
A. Đồ thị có trục đối xứng là đường thẳng $x = 0$.
B. Hàm số có giá trị nhỏ nhất bằng $-4$.
C. Phương trình $f(x) = 0$ vô nghiệm.
D. $f(2) = 0$.
Đáp án: A, B, D

Câu 3: Xác định tính đúng sai của các mệnh đề sau về hàm số $f(x) = x^3 - 3x + 2$:
a) Đạo hàm của hàm số là $f'(x) = 3x^2 - 3$.
b) Hàm số đồng biến trên khoảng $(-1; 1)$.
c) Điểm cực đại của đồ thị hàm số là $(-1; 4)$.
d) Giá trị nhỏ nhất trên $[0; 2]$ bằng 0.
Đáp án: Đ,S,Đ,Đ

Câu 4: Bảng biến thiên dưới đây mô tả tốc độ tăng trưởng vi khuẩn:
| Thời gian t (giờ) | 0 | 2 | 4 |
| Số lượng N(t) | 100 | 400 | 1600 |
Tìm giá trị tích phân $\\int_0^1 (3x^2 + 2x) \\, dx$.
Đáp án điền khuyết: 2

Câu 5 (Tự luận): Giải phương trình $\\sqrt{x^2 - 4x + 4} = 3$ và nêu điều kiện xác định.`;

export function AiImporterView({
  profile,
  classes,
  onPublished,
  onNavigate,
}: AiImporterViewProps) {
  const fileInputRef = useRef<HTMLInputElement>(null);

  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [previewObjectUrl, setPreviewObjectUrl] = useState<string | null>(null);
  const [rawPasteText, setRawPasteText] = useState('');
  const [analyzing, setAnalyzing] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [notice, setNotice] = useState('');

  const [analysis, setAnalysis] = useState<ImportAnalysisResult | null>(null);
  const [draftId, setDraftId] = useState<string | null>(null);
  const [examTitle, setExamTitle] = useState('');
  const [examSubject, setExamSubject] = useState(SUBJECT_OPTIONS[0]);
  const [targetClassId, setTargetClassId] = useState(classes[0]?.id || '');
  const [durationMinutes, setDurationMinutes] = useState(45);
  const [maxAttempts, setMaxAttempts] = useState(1);
  const [startAt, setStartAt] = useState('');
  const [endAt, setEndAt] = useState('');
  const [saveToBank, setSaveToBank] = useState(true);
  const [allowReview, setAllowReview] = useState(true);
  const [confirmAckWarnings, setConfirmAckWarnings] = useState(false);

  const [statusFilter, setStatusFilter] = useState<FilterTab>('all');
  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [publishing, setPublishing] = useState(false);

  const recomputedStats = useMemo(() => {
    if (!analysis) {
      return {
        warningCount: 0,
        errorCount: 0,
        needsReviewCount: 0,
        normalizedCount: 0,
        canPublish: false,
      };
    }
    let wCount = 0;
    let eCount = 0;
    let rCount = 0;
    let nCount = 0;
    for (const q of analysis.questions) {
      const status: ImportQualityStatus =
        q.qualityStatus || (!q.latexValid ? 'error' : q.warnings.length > 0 ? 'needs_review' : 'normalized');
      if (status === 'error') eCount++;
      else if (status === 'needs_review') rCount++;
      else nCount++;
      wCount += q.warnings.length;
    }
    return {
      warningCount: wCount,
      errorCount: eCount,
      needsReviewCount: rCount,
      normalizedCount: nCount,
      canPublish: analysis.questions.length > 0 && eCount === 0,
    };
  }, [analysis]);

  const handleFilePick = (file: File | null) => {
    if (previewObjectUrl) {
      URL.revokeObjectURL(previewObjectUrl);
      setPreviewObjectUrl(null);
    }
    setSelectedFile(file);
    setErrorMsg('');
    if (file && (file.type.startsWith('image/') || file.type === 'application/pdf')) {
      setPreviewObjectUrl(URL.createObjectURL(file));
    }
  };

  const runAiAnalysis = async () => {
    if (!selectedFile && !rawPasteText.trim()) {
      setErrorMsg('Vui lòng chọn tệp DOCX, DOC, PDF, TXT, Ảnh hoặc dán nội dung đề thi.');
      return;
    }

    if (selectedFile && selectedFile.size > 15 * 1024 * 1024) {
      setErrorMsg('Tệp tải lên vượt quá giới hạn tối đa 15 MB.');
      return;
    }

    setAnalyzing(true);
    setErrorMsg('');
    setNotice('');
    setConfirmAckWarnings(false);
    setEditingIndex(null);
    setStatusFilter('all');

    try {
      const token = await auth.currentUser?.getIdToken();
      if (!token) {
        setErrorMsg('Phiên đăng nhập chưa sẵn sàng. Vui lòng thử lại.');
        setAnalyzing(false);
        return;
      }

      let response: Response;
      if (selectedFile) {
        const formData = new FormData();
        formData.append('file', selectedFile);
        response = await fetch(apiUrl('/api/ai/import-exam'), {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
      } else {
        response = await fetch(apiUrl('/api/ai/import-exam'), {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${token}`,
          },
          body: JSON.stringify({
            rawText: rawPasteText,
            fileName: 'de-thi-dan-truc-tiep.txt',
          }),
        });
      }

      const data = await parseJsonResponse<ImportAnalysisResult>(
        response,
        'Không thể phân tích tài liệu.',
      );

      setAnalysis(data);
      setExamTitle(data.detectedTitle || 'Đề thi nhập từ AI');
      setExamSubject(
        SUBJECT_OPTIONS.includes(data.detectedSubject) ? data.detectedSubject : SUBJECT_OPTIONS[0],
      );
      if (!targetClassId && classes[0]?.id) {
        setTargetClassId(classes[0].id);
      }

      const newDraftId = `draft_${Date.now()}`;
      try {
        const batch = writeBatch(db);
        const now = serverTimestamp();
        batch.set(doc(db, 'importDrafts', newDraftId), {
          teacherId: profile.uid,
          fileName: data.fileName.slice(0, 200),
          fileType: data.fileType,
          originalText: (data.originalText || '').slice(0, 120000),
          detectedTitle: (data.detectedTitle || 'Đề thi AI').slice(0, 200),
          detectedSubject: (data.detectedSubject || 'Tổng hợp').slice(0, 100),
          warningCount: data.warningCount || 0,
          errorCount: data.errorCount || 0,
          status: 'pending_review',
          createdAt: now,
          updatedAt: now,
        });

        data.questions.slice(0, 100).forEach((q, idx) => {
          batch.set(doc(db, 'importDrafts', newDraftId, 'items', `item_${idx + 1}`), {
            draftId: newDraftId,
            teacherId: profile.uid,
            orderIndex: idx,
            type: q.type,
            rawText: (q.rawText || '').slice(0, 8000),
            content: (q.content || `Câu ${idx + 1}`).slice(0, 8000),
            options: q.options.slice(0, 8),
            correctAnswer: (q.correctAnswer || '').slice(0, 1500),
            explanation: (q.explanation || '').slice(0, 4000),
            points: Number(q.points) || 1,
            warnings: q.warnings.slice(0, 20),
            latexValid: q.latexValid,
            images: (q.images || []).slice(0, 6),
            sharedPassage: (q.sharedPassage || '').slice(0, 8000),
            passageId: (q.passageId || '').slice(0, 64),
            confidence: typeof q.confidence === 'number' ? q.confidence : 0.9,
            needsReview: Boolean(q.needsReview),
            reviewReason: q.reviewReason || null,
            qualityStatus: q.qualityStatus || 'normalized',
          });
        });

        await batch.commit();
        setDraftId(newDraftId);
      } catch (fsErr) {
        handleFirestoreError(fsErr, OperationType.CREATE, `importDrafts/${newDraftId}`);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi phân tích tài liệu.');
    } finally {
      setAnalyzing(false);
    }
  };

  const reevaluateAllQuestions = (nextList: ImportedQuestionDraft[]) => {
    if (!analysis) return;
    const allowedSet = analysis.extractedImages
      ? new Set(analysis.extractedImages)
      : undefined;
    const evaluated = evaluateImportedQuestions(nextList, allowedSet);
    setAnalysis({
      ...analysis,
      questions: evaluated.questions,
      warningCount: evaluated.warningCount,
      errorCount: evaluated.errorCount,
      needsReviewCount: evaluated.needsReviewCount,
    });
  };

  const updateQuestionDraft = (idx: number, patch: Partial<ImportedQuestionDraft>) => {
    if (!analysis) return;
    const nextQuestions = [...analysis.questions];
    nextQuestions[idx] = {
      ...nextQuestions[idx],
      ...patch,
      needsReview: patch.correctAnswer !== undefined ? false : nextQuestions[idx].needsReview,
      reviewReason: patch.correctAnswer !== undefined && patch.correctAnswer.trim() ? null : nextQuestions[idx].reviewReason,
    };
    reevaluateAllQuestions(nextQuestions);
  };

  const handleAddQuestion = () => {
    if (!analysis) return;
    const nextIdx = analysis.questions.length;
    const newItem: ImportedQuestionDraft = {
      id: `imp_manual_${Date.now()}`,
      orderIndex: nextIdx + 1,
      type: 'multiple_choice',
      rawText: '',
      content: 'Nội dung câu hỏi mới',
      options: ['A. Phương án A', 'B. Phương án B', 'C. Phương án C', 'D. Phương án D'],
      correctAnswer: 'A',
      explanation: '',
      points: 1,
      warnings: [],
      latexValid: true,
      images: [],
      sharedPassage: '',
      passageId: '',
      confidence: 1,
      needsReview: false,
      reviewReason: null,
      qualityStatus: 'normalized',
    };
    reevaluateAllQuestions([...analysis.questions, newItem]);
    setEditingIndex(nextIdx);
    setStatusFilter('all');
  };

  const handleDeleteQuestion = (idx: number) => {
    if (!analysis) return;
    const next = analysis.questions
      .filter((_, qIdx) => qIdx !== idx)
      .map((q, newIdx) => ({ ...q, orderIndex: newIdx + 1 }));
    setEditingIndex(null);
    reevaluateAllQuestions(next);
  };

  const handleAutoNormalizeAll = () => {
    if (!analysis) return;
    reevaluateAllQuestions(analysis.questions);
    setNotice('Đã chạy chuẩn hóa và kiểm tra lại toàn bộ chất lượng & cú pháp KaTeX.');
  };

  const handleConfirmPublish = async (publishStatus: 'published' | 'draft') => {
    if (!analysis || analysis.questions.length === 0) return;
    const chosenClass = classes.find((c) => c.id === (targetClassId || classes[0]?.id));
    if (!chosenClass) {
      setErrorMsg('Vui lòng tạo ít nhất 1 lớp học trước khi xuất bản đề thi.');
      return;
    }
    if (recomputedStats.errorCount > 0) {
      setErrorMsg(
        `Còn ${recomputedStats.errorCount} câu hỏi bị lỗi dữ liệu hoặc lỗi KaTeX. Vui lòng sửa toàn bộ câu lỗi trước khi lưu hoặc xuất bản.`,
      );
      return;
    }
    if (
      (recomputedStats.warningCount > 0 || recomputedStats.needsReviewCount > 0) &&
      !confirmAckWarnings &&
      publishStatus === 'published'
    ) {
      setErrorMsg('Vui lòng đánh dấu xác nhận đã rà soát các câu "Cần kiểm tra" trước khi xuất bản.');
      return;
    }

    setPublishing(true);
    setErrorMsg('');

    const examId = `exam_${Date.now()}`;
    const totalPoints =
      Math.round(analysis.questions.reduce((acc, q) => acc + (Number(q.points) || 1), 0) * 100) /
      100;

    try {
      const batch = writeBatch(db);
      const now = serverTimestamp();

      const examDocPayload: Record<string, unknown> = {
        title: examTitle.trim().slice(0, 160) || 'Đề thi AI',
        description: `Nhập từ ${analysis.fileName}`,
        subject: examSubject,
        classId: chosenClass.id,
        className: chosenClass.name,
        teacherId: profile.uid,
        teacherName: profile.displayName,
        durationMinutes: Math.max(1, Math.min(300, Number(durationMinutes) || 45)),
        status: publishStatus,
        questionCount: analysis.questions.length,
        totalPoints,
        sourceType: 'ai_import',
        allowReview,
        maxAttempts: Math.max(1, Math.min(20, Number(maxAttempts) || 1)),
        createdAt: now,
        updatedAt: now,
      };
      if (startAt.trim()) examDocPayload.startAt = startAt.trim();
      if (endAt.trim()) examDocPayload.endAt = endAt.trim();

      batch.set(doc(db, 'exams', examId), examDocPayload);

      const answerKeyMap: Record<string, { type: QuestionType; correctAnswer: string; explanation: string; points: number; orderIndex: number }> = {};
      const vaultEntries: ExamAnswerKeyEntry[] = [];

      analysis.questions.forEach((q, idx) => {
        const eqId = `eq_${idx + 1}_${Date.now()}`;
        // Store sanitized question in student-readable /exams/{examId}/questions (no correctAnswer/explanation!)
        const questionDoc: Record<string, unknown> = {
          examId,
          teacherId: profile.uid,
          orderIndex: idx,
          type: q.type,
          content: q.content.slice(0, 8000),
          options: q.options.slice(0, 8),
          correctAnswer: '',
          explanation: '',
          points: Number(q.points) || 1,
          latexValid: q.latexValid,
        };
        if (q.images && q.images.length > 0) questionDoc.images = q.images.slice(0, 6);
        if (q.sharedPassage) questionDoc.sharedPassage = q.sharedPassage.slice(0, 8000);
        if (q.passageId) questionDoc.passageId = q.passageId.slice(0, 64);

        batch.set(doc(db, 'exams', examId, 'questions', eqId), questionDoc);

        answerKeyMap[eqId] = {
          type: q.type,
          correctAnswer: q.correctAnswer.slice(0, 1500),
          explanation: q.explanation.slice(0, 4000),
          points: Number(q.points) || 1,
          orderIndex: idx,
        };
        vaultEntries.push({
          questionId: eqId,
          orderIndex: idx,
          type: q.type,
          correctAnswer: q.correctAnswer.slice(0, 1500),
          explanation: q.explanation.slice(0, 4000),
          points: Number(q.points) || 1,
        });

        if (saveToBank) {
          const bankQId = `qb_${Date.now()}_${idx + 1}`;
          const bankDoc: Record<string, unknown> = {
            teacherId: profile.uid,
            subject: examSubject,
            topic: examTitle.trim().slice(0, 120) || 'Nhập từ AI',
            difficulty: 'thong_hieu',
            type: q.type,
            content: q.content.slice(0, 8000),
            options: q.options.slice(0, 8),
            correctAnswer: q.correctAnswer.slice(0, 1500),
            explanation: q.explanation.slice(0, 4000),
            points: Number(q.points) || 1,
            latexValid: q.latexValid,
            createdAt: now,
            updatedAt: now,
          };
          if (q.images && q.images.length > 0) bankDoc.images = q.images.slice(0, 6);
          if (q.sharedPassage) bankDoc.sharedPassage = q.sharedPassage.slice(0, 8000);
          if (q.passageId) bankDoc.passageId = q.passageId.slice(0, 64);
          batch.set(doc(db, 'questions', bankQId), bankDoc);
        }
      });

      // Teacher/Admin-only Firestore answer key vault document
      batch.set(doc(db, 'exams', examId, 'answerKeys', 'main'), {
        examId,
        teacherId: profile.uid,
        keys: answerKeyMap,
        updatedAt: now,
      });

      if (draftId) {
        batch.update(doc(db, 'importDrafts', draftId), {
          status: 'confirmed',
          warningCount: recomputedStats.warningCount,
          errorCount: recomputedStats.errorCount,
          updatedAt: now,
        });
      }

      await batch.commit();

      // Sync authoritative answer keys & exam schedule to Express backend vault
      let vaultWarning = '';
      try {
        const token = await auth.currentUser?.getIdToken();
        if (!token) {
          vaultWarning = 'Thiếu phiên đăng nhập để đồng bộ khóa đáp án lên máy chủ.';
        } else {
          const vaultRes = await fetch(apiUrl(`/api/exams/${examId}/vault`), {
            method: 'POST',
            headers: {
              'Content-Type': 'application/json',
              Authorization: `Bearer ${token}`,
            },
            body: JSON.stringify({
              durationMinutes: Math.max(1, Math.min(300, Number(durationMinutes) || 45)),
              allowReview,
              startAt: startAt.trim(),
              endAt: endAt.trim(),
              maxAttempts: Math.max(1, Math.min(20, Number(maxAttempts) || 1)),
              answerKeys: vaultEntries,
            }),
          });
          if (!vaultRes.ok) {
            const payload = (await vaultRes.json().catch(() => ({}))) as { error?: string };
            vaultWarning =
              payload.error ||
              `Đồng bộ khóa đáp án lên máy chủ trả về lỗi (HTTP ${vaultRes.status}).`;
          }
        }
      } catch (vaultErr) {
        console.warn('Could not sync exam vault to backend:', vaultErr);
        vaultWarning = 'Không kết nối được máy chủ cục bộ để đồng bộ khóa đáp án.';
      }

      if (vaultWarning) {
        setErrorMsg(
          `Đề thi đã lưu trên Firestore nhưng đồng bộ khóa đáp án lên máy chủ gặp sự cố: ${vaultWarning}. Vui lòng mở lại hoặc bấm Xem trước đề trong mục Kỳ thi để đồng bộ lại.`,
        );
      }
      setNotice(
        publishStatus === 'published'
          ? `Đã xác nhận và xuất bản đề thi "${examTitle}" cho lớp ${chosenClass.name}.`
          : `Đã lưu nháp đề thi "${examTitle}".`,
      );
      setAnalysis(null);
      setSelectedFile(null);
      setRawPasteText('');
      await onPublished();
    } catch (error) {
      handleFirestoreError(error, OperationType.CREATE, `exams/${examId}`);
    } finally {
      setPublishing(false);
    }
  };

  const visibleEntries = useMemo(() => {
    if (!analysis) return [];
    return analysis.questions
      .map((q, idx) => ({ q, idx }))
      .filter(({ q }) => {
        if (statusFilter === 'all') return true;
        const status: ImportQualityStatus =
          q.qualityStatus || (!q.latexValid ? 'error' : q.warnings.length > 0 ? 'needs_review' : 'normalized');
        return status === statusFilter;
      });
  }, [analysis, statusFilter]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Nhập đề thi thông minh bằng AI
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Hỗ trợ DOCX (giữ bảng &amp; hình ảnh nhúng), DOC, PDF/PDF scan, TXT và Ảnh. AI tách câu hỏi, đoạn đọc chung, công thức KaTeX và không tự đoán đáp án thiếu.
          </p>
        </div>
        {analysis && (
          <button
            type="button"
            onClick={() => {
              setAnalysis(null);
              setNotice('');
              setErrorMsg('');
            }}
            className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium whitespace-nowrap"
          >
            Tải tài liệu khác
          </button>
        )}
      </div>

      {errorMsg && (
        <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
          {errorMsg}
        </div>
      )}

      {notice && (
        <div className="p-4 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 flex flex-wrap items-center justify-between gap-3">
          <span className="text-sm text-emerald-700 dark:text-emerald-300">{notice}</span>
          <button
            type="button"
            onClick={() => onNavigate('exams')}
            className="px-3.5 py-1.5 rounded-lg bg-emerald-600 text-white text-xs font-medium hover:bg-emerald-700"
          >
            Xem trong Kỳ thi
          </button>
        </div>
      )}

      {/* Upload & Input Stage */}
      {!analysis && (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              Tải lên tệp đề thi
            </h3>

            <input
              ref={fileInputRef}
              type="file"
              accept=".docx,.doc,.pdf,.txt,.png,.jpg,.jpeg,.webp"
              className="hidden"
              onChange={(e) => handleFilePick(e.target.files?.[0] || null)}
            />

            <button
              type="button"
              onClick={() => fileInputRef.current?.click()}
              className="w-full border-2 border-dashed border-slate-300 dark:border-slate-700 rounded-xl p-8 text-center space-y-2 hover:border-indigo-500 transition-colors"
            >
              <Upload className="w-8 h-8 text-indigo-600 dark:text-indigo-400 mx-auto" />
              <p className="text-sm font-medium text-slate-900 dark:text-white">
                {selectedFile ? selectedFile.name : 'Chọn tệp DOCX, DOC, PDF, TXT hoặc Ảnh đề thi'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Dung lượng tối đa 15 MB · Tự trích xuất ảnh trong DOCX, bảng biểu và công thức toán học
              </p>
            </button>

            {selectedFile && (
              <div className="flex items-center justify-between text-xs text-slate-600 dark:text-slate-300 bg-slate-50 dark:bg-slate-950 p-3 rounded-lg">
                <span className="truncate">
                  {selectedFile.name} ({Math.round(selectedFile.size / 1024)} KB)
                </span>
                <button
                  type="button"
                  onClick={() => handleFilePick(null)}
                  className="text-red-600 hover:underline shrink-0 ml-2"
                >
                  Gỡ tệp
                </button>
              </div>
            )}

            <button
              type="button"
              disabled={analyzing || (!selectedFile && !rawPasteText.trim())}
              onClick={runAiAnalysis}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              <span>{analyzing ? 'AI đang trích xuất & kiểm định đề...' : 'Phân tích đề thi bằng AI'}</span>
            </button>
          </div>

          <div className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <div className="flex items-center justify-between">
              <h3 className="text-base font-semibold text-slate-900 dark:text-white">
                Hoặc dán văn bản đề thi
              </h3>
              <button
                type="button"
                onClick={() => {
                  handleFilePick(null);
                  setRawPasteText(SAMPLE_VIETNAMESE_EXAM);
                }}
                className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline"
              >
                Nạp đề mẫu Toán 12
              </button>
            </div>

            <textarea
              rows={9}
              value={rawPasteText}
              onChange={(e) => {
                if (selectedFile) handleFilePick(null);
                setRawPasteText(e.target.value);
              }}
              placeholder="Dán nội dung đề thi có chứa câu hỏi, bảng số liệu, đáp án ở cuối đề và công thức..."
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
            />
          </div>
        </div>
      )}

      {/* 3-Panel Preview & Verification Workbench */}
      {analysis && (
        <div className="space-y-6">
          {/* Manual Confirmation Config Header */}
          <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
            <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 dark:border-slate-800 pb-3">
              <div className="space-y-0.5">
                <h3 className="text-base font-bold text-slate-900 dark:text-white">
                  Kiểm duyệt &amp; Chỉnh sửa trước khi xuất bản
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Nguồn: {analysis.fileName} · {analysis.questions.length} câu ·{' '}
                  <span className="text-emerald-600 font-semibold">{recomputedStats.normalizedCount} đạt chuẩn</span> ·{' '}
                  <span className="text-amber-600 font-semibold">{recomputedStats.needsReviewCount} cần kiểm tra</span> ·{' '}
                  <span className={recomputedStats.errorCount > 0 ? 'text-red-600 font-semibold' : 'text-slate-500'}>
                    {recomputedStats.errorCount} lỗi dữ liệu
                  </span>
                </p>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  onClick={handleAddQuestion}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-indigo-200 dark:border-indigo-800 bg-indigo-50/70 dark:bg-indigo-950/40 text-indigo-700 dark:text-indigo-300 text-xs font-medium hover:bg-indigo-100 dark:hover:bg-indigo-950"
                >
                  <Plus className="w-3.5 h-3.5" />
                  <span>Thêm câu hỏi</span>
                </button>
                <button
                  type="button"
                  onClick={handleAutoNormalizeAll}
                  className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
                >
                  <Wand2 className="w-3.5 h-3.5" />
                  <span>Kiểm tra lại toàn bộ</span>
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-6 gap-4">
              <div className="sm:col-span-2">
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Tên kỳ thi
                </label>
                <input
                  type="text"
                  value={examTitle}
                  onChange={(e) => setExamTitle(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Lớp áp dụng
                </label>
                <select
                  value={targetClassId || classes[0]?.id || ''}
                  onChange={(e) => setTargetClassId(e.target.value)}
                  className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  {classes.length === 0 ? (
                    <option value="">Chưa có lớp học</option>
                  ) : (
                    classes.map((c) => (
                      <option key={c.id} value={c.id}>
                        {c.name}
                        {profile.role === 'admin' ? ` — GV: ${c.teacherName}` : ''}
                      </option>
                    ))
                  )}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Môn học
                </label>
                <select
                  value={examSubject}
                  onChange={(e) => setExamSubject(e.target.value)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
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
                  value={durationMinutes}
                  onChange={(e) => setDurationMinutes(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Số lần làm tối đa
                </label>
                <input
                  type="number"
                  min={1}
                  max={20}
                  value={maxAttempts}
                  onChange={(e) => setMaxAttempts(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Thời gian mở đề (tùy chọn)
                </label>
                <input
                  type="datetime-local"
                  value={startAt}
                  onChange={(e) => setStartAt(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                  Thời gian đóng đề (tùy chọn)
                </label>
                <input
                  type="datetime-local"
                  value={endAt}
                  onChange={(e) => setEndAt(e.target.value)}
                  className="w-full px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
                />
              </div>
            </div>
          </div>

          {/* 3-Column Comparison Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Panel 1: Original Content + Extracted Images */}
            <div className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <FileText className="w-4 h-4 text-slate-500" />
                <span>Nội dung gốc &amp; Hình ảnh</span>
              </div>

              {previewObjectUrl && selectedFile?.type.startsWith('image/') && (
                <div className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800">
                  <img
                    src={previewObjectUrl}
                    alt="Ảnh đề thi gốc"
                    referrerPolicy="no-referrer"
                    className="w-full max-h-72 object-contain bg-slate-50 dark:bg-slate-950"
                  />
                </div>
              )}

              {previewObjectUrl && selectedFile?.type === 'application/pdf' && (
                <div className="rounded-lg overflow-hidden border border-slate-200 dark:border-slate-800">
                  <iframe
                    src={previewObjectUrl}
                    title="Tài liệu PDF gốc"
                    className="w-full h-72 bg-slate-50"
                  />
                </div>
              )}

              {analysis.extractedImages && analysis.extractedImages.length > 0 && (
                <div className="space-y-2 p-3 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800">
                  <p className="text-[11px] font-semibold text-slate-600 dark:text-slate-300 flex items-center gap-1.5">
                    <ImageIcon className="w-3.5 h-3.5 text-indigo-500" />
                    <span>Ảnh trích xuất từ tài liệu ({analysis.extractedImages.length})</span>
                  </p>
                  <div className="grid grid-cols-2 gap-2">
                    {analysis.extractedImages.map((imgUrl, iIdx) => (
                      <div key={imgUrl} className="space-y-1">
                        <img
                          src={imgUrl}
                          alt={`Ảnh trích xuất ${iIdx + 1}`}
                          className="w-full h-24 object-contain rounded border border-slate-200 dark:border-slate-800 bg-white"
                        />
                        <p className="text-[10px] font-mono text-slate-500 truncate">{imgUrl}</p>
                      </div>
                    ))}
                  </div>
                </div>
              )}

              <pre className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap font-mono bg-slate-50 dark:bg-slate-950 p-3.5 rounded-lg max-h-[560px] overflow-y-auto leading-relaxed">
                {analysis.originalText || 'Không có văn bản trích xuất.'}
              </pre>
            </div>

            {/* Panel 2: Normalized KaTeX Preview + Filters + Full Inline CRUD */}
            <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  Câu hỏi đã trích xuất ({visibleEntries.length}/{analysis.questions.length})
                </span>
                <div className="flex flex-wrap gap-1">
                  {(
                    [
                      { id: 'all', label: `Tất cả (${analysis.questions.length})` },
                      { id: 'normalized', label: `Đạt (${recomputedStats.normalizedCount})` },
                      { id: 'needs_review', label: `Kiểm tra (${recomputedStats.needsReviewCount})` },
                      { id: 'error', label: `Lỗi (${recomputedStats.errorCount})` },
                    ] as Array<{ id: FilterTab; label: string }>
                  ).map((tab) => (
                    <button
                      key={tab.id}
                      type="button"
                      onClick={() => setStatusFilter(tab.id)}
                      className={`px-2 py-1 rounded text-[11px] font-medium ${
                        statusFilter === tab.id
                          ? 'bg-indigo-600 text-white'
                          : 'bg-slate-100 dark:bg-slate-800 text-slate-600 dark:text-slate-300 hover:bg-slate-200 dark:hover:bg-slate-700'
                      }`}
                    >
                      {tab.label}
                    </button>
                  ))}
                </div>
              </div>

              <div className="space-y-4 max-h-[680px] overflow-y-auto pr-1">
                {visibleEntries.length === 0 ? (
                  <p className="text-xs text-slate-500 text-center py-8">
                    Không có câu hỏi nào trong bộ lọc này.
                  </p>
                ) : (
                  visibleEntries.map(({ q, idx }) => {
                    const isEditing = editingIndex === idx;
                    const qStatus: ImportQualityStatus = q.qualityStatus || 'normalized';
                    const badgeClass =
                      qStatus === 'error'
                        ? 'border-red-300 dark:border-red-900 bg-red-50/30 dark:bg-red-950/20'
                        : qStatus === 'needs_review'
                          ? 'border-amber-300 dark:border-amber-900 bg-amber-50/30 dark:bg-amber-950/15'
                          : 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/60';

                    const selectedLetters = normalizeChoiceLetters(q.correctAnswer || '');

                    return (
                      <div key={q.id} id={`import-q-${idx}`} className={`p-4 rounded-xl border space-y-2.5 ${badgeClass}`}>
                        <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                              Câu {idx + 1} · {QUESTION_TYPE_LABELS[q.type]} · {q.points}đ
                            </span>
                            <span
                              className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                                qStatus === 'error'
                                  ? 'bg-red-100 text-red-700 dark:bg-red-950 dark:text-red-300'
                                  : qStatus === 'needs_review'
                                    ? 'bg-amber-100 text-amber-800 dark:bg-amber-950 dark:text-amber-300'
                                    : 'bg-emerald-100 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300'
                              }`}
                            >
                              {qStatus === 'error'
                                ? 'Lỗi dữ liệu'
                                : qStatus === 'needs_review'
                                  ? 'Cần kiểm tra'
                                  : 'Đã chuẩn hóa'}
                            </span>
                            {typeof q.confidence === 'number' && (
                              <span className="text-[10px] font-mono text-slate-500">
                                Tin cậy {Math.round(q.confidence * 100)}%
                              </span>
                            )}
                          </div>

                          <div className="flex items-center gap-2.5">
                            <button
                              type="button"
                              onClick={() => setEditingIndex(isEditing ? null : idx)}
                              className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                            >
                              {isEditing ? 'Xong' : 'Chỉnh sửa'}
                            </button>
                            <button
                              type="button"
                              onClick={() => handleDeleteQuestion(idx)}
                              className="text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-0.5"
                              title="Xóa câu hỏi này"
                            >
                              <Trash2 className="w-3.5 h-3.5" />
                            </button>
                          </div>
                        </div>

                        {isEditing ? (
                          <div className="space-y-2.5 text-xs">
                            <div className="grid grid-cols-2 gap-2">
                              <select
                                value={q.type}
                                onChange={(e) =>
                                  updateQuestionDraft(idx, { type: e.target.value as QuestionType })
                                }
                                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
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
                                max={100}
                                value={q.points}
                                onChange={(e) =>
                                  updateQuestionDraft(idx, { points: Number(e.target.value) || 1 })
                                }
                                className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] text-slate-500">
                                Đoạn văn / Ngữ cảnh dùng chung (nếu có)
                              </label>
                              <textarea
                                rows={2}
                                value={q.sharedPassage || ''}
                                onChange={(e) =>
                                  updateQuestionDraft(idx, { sharedPassage: e.target.value })
                                }
                                placeholder="Để trống nếu câu hỏi độc lập..."
                                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                              />
                            </div>

                            <div className="space-y-1">
                              <label className="text-[11px] text-slate-500">Nội dung câu hỏi (KaTeX)</label>
                              <textarea
                                rows={3}
                                value={q.content}
                                onChange={(e) => updateQuestionDraft(idx, { content: e.target.value })}
                                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                              />
                            </div>

                            {(q.type === 'multiple_choice' ||
                              q.type === 'multi_choice' ||
                              q.type === 'true_false') && (
                              <div className="space-y-1.5">
                                <div className="flex items-center justify-between">
                                  <label className="text-[11px] text-slate-500">Các phương án</label>
                                  {q.options.length < 8 && (
                                    <button
                                      type="button"
                                      onClick={() =>
                                        updateQuestionDraft(idx, {
                                          options: [
                                            ...q.options,
                                            `${String.fromCharCode(65 + q.options.length)}. `,
                                          ],
                                        })
                                      }
                                      className="text-[11px] text-indigo-600 hover:underline"
                                    >
                                      + Thêm phương án
                                    </button>
                                  )}
                                </div>
                                {q.options.map((opt, oIdx) => {
                                  const letter = String.fromCharCode(65 + oIdx);
                                  return (
                                    <div key={oIdx} className="flex items-center gap-1.5">
                                      {q.type === 'multi_choice' && (
                                        <input
                                          type="checkbox"
                                          checked={selectedLetters.includes(letter)}
                                          onChange={() => {
                                            const nextSet = selectedLetters.includes(letter)
                                              ? selectedLetters.filter((l) => l !== letter)
                                              : [...selectedLetters, letter].sort();
                                            updateQuestionDraft(idx, {
                                              correctAnswer: nextSet.join(','),
                                            });
                                          }}
                                          title={`Đánh dấu ${letter} là đáp án đúng`}
                                        />
                                      )}
                                      <input
                                        type="text"
                                        value={opt}
                                        onChange={(e) => {
                                          const nextOpts = [...q.options];
                                          nextOpts[oIdx] = e.target.value;
                                          updateQuestionDraft(idx, { options: nextOpts });
                                        }}
                                        className="flex-1 px-2.5 py-1 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                                      />
                                      {q.options.length > 2 && (
                                        <button
                                          type="button"
                                          onClick={() => {
                                            const nextOpts = q.options.filter((_, i) => i !== oIdx);
                                            updateQuestionDraft(idx, { options: nextOpts });
                                          }}
                                          className="text-red-500 px-1"
                                          title="Xóa phương án"
                                        >
                                          ×
                                        </button>
                                      )}
                                    </div>
                                  );
                                })}
                              </div>
                            )}

                            <div className="grid grid-cols-1 gap-2">
                              <input
                                type="text"
                                value={q.correctAnswer}
                                onChange={(e) =>
                                  updateQuestionDraft(idx, { correctAnswer: e.target.value })
                                }
                                placeholder={
                                  q.type === 'multi_choice'
                                    ? 'Đáp án đúng (vd: A,C)'
                                    : q.type === 'essay'
                                      ? 'Hướng dẫn chấm / Đáp án mẫu'
                                      : 'Đáp án đúng'
                                }
                                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                              />
                              <input
                                type="text"
                                value={q.explanation}
                                onChange={(e) =>
                                  updateQuestionDraft(idx, { explanation: e.target.value })
                                }
                                placeholder="Lời giải chi tiết (tùy chọn)"
                                className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                              />
                            </div>

                            {analysis.extractedImages && analysis.extractedImages.length > 0 && (
                              <div className="space-y-1">
                                <label className="text-[11px] text-slate-500">
                                  Gắn ảnh trích xuất vào câu hỏi:
                                </label>
                                <div className="flex flex-wrap gap-2">
                                  {analysis.extractedImages.map((imgUrl) => {
                                    const attached = (q.images || []).includes(imgUrl);
                                    return (
                                      <button
                                        key={imgUrl}
                                        type="button"
                                        onClick={() => {
                                          const cur = q.images || [];
                                          const next = attached
                                            ? cur.filter((u) => u !== imgUrl)
                                            : [...cur, imgUrl];
                                          updateQuestionDraft(idx, { images: next });
                                        }}
                                        className={`p-1 rounded border ${
                                          attached
                                            ? 'border-indigo-600 ring-2 ring-indigo-500/30'
                                            : 'border-slate-200 dark:border-slate-700 opacity-60'
                                        }`}
                                      >
                                        <img
                                          src={imgUrl}
                                          alt="Chọn ảnh"
                                          className="w-12 h-12 object-contain bg-white"
                                        />
                                      </button>
                                    );
                                  })}
                                </div>
                              </div>
                            )}
                          </div>
                        ) : (
                          <>
                            {q.sharedPassage && (
                              <div className="p-2.5 rounded-lg bg-slate-100 dark:bg-slate-900 border border-slate-200 dark:border-slate-800 text-xs text-slate-700 dark:text-slate-300">
                                <p className="text-[10px] font-semibold uppercase tracking-wide text-slate-500 mb-1">
                                  Đoạn văn dùng chung {q.passageId ? `(${q.passageId})` : ''}
                                </p>
                                <MathText text={q.sharedPassage} />
                              </div>
                            )}
                            <div className="text-sm text-slate-900 dark:text-white">
                              <MathText text={q.content} images={q.images} />
                            </div>
                            {q.options.length > 0 && (
                              <div className="grid grid-cols-1 sm:grid-cols-2 gap-1.5 text-xs">
                                {q.options.map((opt, oIdx) => (
                                  <div
                                    key={oIdx}
                                    className="px-2.5 py-1.5 rounded bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800"
                                  >
                                    <MathText text={opt} />
                                  </div>
                                ))}
                              </div>
                            )}
                            {q.correctAnswer ? (
                              <p className="text-xs text-emerald-700 dark:text-emerald-400">
                                Đáp án: <strong>{q.correctAnswer}</strong>
                              </p>
                            ) : q.type !== 'essay' ? (
                              <p className="text-xs text-amber-700 dark:text-amber-400 italic">
                                Chưa có đáp án — nhấn &ldquo;Chỉnh sửa&rdquo; để bổ sung trước khi chấm tự động.
                              </p>
                            ) : null}
                          </>
                        )}
                      </div>
                    );
                  })
                )}
              </div>
            </div>

            {/* Panel 3: Warnings, Errors & Confirmation Gate */}
            <div className="xl:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-2.5">
                {recomputedStats.errorCount > 0 ? (
                  <XCircle className="w-4 h-4 text-red-600" />
                ) : recomputedStats.warningCount === 0 ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <span>Kiểm định chất lượng đề</span>
              </div>

              {recomputedStats.warningCount === 0 && recomputedStats.errorCount === 0 ? (
                <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
                  Tất cả câu hỏi, đáp án và công thức KaTeX đều đạt chuẩn, sẵn sàng xuất bản.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[380px] overflow-y-auto">
                  {analysis.questions.map((q, idx) =>
                    q.warnings.map((w, wIdx) => {
                      const isErr = w.startsWith('[Lỗi');
                      return (
                        <button
                          key={`${q.id}-${wIdx}`}
                          type="button"
                          onClick={() => {
                            setStatusFilter('all');
                            setEditingIndex(idx);
                            document
                              .getElementById(`import-q-${idx}`)
                              ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                          }}
                          className={`w-full text-left p-3 rounded-lg border text-xs space-y-1 ${
                            isErr
                              ? 'bg-red-50/70 dark:bg-red-950/30 border-red-200 dark:border-red-900 hover:bg-red-100/70'
                              : 'bg-amber-50/70 dark:bg-amber-950/30 border-amber-200 dark:border-amber-900 hover:bg-amber-100/70'
                          }`}
                        >
                          <p
                            className={`font-semibold ${
                              isErr
                                ? 'text-red-800 dark:text-red-300'
                                : 'text-amber-800 dark:text-amber-300'
                            }`}
                          >
                            Câu {idx + 1} (bấm để sửa)
                          </p>
                          <p
                            className={`break-words ${
                              isErr
                                ? 'text-red-700 dark:text-red-200'
                                : 'text-amber-700 dark:text-amber-200'
                            }`}
                          >
                            {w}
                          </p>
                        </button>
                      );
                    }),
                  )}
                </div>
              )}

              {/* Manual Confirmation Gate */}
              <div className="pt-3 border-t border-slate-200 dark:border-slate-800 space-y-3">
                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={saveToBank}
                    onChange={(e) => setSaveToBank(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <span>Lưu đồng thời các câu hỏi vào Ngân hàng câu hỏi</span>
                </label>

                <label className="flex items-start gap-2 text-xs text-slate-700 dark:text-slate-300">
                  <input
                    type="checkbox"
                    checked={allowReview}
                    onChange={(e) => setAllowReview(e.target.checked)}
                    className="mt-0.5 rounded border-slate-300 text-indigo-600"
                  />
                  <span>Cho phép học sinh xem đáp án &amp; lời giải sau khi nộp</span>
                </label>

                {(recomputedStats.warningCount > 0 || recomputedStats.needsReviewCount > 0) && (
                  <label className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <input
                      type="checkbox"
                      checked={confirmAckWarnings}
                      onChange={(e) => setConfirmAckWarnings(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-indigo-600"
                    />
                    <span>Tôi đã rà soát các câu &ldquo;Cần kiểm tra&rdquo; và xác nhận nội dung chính xác.</span>
                  </label>
                )}

                {recomputedStats.errorCount > 0 && (
                  <p className="text-[11px] text-red-600 dark:text-red-400 font-medium">
                    Đang có {recomputedStats.errorCount} câu lỗi dữ liệu/KaTeX — hệ thống chặn xuất bản cho tới khi được sửa.
                  </p>
                )}

                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    disabled={publishing || classes.length === 0 || !recomputedStats.canPublish}
                    onClick={() => handleConfirmPublish('published')}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{publishing ? 'Đang xuất bản...' : 'Xác nhận & Xuất bản đề thi'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={publishing || classes.length === 0 || !recomputedStats.canPublish}
                    onClick={() => handleConfirmPublish('draft')}
                    className="w-full px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 disabled:opacity-50"
                  >
                    Lưu thành bản nháp
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
