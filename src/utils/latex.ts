import katex from 'katex';
import type { ExamQuestion, LatexValidationIssue } from '../types/study.ts';

/**
 * Normalizes common Word / OCR math artifacts into KaTeX-compatible LaTeX delimiters and commands.
 */
export function normalizeLatexText(input: string): string {
  if (!input) return '';
  let text = input;

  // Convert \[ ... \] and \( ... \) to $$ ... $$ and $ ... $
  text = text.replace(/\\\[([\s\S]*?)\\\]/g, (_m, inner: string) => `$$${inner.trim()}$$`);
  text = text.replace(/\\\(([\s\S]*?)\\\)/g, (_m, inner: string) => `$${inner.trim()}$`);

  // Normalize math symbols inside $...$ and $$...$$ blocks
  text = text.replace(/(\$\$[\s\S]*?\$\$|\$[^$\n]+?\$)/g, (block) => {
    const isDisplay = block.startsWith('$$') && block.endsWith('$$');
    let inner = isDisplay ? block.slice(2, -2) : block.slice(1, -1);

    inner = inner
      .replace(/×/g, '\\times ')
      .replace(/÷/g, '\\div ')
      .replace(/≤/g, '\\le ')
      .replace(/≥/g, '\\ge ')
      .replace(/≠/g, '\\neq ')
      .replace(/±/g, '\\pm ')
      .replace(/≈/g, '\\approx ')
      .replace(/∞/g, '\\infty ')
      .replace(/π/g, '\\pi ')
      .replace(/α/g, '\\alpha ')
      .replace(/β/g, '\\beta ')
      .replace(/γ/g, '\\gamma ')
      .replace(/Δ/g, '\\Delta ')
      .replace(/θ/g, '\\theta ')
      .replace(/λ/g, '\\lambda ')
      .replace(/ω/g, '\\omega ')
      .replace(/Ω/g, '\\Omega ')
      .replace(/√\(([^)]+)\)/g, '\\sqrt{$1}')
      .replace(/√([a-zA-Z0-9])/g, '\\sqrt{$1}')
      .replace(/→/g, '\\rightarrow ')
      .replace(/⇒/g, '\\Rightarrow ')
      .replace(/⇔/g, '\\Leftrightarrow ')
      .replace(/∈/g, '\\in ')
      .replace(/∉/g, '\\notin ')
      .replace(/⊂/g, '\\subset ')
      .replace(/∪/g, '\\cup ')
      .replace(/∩/g, '\\cap ')
      .replace(/∅/g, '\\emptyset ')
      .replace(/°/g, '^\\circ ')
      .replace(/\\dfrac/g, '\\frac')
      .replace(/\\tfrac/g, '\\frac')
      .replace(/\s{2,}/g, ' ')
      .trim();

    return isDisplay ? `$$${inner}$$` : `$${inner}$`;
  });

  return text;
}

/**
 * Checks for balanced braces and validates every $...$ and $$...$$ segment via KaTeX.
 */
export function validateLatexInText(
  rawText: string,
  fieldLabel = 'Nội dung',
): {
  valid: boolean;
  normalized: string;
  issues: LatexValidationIssue[];
} {
  const normalized = normalizeLatexText(rawText || '');
  const issues: LatexValidationIssue[] = [];

  if (!normalized.trim()) {
    return { valid: true, normalized, issues };
  }

  // Strip escaped \$ before counting delimiter parity
  const withoutEscaped = normalized.replace(/\\\$/g, '  ');
  // Extract $$...$$ first, replacing them with spaces to check remaining single $
  const displayRegex = /\$\$([\s\S]*?)\$\$/g;
  let remainingForInline = withoutEscaped;
  let match: RegExpExecArray | null;

  while ((match = displayRegex.exec(withoutEscaped)) !== null) {
    const formula = match[1].trim();
    if (!formula) {
      issues.push({
        field: fieldLabel,
        formula: '$$$$',
        message: 'Khối công thức $$...$$ đang bị rỗng.',
        severity: 'warning',
      });
    } else {
      try {
        katex.renderToString(formula, {
          displayMode: true,
          throwOnError: true,
          strict: 'warn',
          trust: false,
        });
      } catch (err) {
        issues.push({
          field: fieldLabel,
          formula,
          message: err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, '') : 'Lỗi cú pháp LaTeX',
          severity: 'error',
        });
      }
    }
  }

  remainingForInline = withoutEscaped.replace(displayRegex, ' ');

  // Check if leftover $$ exists (unclosed display math)
  if (remainingForInline.includes('$$')) {
    issues.push({
      field: fieldLabel,
      formula: '$$',
      message: 'Phát hiện dấu mở/đóng $$ không cân xứng.',
      severity: 'error',
    });
  }

  // Check inline $...$
  const inlineRegex = /\$([^$\n]+?)\$/g;
  let inlineMatch: RegExpExecArray | null;
  let inlineCleaned = remainingForInline;
  while ((inlineMatch = inlineRegex.exec(remainingForInline)) !== null) {
    const formula = inlineMatch[1].trim();
    if (!formula) {
      issues.push({
        field: fieldLabel,
        formula: '$$',
        message: 'Công thức nội dòng $ $ đang bị rỗng.',
        severity: 'warning',
      });
    } else {
      try {
        katex.renderToString(formula, {
          displayMode: false,
          throwOnError: true,
          strict: 'warn',
          trust: false,
        });
      } catch (err) {
        issues.push({
          field: fieldLabel,
          formula,
          message: err instanceof Error ? err.message.replace(/^KaTeX parse error:\s*/, '') : 'Lỗi cú pháp LaTeX',
          severity: 'error',
        });
      }
    }
  }

  inlineCleaned = remainingForInline.replace(inlineRegex, ' ');
  if (inlineCleaned.includes('$')) {
    issues.push({
      field: fieldLabel,
      formula: '$',
      message: 'Có dấu $ chưa được đóng cặp hoặc ký hiệu tiền tệ chưa thoát (\\$).',
      severity: 'warning',
    });
  }

  const hasError = issues.some((i) => i.severity === 'error');
  return {
    valid: !hasError,
    normalized,
    issues,
  };
}

/**
 * Validates an entire question object (content, options, correctAnswer, explanation).
 */
export function validateQuestionLatex(question: {
  content: string;
  options?: string[];
  correctAnswer?: string;
  explanation?: string;
}): {
  latexValid: boolean;
  normalizedContent: string;
  normalizedOptions: string[];
  normalizedCorrectAnswer: string;
  normalizedExplanation: string;
  issues: LatexValidationIssue[];
} {
  const allIssues: LatexValidationIssue[] = [];

  const contentRes = validateLatexInText(question.content, 'Đề bài');
  allIssues.push(...contentRes.issues);

  const normalizedOptions = (question.options || []).map((opt, idx) => {
    const res = validateLatexInText(opt, `Đáp án ${String.fromCharCode(65 + idx)}`);
    allIssues.push(...res.issues);
    return res.normalized;
  });

  const answerRes = validateLatexInText(question.correctAnswer || '', 'Đáp án đúng');
  allIssues.push(...answerRes.issues);

  const expRes = validateLatexInText(question.explanation || '', 'Lời giải');
  allIssues.push(...expRes.issues);

  return {
    latexValid: !allIssues.some((i) => i.severity === 'error'),
    normalizedContent: contentRes.normalized,
    normalizedOptions,
    normalizedCorrectAnswer: answerRes.normalized,
    normalizedExplanation: expRes.normalized,
    issues: allIssues,
  };
}

function normalizeAnswerComparison(value: string): string {
  return value
    .trim()
    .toLowerCase()
    .replace(/\s+/g, ' ')
    .replace(/,/g, '.');
}

export function normalizeChoiceLetters(value: string): string[] {
  const tokens = value
    .toUpperCase()
    .split(/[,;|/\s]+/)
    .map((t) => t.trim().replace(/[^A-H]/g, ''))
    .filter((t) => /^[A-H]$/.test(t));
  return Array.from(new Set(tokens)).sort();
}

/**
 * Deterministic auto-grader for objective questions (multiple_choice, multi_choice, true_false, fill_blank).
 * Essays return 0 autoScore and await manual teacher grading.
 */
export function calculateAutoScore(
  questions: Array<Pick<ExamQuestion, 'id' | 'type' | 'correctAnswer' | 'points'>>,
  answers: Record<string, string>,
): {
  autoScore: number;
  hasEssay: boolean;
  maxScore: number;
  breakdown: Record<string, { earned: number; max: number; isCorrect: boolean | null }>;
} {
  let autoScore = 0;
  let maxScore = 0;
  let hasEssay = false;
  const breakdown: Record<string, { earned: number; max: number; isCorrect: boolean | null }> = {};

  for (const q of questions) {
    const pts = Number(q.points) || 0;
    maxScore += pts;

    if (q.type === 'essay') {
      hasEssay = true;
      breakdown[q.id] = { earned: 0, max: pts, isCorrect: null };
      continue;
    }

    const studentAns = (answers[q.id] ?? '').trim();
    const expectedAns = (q.correctAnswer ?? '').trim();

    if (!studentAns || !expectedAns) {
      breakdown[q.id] = { earned: 0, max: pts, isCorrect: false };
      continue;
    }

    let earned = 0;
    let isCorrect = false;

    if (q.type === 'multiple_choice') {
      const sNorm = studentAns.toUpperCase().charAt(0);
      const eNorm = expectedAns.toUpperCase().charAt(0);
      isCorrect = sNorm === eNorm || normalizeAnswerComparison(studentAns) === normalizeAnswerComparison(expectedAns);
      earned = isCorrect ? pts : 0;
    } else if (q.type === 'multi_choice') {
      const sSet = normalizeChoiceLetters(studentAns);
      const eSet = normalizeChoiceLetters(expectedAns);
      isCorrect =
        eSet.length > 0 &&
        sSet.length === eSet.length &&
        eSet.every((letter, idx) => sSet[idx] === letter);
      earned = isCorrect ? pts : 0;
    } else if (q.type === 'true_false') {
      // Supports either single ("Đúng"/"Sai" or "T"/"F") OR multi-statement ("Đ,S,Đ,S")
      if (expectedAns.includes(',')) {
        const expectedParts = expectedAns.split(',').map((p) => p.trim().toUpperCase());
        const studentParts = studentAns.split(',').map((p) => p.trim().toUpperCase());
        let matches = 0;
        for (let i = 0; i < expectedParts.length; i++) {
          if (studentParts[i] && studentParts[i] === expectedParts[i]) {
            matches++;
          }
        }
        if (expectedParts.length === 4) {
          const ratio = matches === 4 ? 1 : matches === 3 ? 0.5 : matches === 2 ? 0.25 : matches === 1 ? 0.1 : 0;
          earned = Math.round(pts * ratio * 100) / 100;
          isCorrect = matches === 4;
        } else {
          earned = Math.round((pts * (matches / expectedParts.length)) * 100) / 100;
          isCorrect = matches === expectedParts.length;
        }
      } else {
        const mapTF = (val: string) => {
          const v = val.trim().toLowerCase();
          if (v === 'đúng' || v === 'true' || v === 'đ' || v === 't' || v === 'a') return 'T';
          if (v === 'sai' || v === 'false' || v === 's' || v === 'f' || v === 'b') return 'F';
          return v;
        };
        isCorrect = mapTF(studentAns) === mapTF(expectedAns);
        earned = isCorrect ? pts : 0;
      }
    } else if (q.type === 'fill_blank') {
      const accepted = expectedAns.split(/\||;/).map(normalizeAnswerComparison).filter(Boolean);
      const studentNorm = normalizeAnswerComparison(studentAns);
      isCorrect = accepted.includes(studentNorm);
      earned = isCorrect ? pts : 0;
    }

    autoScore = Math.round((autoScore + earned) * 100) / 100;
    breakdown[q.id] = { earned, max: pts, isCorrect };
  }

  return {
    autoScore,
    hasEssay,
    maxScore: Math.round(maxScore * 100) / 100,
    breakdown,
  };
}
