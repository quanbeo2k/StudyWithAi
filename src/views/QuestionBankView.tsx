import React, { useMemo, useState } from 'react';
import { deleteDoc, doc, serverTimestamp, setDoc, updateDoc } from 'firebase/firestore';
import { AlertCircle, CheckCircle2, Plus, Search, Trash2 } from 'lucide-react';
import { db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import { validateQuestionLatex } from '../utils/latex';
import type {
  DifficultyLevel,
  QuestionItem,
  QuestionType,
  UserProfile,
} from '../types/study';
import {
  DIFFICULTY_LABELS,
  QUESTION_TYPE_LABELS,
  SUBJECT_OPTIONS,
} from '../types/study';

interface QuestionBankViewProps {
  profile: UserProfile;
  questions: QuestionItem[];
  onRefresh: () => Promise<void>;
}

export function QuestionBankView({ profile, questions, onRefresh }: QuestionBankViewProps) {
  const [searchTerm, setSearchTerm] = useState('');
  const [filterSubject, setFilterSubject] = useState('all');
  const [filterType, setFilterType] = useState('all');

  const [showEditor, setShowEditor] = useState(false);
  const [editingId, setEditingId] = useState<string | null>(null);
  const [subject, setSubject] = useState(SUBJECT_OPTIONS[0]);
  const [topic, setTopic] = useState('');
  const [difficulty, setDifficulty] = useState<DifficultyLevel>('thong_hieu');
  const [type, setType] = useState<QuestionType>('multiple_choice');
  const [content, setContent] = useState('');
  const [options, setOptions] = useState<string[]>(['A. ', 'B. ', 'C. ', 'D. ']);
  const [correctAnswer, setCorrectAnswer] = useState('A');
  const [explanation, setExplanation] = useState('');
  const [points, setPoints] = useState(1);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState('');

  const liveValidation = useMemo(
    () =>
      validateQuestionLatex({
        content,
        options:
          type === 'multiple_choice' || type === 'multi_choice' || type === 'true_false'
            ? options
            : [],
        correctAnswer,
        explanation,
      }),
    [content, options, correctAnswer, explanation, type],
  );

  const filteredQuestions = useMemo(() => {
    const q = searchTerm.trim().toLowerCase();
    return questions.filter((item) => {
      if (filterSubject !== 'all' && item.subject !== filterSubject) return false;
      if (filterType !== 'all' && item.type !== filterType) return false;
      if (q && !item.content.toLowerCase().includes(q) && !item.topic.toLowerCase().includes(q)) {
        return false;
      }
      return true;
    });
  }, [questions, searchTerm, filterSubject, filterType]);

  const resetForm = (newType: QuestionType = 'multiple_choice') => {
    setEditingId(null);
    setTopic('');
    setDifficulty('thong_hieu');
    setType(newType);
    setContent('');
    setOptions(newType === 'true_false' ? ['Đúng', 'Sai'] : ['A. ', 'B. ', 'C. ', 'D. ']);
    setCorrectAnswer(newType === 'true_false' ? 'Đúng' : newType === 'multiple_choice' ? 'A' : '');
    setExplanation('');
    setPoints(1);
  };

  const handleEdit = (item: QuestionItem) => {
    setEditingId(item.id);
    setSubject(item.subject);
    setTopic(item.topic);
    setDifficulty(item.difficulty);
    setType(item.type);
    setContent(item.content);
    setOptions(
      item.options.length > 0
        ? item.options
        : item.type === 'true_false'
          ? ['Đúng', 'Sai']
          : ['A. ', 'B. ', 'C. ', 'D. '],
    );
    setCorrectAnswer(item.correctAnswer);
    setExplanation(item.explanation);
    setPoints(item.points);
    setShowEditor(true);
  };

  const handleSave = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!content.trim() || !topic.trim()) return;
    setSaving(true);
    setNotice('');

    const finalOptions =
      type === 'multiple_choice' || type === 'multi_choice' || type === 'true_false'
        ? liveValidation.normalizedOptions.filter((o) => o.trim() !== '')
        : [];

    const qId = editingId || `q_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`;
    try {
      if (editingId) {
        await updateDoc(doc(db, 'questions', qId), {
          subject,
          topic: topic.trim().slice(0, 120),
          difficulty,
          type,
          content: liveValidation.normalizedContent.slice(0, 8000),
          options: finalOptions,
          correctAnswer: liveValidation.normalizedCorrectAnswer.slice(0, 1500),
          explanation: liveValidation.normalizedExplanation.slice(0, 4000),
          points: Number(points) || 1,
          latexValid: liveValidation.latexValid,
          updatedAt: serverTimestamp(),
        });
        setNotice('Đã cập nhật câu hỏi trong ngân hàng.');
      } else {
        await setDoc(doc(db, 'questions', qId), {
          teacherId: profile.uid,
          subject,
          topic: topic.trim().slice(0, 120),
          difficulty,
          type,
          content: liveValidation.normalizedContent.slice(0, 8000),
          options: finalOptions,
          correctAnswer: liveValidation.normalizedCorrectAnswer.slice(0, 1500),
          explanation: liveValidation.normalizedExplanation.slice(0, 4000),
          points: Number(points) || 1,
          latexValid: liveValidation.latexValid,
          createdAt: serverTimestamp(),
          updatedAt: serverTimestamp(),
        });
        setNotice('Đã thêm câu hỏi mới vào ngân hàng.');
      }
      setShowEditor(false);
      resetForm();
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, editingId ? OperationType.UPDATE : OperationType.CREATE, `questions/${qId}`);
    } finally {
      setSaving(false);
    }
  };

  const handleDelete = async (id: string) => {
    try {
      await deleteDoc(doc(db, 'questions', id));
      await onRefresh();
    } catch (error) {
      handleFirestoreError(error, OperationType.DELETE, `questions/${id}`);
    }
  };

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">Ngân hàng câu hỏi</h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Quản lý câu hỏi Trắc nghiệm, Đúng/Sai, Điền khuyết và Tự luận với kiểm tra cú pháp KaTeX.
          </p>
        </div>
        <button
          type="button"
          onClick={() => {
            resetForm();
            setShowEditor(true);
          }}
          className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 whitespace-nowrap shrink-0"
        >
          <Plus className="w-4 h-4" />
          <span>Thêm câu hỏi</span>
        </button>
      </div>

      {notice && (
        <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
          {notice}
        </div>
      )}

      {/* Question Editor */}
      {showEditor && (
        <form
          onSubmit={handleSave}
          className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-5"
        >
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {editingId ? 'Chỉnh sửa câu hỏi' : 'Soạn câu hỏi mới'}
            </h3>
            <div className="flex items-center gap-2 text-xs">
              {liveValidation.latexValid ? (
                <span className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400">
                  <CheckCircle2 className="w-3.5 h-3.5" />
                  <span>KaTeX hợp lệ</span>
                </span>
              ) : (
                <span className="inline-flex items-center gap-1 text-red-600 dark:text-red-400">
                  <AlertCircle className="w-3.5 h-3.5" />
                  <span>Phát hiện lỗi LaTeX</span>
                </span>
              )}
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
                Chuyên đề
              </label>
              <input
                type="text"
                required
                value={topic}
                onChange={(e) => setTopic(e.target.value)}
                placeholder="Ví dụ: Tích phân, Dao động điều hòa"
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Loại câu hỏi
              </label>
              <select
                value={type}
                onChange={(e) => {
                  const next = e.target.value as QuestionType;
                  setType(next);
                  if (next === 'true_false') {
                    setOptions(['Đúng', 'Sai']);
                    setCorrectAnswer('Đúng');
                  } else if (
                    (next === 'multiple_choice' || next === 'multi_choice') &&
                    options.length < 2
                  ) {
                    setOptions(['A. ', 'B. ', 'C. ', 'D. ']);
                    setCorrectAnswer(next === 'multi_choice' ? 'A,B' : 'A');
                  }
                }}
                className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              >
                <option value="multiple_choice">Trắc nghiệm (1 đáp án)</option>
                <option value="multi_choice">Trắc nghiệm (nhiều đáp án)</option>
                <option value="true_false">Đúng / Sai</option>
                <option value="fill_blank">Điền khuyết</option>
                <option value="essay">Tự luận</option>
              </select>
            </div>
            <div className="grid grid-cols-2 gap-2">
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Mức độ
                </label>
                <select
                  value={difficulty}
                  onChange={(e) => setDifficulty(e.target.value as DifficultyLevel)}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                >
                  {Object.entries(DIFFICULTY_LABELS).map(([k, v]) => (
                    <option key={k} value={k}>
                      {v}
                    </option>
                  ))}
                </select>
              </div>
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Điểm
                </label>
                <input
                  type="number"
                  step="0.25"
                  min={0.25}
                  max={100}
                  value={points}
                  onChange={(e) => setPoints(Number(e.target.value))}
                  className="w-full px-2.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
                />
              </div>
            </div>
          </div>

          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="space-y-3">
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Nội dung đề bài (dùng $...$ hoặc $$...$$ cho công thức)
              </label>
              <textarea
                rows={4}
                required
                value={content}
                onChange={(e) => setContent(e.target.value)}
                placeholder="Ví dụ: Tính tích phân $I = \int_0^1 x^2 \, dx$."
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-mono"
              />
            </div>
            <div className="space-y-2">
              <span className="block text-xs font-medium text-slate-700 dark:text-slate-300">
                Xem trước hiển thị KaTeX
              </span>
              <div className="min-h-[110px] p-3.5 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-sm">
                {content ? (
                  <MathText text={liveValidation.normalizedContent} />
                ) : (
                  <span className="text-xs text-slate-400">Công thức và bảng biểu sẽ hiển thị tại đây...</span>
                )}
              </div>
            </div>
          </div>

          {(type === 'multiple_choice' || type === 'multi_choice' || type === 'true_false') && (
            <div className="space-y-2">
              <div className="flex items-center justify-between">
                <label className="text-xs font-medium text-slate-700 dark:text-slate-300">
                  Các phương án lựa chọn
                </label>
                {options.length < 6 && (
                  <button
                    type="button"
                    onClick={() => setOptions((prev) => [...prev, ''])}
                    className="text-xs text-indigo-600 dark:text-indigo-400 hover:underline"
                  >
                    + Thêm phương án
                  </button>
                )}
              </div>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                {options.map((opt, idx) => (
                  <input
                    key={idx}
                    type="text"
                    value={opt}
                    onChange={(e) => {
                      const next = [...options];
                      next[idx] = e.target.value;
                      setOptions(next);
                    }}
                    placeholder={`Phương án ${idx + 1}`}
                    className="w-full px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
                  />
                ))}
              </div>
            </div>
          )}

          <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                {type === 'essay'
                  ? 'Đáp án mẫu / Rubric chấm điểm'
                  : type === 'fill_blank'
                    ? 'Đáp án đúng (nhiều đáp án ngăn cách bởi |)'
                    : type === 'true_false'
                      ? 'Đáp án đúng (Đúng / Sai hoặc Đ,S,Đ,S)'
                      : type === 'multi_choice'
                        ? 'Đáp án đúng nhiều lựa chọn (vd: A,C)'
                        : 'Đáp án đúng (A, B, C hoặc D)'}
              </label>
              <input
                type="text"
                value={correctAnswer}
                onChange={(e) => setCorrectAnswer(e.target.value)}
                placeholder={
                  type === 'multiple_choice' ? 'A' : type === 'multi_choice' ? 'A,C' : 'Nhập đáp án chuẩn...'
                }
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Lời giải chi tiết (tùy chọn)
              </label>
              <input
                type="text"
                value={explanation}
                onChange={(e) => setExplanation(e.target.value)}
                placeholder="Hướng dẫn giải ngắn gọn..."
                className="w-full px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
              />
            </div>
          </div>

          {liveValidation.issues.length > 0 && (
            <div className="p-3 rounded-lg bg-amber-50 dark:bg-amber-950/30 border border-amber-200 dark:border-amber-900 space-y-1">
              {liveValidation.issues.map((iss, idx) => (
                <p key={idx} className="text-xs text-amber-800 dark:text-amber-300">
                  {iss.field}: {iss.message} ({iss.formula})
                </p>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-3">
            <button
              type="button"
              onClick={() => setShowEditor(false)}
              className="px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium"
            >
              Hủy
            </button>
            <button
              type="submit"
              disabled={saving}
              className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
            >
              {saving ? 'Đang lưu...' : editingId ? 'Cập nhật câu hỏi' : 'Lưu vào ngân hàng'}
            </button>
          </div>
        </form>
      )}

      {/* Search & Filters */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-4 flex flex-col sm:flex-row gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            value={searchTerm}
            onChange={(e) => setSearchTerm(e.target.value)}
            placeholder="Tìm theo nội dung hoặc chuyên đề..."
            className="w-full pl-9 pr-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
          />
        </div>
        <select
          value={filterSubject}
          onChange={(e) => setFilterSubject(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
        >
          <option value="all">Tất cả môn học</option>
          {SUBJECT_OPTIONS.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
        <select
          value={filterType}
          onChange={(e) => setFilterType(e.target.value)}
          className="px-3 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm"
        >
          <option value="all">Tất cả loại câu</option>
          {Object.entries(QUESTION_TYPE_LABELS).map(([k, v]) => (
            <option key={k} value={k}>
              {v}
            </option>
          ))}
        </select>
      </div>

      {/* Question List */}
      {filteredQuestions.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-10 text-center text-sm text-slate-500 dark:text-slate-400">
          Chưa có câu hỏi phù hợp. Bạn có thể tạo thủ công hoặc lưu câu hỏi khi dùng tính năng Nhập đề AI.
        </div>
      ) : (
        <div className="space-y-3">
          {filteredQuestions.map((item) => (
            <div
              key={item.id}
              className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-3"
            >
              <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-slate-500 dark:text-slate-400">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-medium text-indigo-600 dark:text-indigo-400">
                    {QUESTION_TYPE_LABELS[item.type]}
                  </span>
                  <span aria-hidden="true">·</span>
                  <span>{item.subject}</span>
                  <span aria-hidden="true">·</span>
                  <span>{item.topic}</span>
                  <span aria-hidden="true">·</span>
                  <span>{DIFFICULTY_LABELS[item.difficulty]}</span>
                  <span aria-hidden="true">·</span>
                  <span className="font-mono tabular-nums">{item.points} điểm</span>
                </div>
                <div className="flex items-center gap-3">
                  <button
                    type="button"
                    onClick={() => handleEdit(item)}
                    className="text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                  >
                    Sửa
                  </button>
                  <button
                    type="button"
                    onClick={() => handleDelete(item.id)}
                    className="text-red-600 dark:text-red-400 hover:underline inline-flex items-center gap-1"
                  >
                    <Trash2 className="w-3.5 h-3.5" />
                    <span>Xóa</span>
                  </button>
                </div>
              </div>

              <div className="text-sm text-slate-900 dark:text-white">
                <MathText text={item.content} images={item.images} />
              </div>

              {item.options.length > 0 && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-2 text-xs text-slate-700 dark:text-slate-300">
                  {item.options.map((opt, idx) => (
                    <div
                      key={idx}
                      className="px-3 py-2 rounded-lg bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800"
                    >
                      <MathText text={opt} />
                    </div>
                  ))}
                </div>
              )}

              {item.correctAnswer && (
                <p className="text-xs text-emerald-700 dark:text-emerald-400">
                  Đáp án chuẩn: <span className="font-semibold">{item.correctAnswer}</span>
                </p>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
