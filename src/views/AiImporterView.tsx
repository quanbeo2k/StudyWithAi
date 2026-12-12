import React, { useMemo, useRef, useState } from 'react';
import { doc, serverTimestamp, writeBatch } from 'firebase/firestore';
import {
  AlertTriangle,
  CheckCircle2,
  FileText,
  FileUp,
  Sparkles,
  Upload,
  Wand2,
} from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import { validateQuestionLatex } from '../utils/latex';
import type {
  AppSection,
  Classroom,
  ImportAnalysisResult,
  ImportedQuestionDraft,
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

const SAMPLE_VIETNAMESE_EXAM = `ĐỀ KIỂM TRA GIỮA HỌC KỲ I - MÔN TOÁN 12
Thời gian: 45 phút

Câu 1: Cho hàm số y = (2x + 1)/(x - 1). Tiệm cận ngang của đồ thị hàm số là đường thẳng nào sau đây?
A. y = 2
B. x = 1
C. y = -1
D. x = 2
Đáp án: A

Câu 2: Xác định tính đúng sai của các mệnh đề sau về hàm số $f(x) = x^3 - 3x + 2$:
a) Đạo hàm của hàm số là $f'(x) = 3x^2 - 3$.
b) Hàm số đồng biến trên khoảng $(-1; 1)$.
c) Điểm cực đại của đồ thị hàm số là $(-1; 4)$.
d) Giá trị nhỏ nhất trên $[0; 2]$ bằng 0.
Đáp án: Đ,S,Đ,Đ

Câu 3: Bảng biến thiên dưới đây mô tả tốc độ tăng trưởng vi khuẩn:
| Thời gian t (giờ) | 0 | 2 | 4 |
| Số lượng N(t) | 100 | 400 | 1600 |
Tìm giá trị tích phân $\\int_0^1 (3x^2 + 2x) \\, dx$.
Đáp án điền khuyết: 2

Câu 4 (Tự luận): Giải phương trình $\\sqrt{x^2 - 4x + 4} = 3$ và nêu điều kiện xác định.`;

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
  const [saveToBank, setSaveToBank] = useState(true);
  const [allowReview, setAllowReview] = useState(true);
  const [confirmAckWarnings, setConfirmAckWarnings] = useState(false);

  const [editingIndex, setEditingIndex] = useState<number | null>(null);
  const [publishing, setPublishing] = useState(false);

  const recomputedStats = useMemo(() => {
    if (!analysis) return { warningCount: 0, errorCount: 0, allValid: true };
    let wCount = 0;
    let eCount = 0;
    for (const q of analysis.questions) {
      if (!q.latexValid) eCount++;
      wCount += q.warnings.length;
    }
    return {
      warningCount: wCount,
      errorCount: eCount,
      allValid: eCount === 0,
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
      setErrorMsg('Vui lòng chọn tệp DOCX, PDF, TXT, Ảnh hoặc dán nội dung đề thi.');
      return;
    }

    setAnalyzing(true);
    setErrorMsg('');
    setNotice('');
    setConfirmAckWarnings(false);
    setEditingIndex(null);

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
        response = await fetch('/api/ai/import-exam', {
          method: 'POST',
          headers: { Authorization: `Bearer ${token}` },
          body: formData,
        });
      } else {
        response = await fetch('/api/ai/import-exam', {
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

      const data = (await response.json()) as ImportAnalysisResult & { error?: string };
      if (!response.ok) {
        throw new Error(data.error || 'Không thể phân tích tài liệu.');
      }

      setAnalysis(data);
      setExamTitle(data.detectedTitle || 'Đề thi nhập từ AI');
      setExamSubject(
        SUBJECT_OPTIONS.includes(data.detectedSubject) ? data.detectedSubject : SUBJECT_OPTIONS[0],
      );
      if (!targetClassId && classes[0]?.id) {
        setTargetClassId(classes[0].id);
      }

      // Persist pending_review draft in Firestore for auditability & manual gate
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

  const updateQuestionDraft = (idx: number, patch: Partial<ImportedQuestionDraft>) => {
    if (!analysis) return;
    const nextQuestions = [...analysis.questions];
    const updated = { ...nextQuestions[idx], ...patch };

    const validation = validateQuestionLatex({
      content: updated.content,
      options: updated.options,
      correctAnswer: updated.correctAnswer,
      explanation: updated.explanation,
    });

    const warnings: string[] = validation.issues.map(
      (issue) => `[${issue.severity === 'error' ? 'Lỗi KaTeX' : 'Cảnh báo'}] ${issue.field}: ${issue.message}`,
    );
    if (updated.type === 'multiple_choice' && validation.normalizedOptions.length < 2) {
      warnings.push('[Cảnh báo] Câu trắc nghiệm cần ít nhất 2 phương án.');
    }
    if (updated.type !== 'essay' && !validation.normalizedCorrectAnswer.trim()) {
      warnings.push('[Cảnh báo] Chưa có đáp án đúng.');
    }

    nextQuestions[idx] = {
      ...updated,
      content: validation.normalizedContent,
      options: validation.normalizedOptions,
      correctAnswer: validation.normalizedCorrectAnswer,
      explanation: validation.normalizedExplanation,
      warnings,
      latexValid: validation.latexValid,
    };

    setAnalysis({ ...analysis, questions: nextQuestions });
  };

  const handleAutoNormalizeAll = () => {
    if (!analysis) return;
    analysis.questions.forEach((q, idx) => {
      updateQuestionDraft(idx, {
        content: q.content,
        options: q.options,
        correctAnswer: q.correctAnswer,
        explanation: q.explanation,
      });
    });
    setNotice('Đã chạy chuẩn hóa và kiểm tra lại cú pháp KaTeX cho toàn bộ câu hỏi.');
  };

  const handleConfirmPublish = async (publishStatus: 'published' | 'draft') => {
    if (!analysis || analysis.questions.length === 0) return;
    const chosenClass = classes.find((c) => c.id === (targetClassId || classes[0]?.id));
    if (!chosenClass) {
      setErrorMsg('Vui lòng tạo ít nhất 1 lớp học trước khi xuất bản đề thi.');
      return;
    }
    if (recomputedStats.warningCount > 0 && !confirmAckWarnings && publishStatus === 'published') {
      setErrorMsg('Vui lòng đánh dấu xác nhận đã kiểm tra cảnh báo trước khi xuất bản.');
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

      batch.set(doc(db, 'exams', examId), {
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
        createdAt: now,
        updatedAt: now,
      });

      analysis.questions.forEach((q, idx) => {
        const eqId = `eq_${idx + 1}_${Date.now()}`;
        batch.set(doc(db, 'exams', examId, 'questions', eqId), {
          examId,
          teacherId: profile.uid,
          orderIndex: idx,
          type: q.type,
          content: q.content.slice(0, 8000),
          options: q.options.slice(0, 8),
          correctAnswer: q.correctAnswer.slice(0, 1500),
          explanation: q.explanation.slice(0, 4000),
          points: Number(q.points) || 1,
          latexValid: q.latexValid,
        });

        if (saveToBank) {
          const bankQId = `qb_${Date.now()}_${idx + 1}`;
          batch.set(doc(db, 'questions', bankQId), {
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
          });
        }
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

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            Nhập đề thi thông minh bằng AI
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Hỗ trợ DOCX, PDF, TXT và Hình ảnh. Trích xuất câu hỏi, bảng biểu, chuẩn hóa KaTeX và yêu cầu xác nhận thủ công trước khi xuất bản.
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
              accept=".docx,.pdf,.txt,.png,.jpg,.jpeg,.webp"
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
                {selectedFile ? selectedFile.name : 'Chọn tệp DOCX, PDF, TXT hoặc Ảnh đề thi'}
              </p>
              <p className="text-xs text-slate-500 dark:text-slate-400">
                Dung lượng tối đa 15 MB · Giữ nguyên bảng biểu và công thức toán học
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
              rows={7}
              value={rawPasteText}
              onChange={(e) => {
                if (selectedFile) handleFilePick(null);
                setRawPasteText(e.target.value);
              }}
              placeholder="Dán nội dung đề thi có chứa câu hỏi, bảng số liệu và công thức..."
              className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs font-mono"
            />

            <button
              type="button"
              disabled={analyzing || (!selectedFile && !rawPasteText.trim())}
              onClick={runAiAnalysis}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 disabled:opacity-50"
            >
              <Sparkles className="w-4 h-4" />
              <span>{analyzing ? 'AI đang phân tích & kiểm tra KaTeX...' : 'Phân tích đề thi bằng Gemini AI'}</span>
            </button>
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
                  Kiểm duyệt trước khi xuất bản
                </h3>
                <p className="text-xs text-slate-500 dark:text-slate-400">
                  Nguồn: {analysis.fileName} · Phát hiện {analysis.questions.length} câu hỏi ·{' '}
                  <span className={recomputedStats.errorCount > 0 ? 'text-red-600 font-semibold' : 'text-emerald-600 font-semibold'}>
                    {recomputedStats.errorCount} lỗi KaTeX
                  </span>{' '}
                  · {recomputedStats.warningCount} cảnh báo
                </p>
              </div>
              <button
                type="button"
                onClick={handleAutoNormalizeAll}
                className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <Wand2 className="w-3.5 h-3.5" />
                <span>Chuẩn hóa KaTeX lại</span>
              </button>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-4 gap-4">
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
              <div className="grid grid-cols-2 gap-2">
                <div>
                  <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1">
                    Môn học
                  </label>
                  <select
                    value={examSubject}
                    onChange={(e) => setExamSubject(e.target.value)}
                    className="w-full px-2 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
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
                    Phút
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
              </div>
            </div>
          </div>

          {/* 3-Column Comparison Grid */}
          <div className="grid grid-cols-1 xl:grid-cols-12 gap-5 items-start">
            {/* Panel 1: Original Content */}
            <div className="xl:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <FileText className="w-4 h-4 text-slate-500" />
                <span>Nội dung gốc</span>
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

              <pre className="text-xs text-slate-700 dark:text-slate-300 whitespace-pre-wrap font-mono bg-slate-50 dark:bg-slate-950 p-3.5 rounded-lg max-h-[560px] overflow-y-auto leading-relaxed">
                {analysis.originalText || 'Không có văn bản trích xuất.'}
              </pre>
            </div>

            {/* Panel 2: Normalized KaTeX Preview + Inline Edit */}
            <div className="xl:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center justify-between border-b border-slate-100 dark:border-slate-800 pb-2.5">
                <span className="text-sm font-semibold text-slate-900 dark:text-white">
                  Nội dung đã chuẩn hóa (KaTeX)
                </span>
                <span className="text-xs text-slate-500 tabular-nums">
                  {analysis.questions.length} câu
                </span>
              </div>

              <div className="space-y-4 max-h-[640px] overflow-y-auto pr-1">
                {analysis.questions.map((q, idx) => {
                  const isEditing = editingIndex === idx;
                  return (
                    <div
                      key={q.id}
                      id={`import-q-${idx}`}
                      className={`p-4 rounded-xl border space-y-2.5 ${
                        q.latexValid
                          ? 'border-slate-200 dark:border-slate-800 bg-slate-50/50 dark:bg-slate-950/60'
                          : 'border-red-300 dark:border-red-900 bg-red-50/30 dark:bg-red-950/20'
                      }`}
                    >
                      <div className="flex items-center justify-between text-xs">
                        <span className="font-semibold text-indigo-600 dark:text-indigo-400">
                          Câu {idx + 1} · {QUESTION_TYPE_LABELS[q.type]} · {q.points}đ
                        </span>
                        <button
                          type="button"
                          onClick={() => setEditingIndex(isEditing ? null : idx)}
                          className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                        >
                          {isEditing ? 'Xong' : 'Chỉnh sửa'}
                        </button>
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
                              <option value="multiple_choice">Trắc nghiệm</option>
                              <option value="true_false">Đúng / Sai</option>
                              <option value="fill_blank">Điền khuyết</option>
                              <option value="essay">Tự luận</option>
                            </select>
                            <input
                              type="number"
                              step="0.25"
                              min={0.25}
                              value={q.points}
                              onChange={(e) =>
                                updateQuestionDraft(idx, { points: Number(e.target.value) || 1 })
                              }
                              className="px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                            />
                          </div>
                          <textarea
                            rows={3}
                            value={q.content}
                            onChange={(e) => updateQuestionDraft(idx, { content: e.target.value })}
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                          />
                          {(q.type === 'multiple_choice' || q.type === 'true_false') && (
                            <textarea
                              rows={3}
                              value={q.options.join('\n')}
                              onChange={(e) =>
                                updateQuestionDraft(idx, {
                                  options: e.target.value.split('\n'),
                                })
                              }
                              placeholder="Mỗi phương án một dòng"
                              className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 font-mono"
                            />
                          )}
                          <input
                            type="text"
                            value={q.correctAnswer}
                            onChange={(e) =>
                              updateQuestionDraft(idx, { correctAnswer: e.target.value })
                            }
                            placeholder="Đáp án đúng"
                            className="w-full px-2.5 py-1.5 rounded border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900"
                          />
                        </div>
                      ) : (
                        <>
                          <div className="text-sm text-slate-900 dark:text-white">
                            <MathText text={q.content} />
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
                          {q.correctAnswer && (
                            <p className="text-xs text-emerald-700 dark:text-emerald-400">
                              Đáp án: <strong>{q.correctAnswer}</strong>
                            </p>
                          )}
                        </>
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {/* Panel 3: Warnings & Validation Diagnostics */}
            <div className="xl:col-span-3 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
              <div className="flex items-center gap-2 text-sm font-semibold text-slate-900 dark:text-white border-b border-slate-100 dark:border-slate-800 pb-2.5">
                {recomputedStats.warningCount === 0 ? (
                  <CheckCircle2 className="w-4 h-4 text-emerald-600" />
                ) : (
                  <AlertTriangle className="w-4 h-4 text-amber-600" />
                )}
                <span>Cảnh báo &amp; Cú pháp</span>
              </div>

              {recomputedStats.warningCount === 0 ? (
                <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/30 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
                  Tất cả công thức KaTeX và đáp án đều hợp lệ, sẵn sàng xác nhận xuất bản.
                </div>
              ) : (
                <div className="space-y-2.5 max-h-[380px] overflow-y-auto">
                  {analysis.questions.map((q, idx) =>
                    q.warnings.map((w, wIdx) => (
                      <button
                        key={`${q.id}-${wIdx}`}
                        type="button"
                        onClick={() => {
                          setEditingIndex(idx);
                          document
                            .getElementById(`import-q-${idx}`)
                            ?.scrollIntoView({ behavior: 'smooth', block: 'center' });
                        }}
                        className="w-full text-left p-3 rounded-lg bg-amber-50/70 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 text-xs space-y-1 hover:bg-amber-100/70 dark:hover:bg-amber-950/50"
                      >
                        <p className="font-semibold text-amber-800 dark:text-amber-300">
                          Câu {idx + 1} (bấm để sửa)
                        </p>
                        <p className="text-amber-700 dark:text-amber-200 break-words">{w}</p>
                      </button>
                    )),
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

                {recomputedStats.warningCount > 0 && (
                  <label className="flex items-start gap-2 text-xs text-amber-800 dark:text-amber-300">
                    <input
                      type="checkbox"
                      checked={confirmAckWarnings}
                      onChange={(e) => setConfirmAckWarnings(e.target.checked)}
                      className="mt-0.5 rounded border-amber-400 text-indigo-600"
                    />
                    <span>Tôi đã rà soát các cảnh báo và xác nhận nội dung đề thi chính xác.</span>
                  </label>
                )}

                <div className="flex flex-col gap-2 pt-1">
                  <button
                    type="button"
                    disabled={publishing || classes.length === 0}
                    onClick={() => handleConfirmPublish('published')}
                    className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-semibold hover:bg-indigo-700 disabled:opacity-50"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    <span>{publishing ? 'Đang xuất bản...' : 'Xác nhận & Xuất bản đề thi'}</span>
                  </button>
                  <button
                    type="button"
                    disabled={publishing || classes.length === 0}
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
