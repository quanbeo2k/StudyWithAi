import type {
  ImportQualityStatus,
  ImportedQuestionDraft,
  QuestionType,
} from '../types/study.ts';
import {
  normalizeChoiceLetters,
  validateLatexInText,
  validateQuestionLatex,
} from './latex.ts';

export function isValidLocalOrHttpsImage(url: string): boolean {
  const trimmed = (url || '').trim();
  if (!trimmed || trimmed.includes('..')) return false;
  if (/^\/uploads\/exam-images\/[a-zA-Z0-9._-]+$/.test(trimmed)) return true;
  try {
    const u = new URL(trimmed);
    return u.protocol === 'https:';
  } catch {
    return false;
  }
}

export function normalizeImportedType(raw: string): QuestionType {
  const val = (raw || '').toLowerCase().trim();
  if (val === 'multi_choice' || val === 'multiple_select' || val === 'nhieu_dap_an') {
    return 'multi_choice';
  }
  if (val === 'true_false' || val === 'dung_sai') return 'true_false';
  if (val === 'fill_blank' || val === 'dien_khuyet') return 'fill_blank';
  if (val === 'essay' || val === 'tu_luan') return 'essay';
  return 'multiple_choice';
}

export function evaluateImportedQuestions(
  drafts: ImportedQuestionDraft[],
  allowedLocalImages?: Set<string>,
): {
  questions: ImportedQuestionDraft[];
  warningCount: number;
  errorCount: number;
  needsReviewCount: number;
} {
  let warningCount = 0;
  let errorCount = 0;
  let needsReviewCount = 0;

  const orderCounts = new Map<number, number>();
  for (const q of drafts) {
    const ord = Number(q.orderIndex);
    orderCounts.set(ord, (orderCounts.get(ord) || 0) + 1);
  }

  const evaluated = drafts.map((q, idx) => {
    const qType = normalizeImportedType(q.type);
    const cleanedOptions = (Array.isArray(q.options) ? q.options : [])
      .map((o) => String(o || '').trim())
      .filter((o) => o.length > 0)
      .slice(0, 8);

    const validation = validateQuestionLatex({
      content: String(q.content || ''),
      options: cleanedOptions,
      correctAnswer: String(q.correctAnswer || ''),
      explanation: String(q.explanation || ''),
    });

    const passageRes = q.sharedPassage
      ? validateLatexInText(String(q.sharedPassage), 'Đoạn văn dùng chung')
      : null;

    const warnings: string[] = validation.issues.map(
      (issue) =>
        `[${issue.severity === 'error' ? 'Lỗi KaTeX' : 'Cảnh báo'}] ${issue.field}: ${issue.message}`,
    );
    if (passageRes && passageRes.issues.length > 0) {
      for (const issue of passageRes.issues) {
        warnings.push(
          `[${issue.severity === 'error' ? 'Lỗi KaTeX' : 'Cảnh báo'}] ${issue.field}: ${issue.message}`,
        );
      }
    }

    let hasHardError =
      !validation.latexValid || (passageRes ? !passageRes.valid : false);

    if (!validation.normalizedContent.trim()) {
      hasHardError = true;
      warnings.push('[Lỗi dữ liệu] Nội dung câu hỏi đang bị trống.');
    }

    const pts = Number(q.points);
    if (!Number.isFinite(pts) || pts <= 0 || pts > 100) {
      hasHardError = true;
      warnings.push('[Lỗi dữ liệu] Điểm số của câu hỏi phải lớn hơn 0 và tối đa 100.');
    }

    if ((orderCounts.get(Number(q.orderIndex)) || 0) > 1) {
      warnings.push('[Cảnh báo] Phát hiện số thứ tự câu hỏi bị trùng lặp.');
    }

    const validImages: string[] = [];
    for (const imgUrl of Array.isArray(q.images) ? q.images : []) {
      const cleanedUrl = String(imgUrl || '').trim();
      if (!isValidLocalOrHttpsImage(cleanedUrl)) {
        warnings.push(`[Cảnh báo] Đường dẫn ảnh không hợp lệ đã bị loại bỏ: ${cleanedUrl}`);
        continue;
      }
      if (
        allowedLocalImages &&
        cleanedUrl.startsWith('/uploads/exam-images/') &&
        !allowedLocalImages.has(cleanedUrl)
      ) {
        warnings.push(`[Cảnh báo] Không tìm thấy tệp ảnh trích xuất khớp với ${cleanedUrl}.`);
        continue;
      }
      if (!validImages.includes(cleanedUrl)) {
        validImages.push(cleanedUrl);
      }
    }

    const normalizedAns = validation.normalizedCorrectAnswer.trim();

    if (qType === 'multiple_choice' || qType === 'multi_choice') {
      if (validation.normalizedOptions.length < 2) {
        hasHardError = true;
        warnings.push('[Lỗi dữ liệu] Câu trắc nghiệm phải có ít nhất 2 phương án lựa chọn.');
      }

      if (!normalizedAns) {
        warnings.push('[Cần kiểm tra] Không tìm thấy đáp án đúng trong tài liệu gốc (AI không tự đoán).');
      } else {
        const letters = normalizeChoiceLetters(normalizedAns);
        const maxLetterIdx = validation.normalizedOptions.length - 1;
        if (letters.length === 0) {
          warnings.push('[Cảnh báo] Đáp án trắc nghiệm nên ở dạng chữ cái A, B, C, D...');
        } else if (
          letters.some((ch) => ch.charCodeAt(0) - 65 > maxLetterIdx)
        ) {
          hasHardError = true;
          warnings.push(
            `[Lỗi dữ liệu] Đáp án "${normalizedAns}" vượt quá số phương án (${validation.normalizedOptions.length} phương án).`,
          );
        }
        if (qType === 'multiple_choice' && letters.length > 1) {
          warnings.push('[Cảnh báo] Câu 1 đáp án nhưng đang ghi nhiều chữ cái đáp án. Hãy kiểm tra hoặc chuyển sang "Trắc nghiệm (nhiều đáp án)".');
        }
      }
    } else if (qType === 'true_false') {
      if (!normalizedAns) {
        warnings.push('[Cần kiểm tra] Chưa xác định được đáp án Đúng/Sai từ tài liệu gốc.');
      } else if (validation.normalizedOptions.length >= 3 && normalizedAns.includes(',')) {
        const ansParts = normalizedAns.split(',').map((p) => p.trim()).filter(Boolean);
        if (ansParts.length !== validation.normalizedOptions.length) {
          warnings.push('[Cảnh báo] Số đáp án Đ/S chưa khớp số mệnh đề.');
        }
      }
    } else if (qType === 'fill_blank') {
      if (!normalizedAns) {
        warnings.push('[Cần kiểm tra] Chưa xác định được đáp án điền khuyết từ tài liệu gốc.');
      }
    }

    const aiConfidence =
      typeof q.confidence === 'number' && Number.isFinite(q.confidence)
        ? Math.max(0, Math.min(1, q.confidence))
        : normalizedAns || qType === 'essay'
          ? 0.9
          : 0.65;

    let reviewReason = q.reviewReason ? String(q.reviewReason).trim() : null;
    if (aiConfidence < 0.7 && !reviewReason) {
      reviewReason = 'Độ tin cậy nhận diện của AI thấp, cần giáo viên kiểm tra lại với đề gốc.';
    }
    if (reviewReason) {
      warnings.push(`[AI ghi chú] ${reviewReason}`);
    }

    const needsReview =
      Boolean(q.needsReview) ||
      Boolean(reviewReason) ||
      aiConfidence < 0.7 ||
      (!normalizedAns && qType !== 'essay') ||
      warnings.length > 0;

    let qualityStatus: ImportQualityStatus = 'normalized';
    if (hasHardError) {
      qualityStatus = 'error';
      errorCount++;
    } else if (needsReview) {
      qualityStatus = 'needs_review';
      needsReviewCount++;
    }

    warningCount += warnings.length;

    return {
      ...q,
      orderIndex: typeof q.orderIndex === 'number' ? q.orderIndex : idx + 1,
      type: qType,
      content: validation.normalizedContent || `Câu ${idx + 1}`,
      options: validation.normalizedOptions,
      correctAnswer:
        qType === 'multi_choice' && normalizedAns
          ? normalizeChoiceLetters(normalizedAns).join(',') || validation.normalizedCorrectAnswer
          : validation.normalizedCorrectAnswer,
      explanation: validation.normalizedExplanation,
      sharedPassage: passageRes ? passageRes.normalized : q.sharedPassage || '',
      passageId: q.passageId || '',
      images: validImages,
      points: Number.isFinite(pts) && pts > 0 ? Math.min(100, pts) : 1,
      warnings,
      latexValid: !hasHardError,
      confidence: aiConfidence,
      needsReview: qualityStatus !== 'normalized',
      reviewReason,
      qualityStatus,
    };
  });

  return {
    questions: evaluated,
    warningCount,
    errorCount,
    needsReviewCount,
  };
}
