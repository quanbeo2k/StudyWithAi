import 'dotenv/config';
import express, { type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import multer from 'multer';
import mammoth from 'mammoth';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import { validateQuestionLatex } from './src/utils/latex.ts';
import type { ImportedQuestionDraft, QuestionType } from './src/types/study.ts';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const PORT = Number(process.env.PORT) || 3000;

// Initialize Firebase Admin solely for stateless ID token verification (no IAM required)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (!apiKey || apiKey === 'MY_GEMINI_API_KEY') {
    return null;
  }
  return new GoogleGenAI({
    apiKey,
    httpOptions: {
      headers: {
        'User-Agent': 'aistudio-build',
      },
    },
  });
}

interface AuthenticatedRequest extends Request {
  authUser?: DecodedIdToken;
}

async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
  try {
    const authHeader = req.headers.authorization || '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      res.status(401).json({ error: 'Thiếu mã xác thực phiên đăng nhập.' });
      return;
    }
    const decoded = await adminAuth.verifyIdToken(token);
    if (!decoded.email_verified) {
      res.status(403).json({ error: 'Tài khoản cần xác minh email trước khi sử dụng tính năng AI.' });
      return;
    }
    req.authUser = decoded;
    next();
  } catch (error) {
    console.error('Auth verification failed:', error);
    res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
  }
}

const upload = multer({
  storage: multer.memoryStorage(),
  limits: {
    fileSize: 15 * 1024 * 1024, // 15 MB
  },
});

function decodeHtmlEntities(text: string): string {
  return text
    .replace(/&nbsp;/g, ' ')
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

function stripTags(html: string): string {
  return decodeHtmlEntities(html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim());
}

/**
 * Converts Mammoth HTML output into clean plain text + Markdown tables so AI and UI
 * can preserve table structure without unsafe raw HTML injection.
 */
function convertDocxHtmlToStructuredText(html: string): string {
  let output = html;

  // Convert <table>...</table> into Markdown tables
  output = output.replace(/<table[\s\S]*?<\/table>/gi, (tableHtml) => {
    const rows: string[][] = [];
    const rowMatches = tableHtml.match(/<tr[\s\S]*?<\/tr>/gi) || [];
    for (const rowHtml of rowMatches) {
      const cells: string[] = [];
      const cellMatches = rowHtml.match(/<t[dh][\s\S]*?<\/t[dh]>/gi) || [];
      for (const cellHtml of cellMatches) {
        cells.push(stripTags(cellHtml).replace(/\|/g, '\\|'));
      }
      if (cells.length > 0) {
        rows.push(cells);
      }
    }
    if (rows.length === 0) return '';
    const colCount = Math.max(...rows.map((r) => r.length));
    const padRow = (r: string[]) => {
      const padded = [...r];
      while (padded.length < colCount) padded.push('');
      return `| ${padded.join(' | ')} |`;
    };
    const header = padRow(rows[0]);
    const separator = `| ${Array(colCount).fill('---').join(' | ')} |`;
    const body = rows.slice(1).map(padRow);
    return `\n\n${[header, separator, ...body].join('\n')}\n\n`;
  });

  // Convert block tags into newlines
  output = output
    .replace(/<\/(p|h1|h2|h3|h4|h5|h6|li|div|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return decodeHtmlEntities(output)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

function detectFileType(
  mimeType: string,
  fileName: string,
): 'docx' | 'pdf' | 'txt' | 'image' | null {
  const lower = fileName.toLowerCase();
  if (
    mimeType === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document' ||
    lower.endsWith('.docx')
  ) {
    return 'docx';
  }
  if (mimeType === 'application/pdf' || lower.endsWith('.pdf')) {
    return 'pdf';
  }
  if (mimeType.startsWith('text/') || lower.endsWith('.txt')) {
    return 'txt';
  }
  if (
    mimeType.startsWith('image/') ||
    lower.endsWith('.png') ||
    lower.endsWith('.jpg') ||
    lower.endsWith('.jpeg') ||
    lower.endsWith('.webp')
  ) {
    return 'image';
  }
  return null;
}

function normalizeQuestionType(raw: string): QuestionType {
  const val = (raw || '').toLowerCase().trim();
  if (val === 'true_false' || val === 'dung_sai') return 'true_false';
  if (val === 'fill_blank' || val === 'dien_khuyet') return 'fill_blank';
  if (val === 'essay' || val === 'tu_luan') return 'essay';
  return 'multiple_choice';
}

async function startServer() {
  const app = express();
  app.set('trust proxy', 1);
  app.use(express.json({ limit: '4mb' }));

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true });
  });

  // 1. Validate & normalize LaTeX syntax using KaTeX
  app.post('/api/ai/validate-latex', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const { content = '', options = [], correctAnswer = '', explanation = '' } = req.body || {};
    const result = validateQuestionLatex({
      content: String(content),
      options: Array.isArray(options) ? options.map(String) : [],
      correctAnswer: String(correctAnswer),
      explanation: String(explanation),
    });
    res.json(result);
  });

  // 2. AI Document Importer (DOCX, PDF, TXT, Image -> Structured Questions + KaTeX Validation)
  app.post(
    '/api/ai/import-exam',
    requireAuth,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const ai = getGeminiClient();
        if (!ai) {
          res.status(503).json({
            error: 'Chưa cấu hình GEMINI_API_KEY trong bảng Secrets của AI Studio.',
          });
          return;
        }

        let originalText = '';
        let fileName = 'de-thi-nhap-tay.txt';
        let fileType: 'docx' | 'pdf' | 'txt' | 'image' = 'txt';
        let multimodalPart: { inlineData: { mimeType: string; data: string } } | null = null;

        if (req.file) {
          fileName = req.file.originalname || 'tai-lieu';
          const detected = detectFileType(req.file.mimetype, fileName);
          if (!detected) {
            res.status(400).json({
              error: 'Định dạng tệp chưa được hỗ trợ. Vui lòng tải lên DOCX, PDF, TXT hoặc Ảnh (PNG/JPG/WEBP).',
            });
            return;
          }
          fileType = detected;

          if (fileType === 'docx') {
            const htmlRes = await mammoth.convertToHtml({ buffer: req.file.buffer });
            const structuredText = convertDocxHtmlToStructuredText(htmlRes.value);
            if (structuredText.trim()) {
              originalText = structuredText;
            } else {
              const rawRes = await mammoth.extractRawText({ buffer: req.file.buffer });
              originalText = rawRes.value.trim();
            }
          } else if (fileType === 'txt') {
            originalText = req.file.buffer.toString('utf8').trim();
          } else {
            // PDF or Image -> multimodal Gemini extraction
            const resolvedMime =
              fileType === 'pdf'
                ? 'application/pdf'
                : req.file.mimetype.startsWith('image/')
                  ? req.file.mimetype
                  : 'image/png';
            multimodalPart = {
              inlineData: {
                mimeType: resolvedMime,
                data: req.file.buffer.toString('base64'),
              },
            };
          }
        } else if (typeof req.body?.rawText === 'string' && req.body.rawText.trim()) {
          originalText = req.body.rawText.trim();
          fileName = typeof req.body.fileName === 'string' && req.body.fileName.trim()
            ? req.body.fileName.trim()
            : 'van-ban-dan-truc-tiep.txt';
          fileType = 'txt';
        } else {
          res.status(400).json({ error: 'Vui lòng chọn tệp tài liệu hoặc dán nội dung đề thi.' });
          return;
        }

        if (!multimodalPart && !originalText) {
          res.status(400).json({ error: 'Tài liệu không có nội dung văn bản để phân tích.' });
          return;
        }

        const systemInstruction = [
          'Bạn là chuyên gia số hóa đề thi Việt Nam và chuẩn hóa công thức toán/lý/hóa sang KaTeX LaTeX.',
          'Nhiệm vụ: Phân tích tài liệu đề thi (tiếng Việt hoặc song ngữ), trích xuất chính xác tất cả câu hỏi, đáp án, bảng biểu và công thức toán học.',
          'Quy tắc định dạng bắt buộc:',
          '1. Công thức nội dòng bọc bằng $...$, công thức khối bọc bằng $$...$$. Dùng chuẩn KaTeX (ví dụ \\frac{a}{b}, \\sqrt{x}, \\int_a^b, \\sum, \\vec{a}, \\widehat{ABC}). Không dùng \\[...\\] hay \\(...\\).',
          '2. Nếu tài liệu có bảng số liệu, chuyển bảng thành Markdown table chuẩn (| Cột 1 | Cột 2 |).',
          '3. Phân loại từng câu vào đúng 1 trong 4 loại: multiple_choice, true_false, fill_blank, essay.',
          '4. Với multiple_choice: tách mảng options gồm các phương án (ví dụ ["A. ...", "B. ...", "C. ...", "D. ..."]), correctAnswer ghi chữ cái đáp án đúng ("A", "B", "C", hoặc "D", nếu đề không có đáp án để chuỗi rỗng "").',
          '5. Với true_false: nếu là dạng 4 ý Đúng/Sai (a, b, c, d), đưa 4 ý vào options và correctAnswer dạng "Đ,S,Đ,S" (hoặc để "" nếu chưa có); nếu là 1 nhận định Đúng/Sai, options là ["Đúng", "Sai"] và correctAnswer là "Đúng" hoặc "Sai".',
          '6. Với fill_blank: options để [], correctAnswer là đáp án ngắn (nếu nhiều đáp án tương đương ngăn cách bằng |).',
          '7. Với essay: options để [], correctAnswer ghi hướng dẫn chấm hoặc đáp án mẫu nếu có.',
          '8. Với PDF hoặc Ảnh, trường originalTranscription phải chép lại nguyên văn trung thực toàn bộ nội dung gốc nhìn thấy trong tài liệu (kể cả tiêu đề, bảng biểu).',
        ].join('\n');

        const promptText = multimodalPart
          ? 'Hãy đọc toàn bộ đề thi trong tệp đính kèm, trích xuất nguyên văn nội dung gốc vào originalTranscription và phân tách từng câu hỏi đã chuẩn hóa công thức KaTeX.'
          : `Hãy phân tích nội dung đề thi dưới đây và phân tách thành danh sách câu hỏi có cấu trúc chuẩn hóa KaTeX:\n\n${originalText.slice(0, 60000)}`;

        const contents = multimodalPart
          ? { parts: [multimodalPart, { text: promptText }] }
          : promptText;

        const response = await ai.models.generateContent({
          model: 'gemini-4-hydrogen',
          contents,
          config: {
            systemInstruction,
            thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
            responseMimeType: 'application/json',
            responseSchema: {
              type: Type.OBJECT,
              properties: {
                detectedTitle: {
                  type: Type.STRING,
                  description: 'Tiêu đề đề thi phát hiện được từ tài liệu.',
                },
                detectedSubject: {
                  type: Type.STRING,
                  description: 'Môn học phù hợp nhất (ví dụ: Toán học, Vật lí, Hóa học, Ngữ văn, Tiếng Anh).',
                },
                originalTranscription: {
                  type: Type.STRING,
                  description: 'Bản chép nguyên văn nội dung tài liệu gốc (dành cho PDF/Ảnh).',
                },
                questions: {
                  type: Type.ARRAY,
                  items: {
                    type: Type.OBJECT,
                    properties: {
                      orderIndex: { type: Type.INTEGER },
                      type: {
                        type: Type.STRING,
                        description: 'One of: multiple_choice, true_false, fill_blank, essay',
                      },
                      rawText: {
                        type: Type.STRING,
                        description: 'Đoạn văn bản gốc của câu hỏi trước khi chuẩn hóa.',
                      },
                      content: {
                        type: Type.STRING,
                        description: 'Nội dung câu hỏi đã chuẩn hóa LaTeX KaTeX và bảng Markdown.',
                      },
                      options: {
                        type: Type.ARRAY,
                        items: { type: Type.STRING },
                      },
                      correctAnswer: { type: Type.STRING },
                      explanation: { type: Type.STRING },
                      points: { type: Type.NUMBER },
                    },
                    required: ['orderIndex', 'type', 'rawText', 'content', 'options', 'correctAnswer', 'explanation', 'points'],
                  },
                },
              },
              required: ['detectedTitle', 'detectedSubject', 'originalTranscription', 'questions'],
            },
          },
        });

        const parsed = JSON.parse(response.text || '{}') as {
          detectedTitle?: string;
          detectedSubject?: string;
          originalTranscription?: string;
          questions?: Array<{
            orderIndex?: number;
            type?: string;
            rawText?: string;
            content?: string;
            options?: string[];
            correctAnswer?: string;
            explanation?: string;
            points?: number;
          }>;
        };

        const resolvedOriginalText = originalText || (parsed.originalTranscription || '').trim();
        const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];

        let warningCount = 0;
        let errorCount = 0;

        const validatedQuestions: ImportedQuestionDraft[] = rawQuestions.map((q, idx) => {
          const qType = normalizeQuestionType(q.type || 'multiple_choice');
          const validation = validateQuestionLatex({
            content: q.content || '',
            options: Array.isArray(q.options) ? q.options : [],
            correctAnswer: q.correctAnswer || '',
            explanation: q.explanation || '',
          });

          const warnings: string[] = validation.issues.map(
            (issue) => `[${issue.severity === 'error' ? 'Lỗi KaTeX' : 'Cảnh báo'}] ${issue.field}: ${issue.message}`,
          );

          if (qType === 'multiple_choice' && validation.normalizedOptions.length < 2) {
            warnings.push('[Cảnh báo] Câu trắc nghiệm có ít hơn 2 phương án lựa chọn.');
          }
          if (qType !== 'essay' && !validation.normalizedCorrectAnswer.trim()) {
            warnings.push('[Cảnh báo] Chưa xác định được đáp án đúng từ tài liệu gốc.');
          }

          for (const issue of validation.issues) {
            if (issue.severity === 'error') errorCount++;
            else warningCount++;
          }
          if (qType === 'multiple_choice' && validation.normalizedOptions.length < 2) warningCount++;
          if (qType !== 'essay' && !validation.normalizedCorrectAnswer.trim()) warningCount++;

          return {
            id: `imp_${Date.now()}_${idx + 1}`,
            orderIndex: typeof q.orderIndex === 'number' ? q.orderIndex : idx + 1,
            type: qType,
            rawText: (q.rawText || q.content || '').slice(0, 8000),
            content: validation.normalizedContent || q.content || `Câu ${idx + 1}`,
            options: validation.normalizedOptions,
            correctAnswer: validation.normalizedCorrectAnswer,
            explanation: validation.normalizedExplanation,
            points: typeof q.points === 'number' && q.points > 0 ? q.points : 1,
            warnings,
            latexValid: validation.latexValid,
          };
        });

        res.json({
          fileName,
          fileType,
          originalText: resolvedOriginalText,
          detectedTitle: (parsed.detectedTitle || fileName.replace(/\.[^.]+$/, '')).slice(0, 160),
          detectedSubject: (parsed.detectedSubject || 'Toán học').slice(0, 80),
          questions: validatedQuestions,
          warningCount,
          errorCount,
        });
      } catch (error) {
        console.error('AI import error:', error);
        const msg = error instanceof Error ? error.message : 'Lỗi phân tích tài liệu bằng AI.';
        res.status(500).json({ error: msg });
      }
    },
  );

  // 3. AI Essay Grading Suggestion
  app.post('/api/ai/grade-essay', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Chưa cấu hình GEMINI_API_KEY trong bảng Secrets của AI Studio.',
        });
        return;
      }

      const {
        questionContent = '',
        rubricOrAnswer = '',
        maxPoints = 1,
        studentAnswer = '',
        subject = 'Tổng hợp',
      } = req.body || {};

      if (!String(questionContent).trim()) {
        res.status(400).json({ error: 'Thiếu nội dung câu hỏi để chấm điểm.' });
        return;
      }

      const maxPts = Math.max(0.25, Math.min(100, Number(maxPoints) || 1));

      const response = await ai.models.generateContent({
        model: 'gemini-4-hydrogen',
        contents: [
          `Môn học: ${subject}`,
          `Thang điểm tối đa: ${maxPts}`,
          `Đề bài:\n${questionContent}`,
          `Đáp án / Hướng dẫn chấm của giáo viên:\n${rubricOrAnswer || '(Chưa cung cấp hướng dẫn cụ thể — chấm theo chuẩn kiến thức phổ thông)'}`,
          `Bài làm của học sinh:\n${studentAnswer || '(Học sinh bỏ trống)'}`,
        ].join('\n\n'),
        config: {
          systemInstruction:
            'Bạn là trợ lý chấm bài tự luận cho giáo viên Việt Nam. Đánh giá công tâm, chỉ rõ điểm mạnh, lỗi sai hoặc thiếu sót, và đề xuất điểm số nằm trong khoảng 0 đến thang điểm tối đa. Nếu có công thức toán học, dùng ký hiệu KaTeX $...$ hoặc $$...$$.',
          thinkingConfig: { thinkingLevel: ThinkingLevel.LOW },
          responseMimeType: 'application/json',
          responseSchema: {
            type: Type.OBJECT,
            properties: {
              suggestedScore: { type: Type.NUMBER },
              feedback: { type: Type.STRING },
              strengths: { type: Type.ARRAY, items: { type: Type.STRING } },
              improvements: { type: Type.ARRAY, items: { type: Type.STRING } },
            },
            required: ['suggestedScore', 'feedback', 'strengths', 'improvements'],
          },
        },
      });

      const parsed = JSON.parse(response.text || '{}') as {
        suggestedScore?: number;
        feedback?: string;
        strengths?: string[];
        improvements?: string[];
      };

      const rawScore = Number(parsed.suggestedScore) || 0;
      const clampedScore = Math.round(Math.max(0, Math.min(maxPts, rawScore)) * 100) / 100;

      res.json({
        suggestedScore: clampedScore,
        feedback: parsed.feedback || 'Chưa có nhận xét chi tiết.',
        strengths: Array.isArray(parsed.strengths) ? parsed.strengths : [],
        improvements: Array.isArray(parsed.improvements) ? parsed.improvements : [],
      });
    } catch (error) {
      console.error('AI grade essay error:', error);
      res.status(500).json({
        error: error instanceof Error ? error.message : 'Lỗi khi gọi AI gợi ý chấm bài.',
      });
    }
  });

  // 4. AI Study Assistant Tutor Chat (Streaming SSE)
  app.post('/api/ai/tutor', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    try {
      const ai = getGeminiClient();
      if (!ai) {
        res.status(503).json({
          error: 'Chưa cấu hình GEMINI_API_KEY trong bảng Secrets của AI Studio.',
        });
        return;
      }

      const {
        history = [],
        message = '',
        subject = 'Tổng hợp',
        examContext = '',
      } = req.body || {};

      if (!String(message).trim()) {
        res.status(400).json({ error: 'Vui lòng nhập câu hỏi cho gia sư AI.' });
        return;
      }

      const historyLines = Array.isArray(history)
        ? history
            .slice(-10)
            .map((m: { sender?: string; content?: string }) =>
              `${m.sender === 'user' ? 'Học sinh' : 'Gia sư'}: ${String(m.content || '').slice(0, 2000)}`,
            )
            .join('\n')
        : '';

      const prompt = [
        examContext ? `Ngữ cảnh bài thi / câu hỏi đang xem:\n${String(examContext).slice(0, 4000)}\n` : '',
        historyLines ? `Lịch sử trò chuyện gần đây:\n${historyLines}\n` : '',
        `Câu hỏi hiện tại của học sinh (${subject}):\n${String(message).slice(0, 4000)}`,
      ]
        .filter(Boolean)
        .join('\n');

      res.setHeader('Content-Type', 'text/event-stream; charset=utf-8');
      res.setHeader('Cache-Control', 'no-cache, no-transform');
      res.setHeader('Connection', 'keep-alive');

      const stream = await ai.models.generateContentStream({
        model: 'gemini-4-hydrogen',
        contents: prompt,
        config: {
          systemInstruction:
            'Bạn là Gia sư AI StudyAI thân thiện, sư phạm, chuyên giảng dạy chương trình giáo dục phổ thông Việt Nam. Hãy giải thích rõ ràng từng bước bằng tiếng Việt dễ hiểu, khuyến khích tư duy của người học. Khi viết công thức toán, lý, hóa bắt buộc dùng cú pháp KaTeX hợp lệ ($...$ cho nội dòng và $$...$$ cho khối độc lập). Không dùng ký hiệu \\[...\\] hay \\(...\\).',
        },
      });

      for await (const chunk of stream) {
        const text = chunk.text;
        if (text) {
          res.write(`data: ${JSON.stringify({ text })}\n\n`);
        }
      }
      res.write('data: [DONE]\n\n');
      res.end();
    } catch (error) {
      console.error('AI tutor error:', error);
      const errMsg = error instanceof Error ? error.message : 'Lỗi kết nối Gia sư AI.';
      if (!res.headersSent) {
        res.status(500).json({ error: errMsg });
      } else {
        res.write(`data: ${JSON.stringify({ error: errMsg })}\n\n`);
        res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  });

  // Vite dev middleware or static dist serving
  if (process.env.NODE_ENV !== 'production') {
    const { createServer: createViteServer } = await import('vite');
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(__dirname, 'dist');
    if (fs.existsSync(distDir)) {
      app.use(express.static(distDir));
      app.get('*', (req, res, next) => {
        if (req.path.startsWith('/api/')) {
          next();
          return;
        }
        res.sendFile(path.join(distDir, 'index.html'));
      });
    }
  }

  app.listen(PORT, '0.0.0.0', () => {
    console.log(`StudyAI server running at http://0.0.0.0:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start StudyAI server:', err);
  process.exit(1);
});
