import dotenv from 'dotenv';
import express, { type Express, type NextFunction, type Request, type Response } from 'express';
import fs from 'fs';
import os from 'os';
import path from 'path';
import { execFile } from 'child_process';
import { promisify } from 'util';
import { fileURLToPath } from 'url';
import multer from 'multer';
import mammoth from 'mammoth';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import { getApp, getApps, initializeApp } from 'firebase-admin/app';
import { getAuth, type DecodedIdToken } from 'firebase-admin/auth';
import firebaseConfig from './firebase-applet-config.json' with { type: 'json' };
import { calculateAutoScore, validateQuestionLatex } from './src/utils/latex.ts';
import { evaluateImportedQuestions, normalizeImportedType } from './src/utils/examImport.ts';
import type { ExamAnswerKeyEntry, ImportedQuestionDraft } from './src/types/study.ts';

const execFileAsync = promisify(execFile);

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

dotenv.config({ path: path.resolve(__dirname, '.env') });

const PORT = Number(process.env.PORT) || 3000;
const AI_IMPORT_TIMEOUT_MS = Number(process.env.AI_IMPORT_TIMEOUT_MS) || 90_000;
const AI_RATE_LIMIT_MAX = Number(process.env.AI_RATE_LIMIT_MAX) || 15;
const AI_RATE_LIMIT_WINDOW_MS = 15 * 60 * 1000;
const BOOTSTRAPPED_ADMIN_EMAIL = 'nghedeptrai837@gmail.com';
const SUBMIT_LATE_GRACE_MS = 120_000; // 2 minutes network grace after timer expires

// Initialize Firebase Admin solely for stateless ID token verification (no IAM required)
const adminApp = getApps().length
  ? getApp()
  : initializeApp({ projectId: firebaseConfig.projectId });
const adminAuth = getAuth(adminApp);

const FIRESTORE_REST_BASE = `https://firestore.googleapis.com/v1/projects/${firebaseConfig.projectId}/databases/${firebaseConfig.firestoreDatabaseId}/documents`;

export interface FirestoreDocResult {
  ok: boolean;
  status: number;
  data?: Record<string, unknown>;
}

export type VerifyTokenFn = (token: string) => Promise<DecodedIdToken>;
export type FirestoreGetFn = (docPath: string, idToken: string) => Promise<FirestoreDocResult>;

export interface StudyAiServerOptions {
  dataDir?: string;
  uploadsDir?: string;
  verifyTokenFn?: VerifyTokenFn;
  firestoreGetFn?: FirestoreGetFn;
}

interface AuthenticatedRequest extends Request {
  authUser?: DecodedIdToken;
  authToken?: string;
}

function getGeminiClient(): GoogleGenAI | null {
  const apiKey = process.env.GEMINI_API_KEY?.trim();
  if (
    !apiKey ||
    apiKey === 'MY_GEMINI_API_KEY' ||
    apiKey === 'your_gemini_api_key_here'
  ) {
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

function decodeFirestoreValue(val: unknown): unknown {
  if (!val || typeof val !== 'object') return undefined;
  const v = val as Record<string, unknown>;
  if ('stringValue' in v) return String(v.stringValue ?? '');
  if ('booleanValue' in v) return Boolean(v.booleanValue);
  if ('integerValue' in v) return Number(v.integerValue);
  if ('doubleValue' in v) return Number(v.doubleValue);
  if ('timestampValue' in v) return String(v.timestampValue ?? '');
  if ('nullValue' in v) return null;
  if ('arrayValue' in v) {
    const arr = (v.arrayValue as { values?: unknown[] })?.values;
    return Array.isArray(arr) ? arr.map(decodeFirestoreValue) : [];
  }
  if ('mapValue' in v) {
    const fields = (v.mapValue as { fields?: Record<string, unknown> })?.fields;
    return fields ? decodeFirestoreFields(fields) : {};
  }
  return undefined;
}

function decodeFirestoreFields(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const [k, v] of Object.entries(fields)) {
    out[k] = decodeFirestoreValue(v);
  }
  return out;
}

async function fetchFirestoreDocAsUser(docPath: string, idToken: string): Promise<FirestoreDocResult> {
  try {
    const safePath = docPath
      .split('/')
      .map((seg) => encodeURIComponent(seg))
      .join('/');
    const res = await fetch(`${FIRESTORE_REST_BASE}/${safePath}`, {
      headers: { Authorization: `Bearer ${idToken}` },
    });
    if (!res.ok) {
      return { ok: false, status: res.status };
    }
    const json = (await res.json()) as { fields?: Record<string, unknown> };
    return {
      ok: true,
      status: 200,
      data: json.fields ? decodeFirestoreFields(json.fields) : {},
    };
  } catch {
    return { ok: false, status: 503 };
  }
}

function isSafeIdParam(id: string): boolean {
  return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,128}$/.test(id);
}

// Persistent JSON helpers (atomic write) for server-side exam vault, timer sessions, and graded results
function readJsonStore<T>(filePath: string, fallback: T): T {
  try {
    if (!fs.existsSync(filePath)) return fallback;
    const raw = fs.readFileSync(filePath, 'utf8');
    if (!raw.trim()) return fallback;
    return JSON.parse(raw) as T;
  } catch {
    return fallback;
  }
}

function writeJsonStore<T>(filePath: string, data: T): void {
  const tmpPath = `${filePath}.${process.pid}.${Date.now()}.${Math.random().toString(36).slice(2, 6)}.tmp`;
  fs.writeFileSync(tmpPath, JSON.stringify(data, null, 2), 'utf8');
  fs.renameSync(tmpPath, filePath);
}

interface StoredExamVault {
  examId: string;
  teacherId: string;
  durationMinutes: number;
  allowReview: boolean;
  startAt?: string;
  endAt?: string;
  maxAttempts?: number;
  answerKeys: ExamAnswerKeyEntry[];
  updatedAtMs: number;
}

interface StoredExamSession {
  examId: string;
  studentId: string;
  attemptNumber: number;
  startedAtMs: number;
  expiresAtMs: number;
  status: 'in_progress' | 'submitted';
}

interface StoredExamResult {
  examId: string;
  studentId: string;
  attemptNumber: number;
  autoScore: number;
  hasEssay: boolean;
  maxScore: number;
  submittedAtMs: number;
  lateSeconds: number;
  answers: Record<string, string>;
}

const FORBIDDEN_UPLOAD_EXTENSIONS = new Set([
  '.exe', '.bat', '.cmd', '.com', '.msi', '.ps1', '.vbs', '.vbe',
  '.js', '.mjs', '.cjs', '.ts', '.sh', '.php', '.py', '.rb', '.pl',
  '.dll', '.scr', '.pif', '.html', '.htm', '.svg', '.xml', '.jar',
]);

function detectFileType(
  mimeType: string,
  fileName: string,
): 'docx' | 'doc' | 'pdf' | 'txt' | 'image' | null {
  const lower = (fileName || '').toLowerCase().trim();
  const ext = path.extname(lower);
  if (FORBIDDEN_UPLOAD_EXTENSIONS.has(ext)) {
    return null;
  }

  const mime = (mimeType || '').toLowerCase();
  if (
    ext === '.docx' ||
    mime === 'application/vnd.openxmlformats-officedocument.wordprocessingml.document'
  ) {
    return ext === '.docx' || !ext ? 'docx' : null;
  }
  if (ext === '.doc' || mime === 'application/msword') {
    return ext === '.doc' || !ext ? 'doc' : null;
  }
  if (ext === '.pdf' || mime === 'application/pdf') {
    return ext === '.pdf' || !ext ? 'pdf' : null;
  }
  if (ext === '.txt') {
    if (!mime || mime === 'text/plain' || mime === 'application/octet-stream') {
      return 'txt';
    }
    return null;
  }
  if (['.png', '.jpg', '.jpeg', '.webp'].includes(ext)) {
    if (
      !mime ||
      mime === 'image/png' ||
      mime === 'image/jpeg' ||
      mime === 'image/jpg' ||
      mime === 'image/webp' ||
      mime === 'application/octet-stream'
    ) {
      return 'image';
    }
    return null;
  }
  return null;
}

function validateMagicBytes(
  fileType: 'docx' | 'doc' | 'pdf' | 'txt' | 'image',
  fileName: string,
  buffer: Buffer,
): boolean {
  if (!buffer || buffer.length === 0) return false;
  const ext = path.extname((fileName || '').toLowerCase());

  if (fileType === 'pdf') {
    return buffer.subarray(0, 5).toString('ascii') === '%PDF-';
  }
  if (fileType === 'docx') {
    return buffer.length >= 4 && buffer[0] === 0x50 && buffer[1] === 0x4b && buffer[2] === 0x03 && buffer[3] === 0x04;
  }
  if (fileType === 'doc') {
    // Legacy OLE2 Compound Document D0 CF 11 E0 A1 B1 1A E1 (or RTF {\rtf)
    const isOle =
      buffer.length >= 8 &&
      buffer[0] === 0xd0 &&
      buffer[1] === 0xcf &&
      buffer[2] === 0x11 &&
      buffer[3] === 0xe0;
    const isRtf = buffer.subarray(0, 5).toString('ascii') === '{\\rtf';
    return isOle || isRtf;
  }
  if (fileType === 'image') {
    if (ext === '.png') {
      return buffer.length >= 4 && buffer[0] === 0x89 && buffer[1] === 0x50 && buffer[2] === 0x4e && buffer[3] === 0x47;
    }
    if (ext === '.jpg' || ext === '.jpeg') {
      return buffer.length >= 3 && buffer[0] === 0xff && buffer[1] === 0xd8 && buffer[2] === 0xff;
    }
    if (ext === '.webp') {
      return (
        buffer.length >= 12 &&
        buffer.subarray(0, 4).toString('ascii') === 'RIFF' &&
        buffer.subarray(8, 12).toString('ascii') === 'WEBP'
      );
    }
    return false;
  }
  if (fileType === 'txt') {
    return !buffer.includes(0);
  }
  return false;
}

function extensionFromImageMime(mimeType: string): string | null {
  const lower = (mimeType || '').toLowerCase();
  if (lower.includes('png')) return 'png';
  if (lower.includes('jpeg') || lower.includes('jpg')) return 'jpg';
  if (lower.includes('webp')) return 'webp';
  if (lower.includes('gif')) return 'gif';
  return null;
}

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
 * Converts Mammoth HTML output into clean plain text, Markdown tables, superscripts/subscripts,
 * and preserved [IMAGE:/uploads/exam-images/...] anchors.
 */
function convertDocxHtmlToStructuredText(html: string): string {
  let output = html;

  output = output.replace(/<img\b[^>]*\bsrc=["']([^"']+)["'][^>]*>/gi, (_m, src: string) => {
    const cleanSrc = src.trim();
    if (cleanSrc.startsWith('/uploads/exam-images/')) {
      return `\n[IMAGE:${cleanSrc}]\n`;
    }
    return '';
  });

  output = output
    .replace(/<sup\b[^>]*>([\s\S]*?)<\/sup>/gi, (_m, inner: string) => {
      const cleaned = stripTags(inner);
      return cleaned ? `^{${cleaned}}` : '';
    })
    .replace(/<sub\b[^>]*>([\s\S]*?)<\/sub>/gi, (_m, inner: string) => {
      const cleaned = stripTags(inner);
      return cleaned ? `_{${cleaned}}` : '';
    });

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

  output = output
    .replace(/<\/(p|h1|h2|h3|h4|h5|h6|li|div|br)>/gi, '\n')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<[^>]+>/g, '');

  return decodeHtmlEntities(output)
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

async function convertLegacyDocToDocxBuffer(buffer: Buffer): Promise<Buffer> {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'studyai-doc-'));
  const inputPath = path.join(tmpDir, 'input.doc');
  const outputPath = path.join(tmpDir, 'input.docx');
  try {
    fs.writeFileSync(inputPath, buffer);
    const candidates =
      process.platform === 'win32'
        ? [
            'soffice',
            'C:\\Program Files\\LibreOffice\\program\\soffice.exe',
            'C:\\Program Files (x86)\\LibreOffice\\program\\soffice.exe',
          ]
        : ['soffice', 'libreoffice'];

    let converted = false;
    for (const cmd of candidates) {
      try {
        await execFileAsync(
          cmd,
          ['--headless', '--convert-to', 'docx', '--outdir', tmpDir, inputPath],
          { timeout: 25_000 },
        );
        if (fs.existsSync(outputPath)) {
          converted = true;
          break;
        }
      } catch {
        // try next executable candidate
      }
    }
    if (!converted || !fs.existsSync(outputPath)) {
      throw new Error('LIBREOFFICE_NOT_AVAILABLE');
    }
    return fs.readFileSync(outputPath);
  } finally {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch {
      // ignore temp cleanup failure
    }
  }
}

async function withTimeout<T>(promise: Promise<T>, ms: number, timeoutMessage: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      promise,
      new Promise<T>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(timeoutMessage)), ms);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

export function createStudyAiApp(options: StudyAiServerOptions = {}): Express {
  const uploadsRoot = path.resolve(options.uploadsDir || path.join(__dirname, 'uploads'));
  const examImagesDir = path.join(uploadsRoot, 'exam-images');
  const dataDir = path.resolve(options.dataDir || path.join(__dirname, 'data'));
  const vaultFile = path.join(dataDir, 'exam-vault.json');
  const sessionsFile = path.join(dataDir, 'exam-sessions.json');
  const resultsFile = path.join(dataDir, 'exam-results.json');

  fs.mkdirSync(examImagesDir, { recursive: true });
  fs.mkdirSync(dataDir, { recursive: true });

  const verifyTokenFn: VerifyTokenFn =
    options.verifyTokenFn || ((token: string) => adminAuth.verifyIdToken(token));
  const firestoreGetFn: FirestoreGetFn = options.firestoreGetFn || fetchFirestoreDocAsUser;

  const importRateMap = new Map<string, number[]>();
  const sessionLocks = new Map<string, Promise<void>>();

  async function withSessionLock<T>(key: string, task: () => Promise<T>): Promise<T> {
    const prev = sessionLocks.get(key) || Promise.resolve();
    let release!: () => void;
    const nextLock = new Promise<void>((resolve) => {
      release = resolve;
    });
    const chained = prev.then(() => nextLock);
    sessionLocks.set(key, chained);
    await prev;
    try {
      return await task();
    } finally {
      release();
      if (sessionLocks.get(key) === chained) {
        sessionLocks.delete(key);
      }
    }
  }

  function checkAiImportRateLimit(uid: string): { allowed: boolean; retryAfterSec: number } {
    const now = Date.now();
    const windowStart = now - AI_RATE_LIMIT_WINDOW_MS;
    const recent = (importRateMap.get(uid) || []).filter((ts) => ts > windowStart);
    if (recent.length >= AI_RATE_LIMIT_MAX) {
      const oldest = recent[0];
      const retryAfterSec = Math.max(1, Math.ceil((oldest + AI_RATE_LIMIT_WINDOW_MS - now) / 1000));
      importRateMap.set(uid, recent);
      return { allowed: false, retryAfterSec };
    }
    recent.push(now);
    importRateMap.set(uid, recent);
    return { allowed: true, retryAfterSec: 0 };
  }

  async function requireAuth(req: AuthenticatedRequest, res: Response, next: NextFunction) {
    try {
      const authHeader = req.headers.authorization || '';
      const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
      if (!token) {
        res.status(401).json({ error: 'Thiếu mã xác thực phiên đăng nhập.' });
        return;
      }
      const decoded = await verifyTokenFn(token);
      if (!decoded.email_verified) {
        res.status(403).json({ error: 'Tài khoản cần xác minh email trước khi sử dụng hệ thống.' });
        return;
      }
      req.authUser = decoded;
      req.authToken = token;
      next();
    } catch {
      res.status(401).json({ error: 'Phiên đăng nhập không hợp lệ hoặc đã hết hạn.' });
    }
  }

  async function verifyCallerRole(
    uid: string,
    email: string | undefined,
    idToken: string,
  ): Promise<{ ok: true; role: 'admin' | 'teacher' | 'student' } | { ok: false; status: number; error: string }> {
    const userRes = await firestoreGetFn(`users/${uid}`, idToken);
    if (!userRes.ok || !userRes.data) {
      return {
        ok: false,
        status: userRes.status === 404 ? 403 : userRes.status || 403,
        error: 'Không tìm thấy hồ sơ tài khoản hợp lệ trên hệ thống.',
      };
    }

    if (userRes.data.isActive === false) {
      return { ok: false, status: 403, error: 'Tài khoản của bạn đang bị tạm khóa.' };
    }

    const isBootAdmin = (email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
    const rawRole = String(userRes.data.role || 'student');
    if (isBootAdmin || rawRole === 'admin') {
      if (!isBootAdmin && rawRole === 'admin') {
        const adminAllowRes = await firestoreGetFn(`admins/${uid}`, idToken);
        if (!adminAllowRes.ok) {
          return { ok: false, status: 403, error: 'Tài khoản chưa có quyền quản trị hợp lệ.' };
        }
      }
      return { ok: true, role: 'admin' };
    }
    if (rawRole === 'teacher') {
      return { ok: true, role: 'teacher' };
    }
    return { ok: true, role: 'student' };
  }

  async function verifyTeacherOrAdminForExam(
    examId: string,
    uid: string,
    email: string | undefined,
    idToken: string,
  ): Promise<
    | { ok: true; role: 'admin' | 'teacher'; examData: Record<string, unknown> }
    | { ok: false; status: number; error: string }
  > {
    const roleCheck = await verifyCallerRole(uid, email, idToken);
    if (!roleCheck.ok) return roleCheck;
    if (roleCheck.role === 'student') {
      return {
        ok: false,
        status: 403,
        error: 'Học sinh không có quyền truy cập hoặc thay đổi khóa đáp án đề thi.',
      };
    }

    const examRes = await firestoreGetFn(`exams/${examId}`, idToken);
    if (!examRes.ok || !examRes.data) {
      return {
        ok: false,
        status: examRes.status === 404 ? 404 : 403,
        error:
          examRes.status === 404
            ? 'Không tìm thấy đề thi trên Firestore.'
            : 'Bạn không có quyền quản lý đề thi này.',
      };
    }

    const examTeacherId = String(examRes.data.teacherId || '');
    if (roleCheck.role !== 'admin' && examTeacherId !== uid) {
      return {
        ok: false,
        status: 403,
        error: 'Bạn chỉ được phép quản lý đáp án các đề thi do mình phụ trách.',
      };
    }

    // Extra defense-in-depth: confirm Firestore rules grant caller access to answerKeys/main (403 -> deny)
    const akRes = await firestoreGetFn(`exams/${examId}/answerKeys/main`, idToken);
    if (akRes.status === 403) {
      return {
        ok: false,
        status: 403,
        error: 'Firestore từ chối quyền truy cập khóa đáp án của đề thi này.',
      };
    }

    return { ok: true, role: roleCheck.role, examData: examRes.data };
  }

  const upload = multer({
    storage: multer.memoryStorage(),
    limits: {
      fileSize: 15 * 1024 * 1024, // 15 MB
      files: 1,
    },
    fileFilter: (_req, file, cb) => {
      const detected = detectFileType(file.mimetype, file.originalname);
      if (!detected) {
        cb(new multer.MulterError('LIMIT_UNEXPECTED_FILE', 'file'));
        return;
      }
      cb(null, true);
    },
  });

  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', 1);

  // Baseline HTTP security headers (iframe-safe)
  app.use((_req, res, next) => {
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'same-origin');
    res.setHeader('Permissions-Policy', 'camera=(), microphone=(), geolocation=()');
    next();
  });

  // Explicitly deny sensitive internal directories, dotfiles, and source files over HTTP
  app.use((req, res, next) => {
    const cleanPath = req.path.toLowerCase();
    const hasHiddenSegment = cleanPath
      .split('/')
      .some((seg) => seg.startsWith('.') && seg !== '.well-known');

    if (
      hasHiddenSegment ||
      cleanPath === '/data' ||
      cleanPath.startsWith('/data/') ||
      cleanPath === '/backups' ||
      cleanPath.startsWith('/backups/') ||
      cleanPath === '/server.ts' ||
      cleanPath === '/package.json' ||
      cleanPath === '/bun.lock' ||
      cleanPath.endsWith('.pid') ||
      cleanPath.endsWith('.bat')
    ) {
      res.status(404).end();
      return;
    }
    next();
  });

  // Same-origin guard for /api/* (no wildcard CORS)
  app.use('/api', (req, res, next) => {
    const originHeader = req.headers.origin;
    if (originHeader) {
      const normalizedOrigin = originHeader.replace(/\/+$/, '');
      const host = req.get('host');
      const sameHostOrigin = host ? `${req.protocol}://${host}` : '';
      const isSameOrigin = normalizedOrigin === sameHostOrigin;

      if (isSameOrigin) {
        res.setHeader('Access-Control-Allow-Origin', normalizedOrigin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET,POST,OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type,Authorization');
        res.setHeader('Access-Control-Max-Age', '86400');
      }

      if (req.method === 'OPTIONS') {
        if (!isSameOrigin) {
          res.status(403).json({
            error: 'Chỉ cho phép truy cập API cùng nguồn (same-origin).',
          });
          return;
        }
        res.status(204).end();
        return;
      }
    }
    next();
  });

  app.use(express.json({ limit: '4mb' }));

  // Serve extracted exam images safely (no directory traversal, strict extension allowlist)
  app.get('/uploads/exam-images/:filename', (req: Request, res: Response) => {
    const filename = String(req.params.filename || '');
    if (!/^[a-zA-Z0-9_-]+\.(png|jpg|jpeg|webp|gif)$/.test(filename)) {
      res.status(404).json({ error: 'Không tìm thấy tệp hình ảnh.' });
      return;
    }
    const targetPath = path.resolve(examImagesDir, filename);
    if (!targetPath.startsWith(`${examImagesDir}${path.sep}`) || !fs.existsSync(targetPath)) {
      res.status(404).json({ error: 'Không tìm thấy tệp hình ảnh.' });
      return;
    }
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Cache-Control', 'public, max-age=86400');
    res.sendFile(targetPath);
  });

  // Reject any other path under /uploads
  app.use('/uploads', (_req, res) => {
    res.status(404).json({ error: 'Không tìm thấy tài nguyên.' });
  });

  app.get('/api/health', (_req, res) => {
    res.json({ ok: true, mode: 'studyai-selfhost' });
  });

  // 1. Deterministic LaTeX syntax validator (no AI call)
  app.post('/api/ai/validate-latex', requireAuth, (req: AuthenticatedRequest, res: Response) => {
    const { content = '', options: optList = [], correctAnswer = '', explanation = '' } = req.body || {};
    const result = validateQuestionLatex({
      content: String(content),
      options: Array.isArray(optList) ? optList.map(String) : [],
      correctAnswer: String(correctAnswer),
      explanation: String(explanation),
    });
    res.json(result);
  });

  // 2. AI Document Importer (ONLY permitted AI capability: parse exam documents into StudyAI schema)
  app.post(
    '/api/ai/import-exam',
    requireAuth,
    upload.single('file'),
    async (req: AuthenticatedRequest, res: Response) => {
      try {
        const uid = req.authUser!.uid;
        const roleCheck = await verifyCallerRole(uid, req.authUser!.email, req.authToken!);
        if (!roleCheck.ok) {
          res.status(roleCheck.status).json({ error: roleCheck.error });
          return;
        }
        if (roleCheck.role === 'student') {
          res.status(403).json({ error: 'Chỉ Giáo viên hoặc Quản trị viên mới được phép sử dụng tính năng nhập đề thi.' });
          return;
        }

        const rateCheck = checkAiImportRateLimit(uid);
        if (!rateCheck.allowed) {
          res.status(429).json({
            error: `Bạn đã gửi quá nhiều yêu cầu phân tích đề liên tiếp. Vui lòng thử lại sau ${rateCheck.retryAfterSec} giây.`,
          });
          return;
        }

        const ai = getGeminiClient();
        if (!ai) {
          res.status(503).json({
            error: 'Gemini API chưa được cấu hình trên máy chủ (.env).',
          });
          return;
        }

        let originalText = '';
        let fileName = 'de-thi-nhap-tay.txt';
        let fileType: 'docx' | 'pdf' | 'txt' | 'image' = 'txt';
        let multimodalPart: { inlineData: { mimeType: string; data: string } } | null = null;
        const extractedImages: string[] = [];

        if (req.file) {
          fileName = req.file.originalname || 'tai-lieu';
          const detected = detectFileType(req.file.mimetype, fileName);
          if (!detected || !validateMagicBytes(detected, fileName, req.file.buffer)) {
            res.status(400).json({
              error: 'Tệp không hợp lệ hoặc không đúng định dạng thực tế (chỉ hỗ trợ DOCX, DOC, PDF, TXT, PNG, JPG, WEBP).',
            });
            return;
          }

          let workingBuffer = req.file.buffer;
          if (detected === 'doc') {
            try {
              workingBuffer = await convertLegacyDocToDocxBuffer(req.file.buffer);
              fileType = 'docx';
            } catch {
              res.status(400).json({
                error:
                  'Tệp .doc (Word cũ) cần LibreOffice cài trên máy chủ để tự động chuyển đổi. Vui lòng mở tệp bằng Microsoft Word rồi Save As sang .docx hoặc .pdf trước khi tải lên.',
              });
              return;
            }
          } else {
            fileType = detected;
          }

          if (fileType === 'docx') {
            try {
              let imgSeq = 0;
              const htmlRes = await mammoth.convertToHtml(
                { buffer: workingBuffer },
                {
                  convertImage: mammoth.images.imgElement(async (image) => {
                    const ext = extensionFromImageMime(image.contentType);
                    if (!ext) {
                      return { src: '' };
                    }
                    const imgBuffer = await image.readAsBuffer();
                    if (imgBuffer.length === 0 || imgBuffer.length > 5 * 1024 * 1024) {
                      return { src: '' };
                    }
                    imgSeq++;
                    const safeBase = `img_${Date.now()}_${Math.random().toString(36).slice(2, 7)}_${imgSeq}.${ext}`;
                    const destPath = path.join(examImagesDir, safeBase);
                    fs.writeFileSync(destPath, imgBuffer);
                    const publicUrl = `/uploads/exam-images/${safeBase}`;
                    extractedImages.push(publicUrl);
                    return { src: publicUrl };
                  }),
                },
              );

              const structuredText = convertDocxHtmlToStructuredText(htmlRes.value);
              if (structuredText.trim()) {
                originalText = structuredText;
              } else {
                const rawRes = await mammoth.extractRawText({ buffer: workingBuffer });
                originalText = rawRes.value.trim();
              }
            } catch {
              res.status(400).json({
                error: 'Không thể đọc tệp Word (.docx). Vui lòng kiểm tra tệp không bị hỏng hoặc đặt mật khẩu.',
              });
              return;
            }
          } else if (fileType === 'txt') {
            originalText = workingBuffer.toString('utf8').trim();
          } else {
            const extLower = path.extname(fileName.toLowerCase());
            const resolvedMime =
              fileType === 'pdf'
                ? 'application/pdf'
                : extLower === '.png'
                  ? 'image/png'
                  : extLower === '.webp'
                    ? 'image/webp'
                    : 'image/jpeg';
            multimodalPart = {
              inlineData: {
                mimeType: resolvedMime,
                data: workingBuffer.toString('base64'),
              },
            };
          }
        } else if (typeof req.body?.rawText === 'string' && req.body.rawText.trim()) {
          originalText = req.body.rawText.trim();
          fileName =
            typeof req.body.fileName === 'string' && req.body.fileName.trim()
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
          'Bạn là chuyên gia số hóa đề thi Việt Nam và chuẩn hóa công thức toán/lý/hóa/sinh sang KaTeX LaTeX.',
          'Nhiệm vụ: Phân tích tài liệu đề thi, giữ nguyên nội dung học thuật, bảng biểu, hình ảnh, đoạn văn dùng chung, công thức và đáp án có sẵn trong tài liệu.',
          'QUY TẮC BẮT BUỘC:',
          '1. TUYỆT ĐỐI KHÔNG ĐOÁN ĐÁP ÁN. Chỉ ghi correctAnswer nếu đề có đáp án rõ ràng (gạch chân, in đậm đánh dấu, chữ "Đáp án:", bảng đáp án ở cuối đề hoặc trong lời giải). Nếu không tìm thấy hoặc mơ hồ, để correctAnswer = "", đặt needsReview = true và ghi rõ lý do vào reviewReason.',
          '2. KHÔNG tự ý sáng tác hoặc sửa nội dung câu hỏi/phương án; chỉ chuẩn hóa ký hiệu công thức toán/lý/hóa sang KaTeX ($...$ nội dòng, $$...$$ khối; không dùng \\[...\\] hay \\(...\\)), giữ nguyên đơn vị đo và chỉ số trên/dưới.',
          '3. Bảng số liệu chuyển thành Markdown table chuẩn (| Cột 1 | Cột 2 |).',
          '4. Hình ảnh: Nếu trong văn bản nguồn có thẻ [IMAGE:/uploads/exam-images/...], hãy gắn CHÍNH XÁC đường dẫn đó vào mảng images của câu hỏi tương ứng (và/hoặc giữ nguyên dòng [IMAGE:...] đúng vị trí). KHÔNG BAO GIỜ tự bịa đường dẫn ảnh không tồn tại trong tài liệu.',
          '5. Đoạn văn / ngữ cảnh dùng chung (ví dụ bài đọc hiểu Tiếng Anh, Ngữ văn, dữ liệu chung cho nhiều câu): Đặt cùng một passageId (vd "passage_1") và chép nội dung đoạn văn vào sharedPassage cho các câu thuộc nhóm đó.',
          '6. Phân loại type vào đúng 1 trong 5 loại: multiple_choice (1 đáp án đúng), multi_choice (nhiều đáp án đúng, vd correctAnswer = "A,C"), true_false, fill_blank, essay.',
          '7. Với multiple_choice và multi_choice: đưa các phương án vào mảng options (ví dụ ["A. ...", "B. ...", "C. ...", "D. ..."]), correctAnswer chỉ ghi chữ cái in hoa ("B" hoặc "A,C", để "" nếu không có đáp án).',
          '8. Với true_false: dạng 4 ý a,b,c,d đưa 4 ý vào options và correctAnswer dạng "Đ,S,Đ,S" (hoặc "" nếu thiếu); dạng 1 nhận định đưa ["Đúng","Sai"].',
          '9. Đánh giá confidence từ 0.0 đến 1.0 cho mỗi câu. Nếu chữ mờ, bảng phức tạp, thiếu phương án hoặc thiếu đáp án -> đặt confidence < 0.7 và needsReview = true.',
          '10. Với PDF hoặc Ảnh, originalTranscription phải chép nguyên văn nội dung đọc được từ tài liệu.',
        ].join('\n');

        const promptText = multimodalPart
          ? 'Hãy đọc toàn bộ đề thi trong tệp đính kèm, trích xuất nguyên văn vào originalTranscription và phân tách đầy đủ tất cả câu hỏi theo schema JSON yêu cầu. Không tự đoán đáp án khi đề không cung cấp.'
          : `Hãy phân tích nội dung đề thi dưới đây và tách thành danh sách câu hỏi có cấu trúc chuẩn StudyAI (bảo toàn [IMAGE:...], bảng Markdown, đoạn đọc chung và đáp án ở cuối đề nếu có):\n\n${originalText.slice(0, 70000)}`;

        const contents = multimodalPart
          ? { parts: [multimodalPart, { text: promptText }] }
          : promptText;

        const response = await withTimeout(
          ai.models.generateContent({
            model: 'gemini-4-hydrogen',
            contents,
            config: {
              systemInstruction,
              thinkingConfig: { thinkingLevel: ThinkingLevel.MEDIUM },
              responseMimeType: 'application/json',
              responseSchema: {
                type: Type.OBJECT,
                properties: {
                  detectedTitle: { type: Type.STRING },
                  detectedSubject: { type: Type.STRING },
                  originalTranscription: { type: Type.STRING },
                  questions: {
                    type: Type.ARRAY,
                    items: {
                      type: Type.OBJECT,
                      properties: {
                        orderIndex: { type: Type.INTEGER },
                        type: {
                          type: Type.STRING,
                          description: 'One of: multiple_choice, multi_choice, true_false, fill_blank, essay',
                        },
                        passageId: { type: Type.STRING },
                        sharedPassage: { type: Type.STRING },
                        rawText: { type: Type.STRING },
                        content: { type: Type.STRING },
                        options: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        correctAnswer: { type: Type.STRING },
                        explanation: { type: Type.STRING },
                        points: { type: Type.NUMBER },
                        images: {
                          type: Type.ARRAY,
                          items: { type: Type.STRING },
                        },
                        confidence: { type: Type.NUMBER },
                        needsReview: { type: Type.BOOLEAN },
                        reviewReason: { type: Type.STRING },
                      },
                      required: [
                        'orderIndex',
                        'type',
                        'rawText',
                        'content',
                        'options',
                        'correctAnswer',
                        'explanation',
                        'points',
                      ],
                    },
                  },
                },
                required: ['detectedTitle', 'detectedSubject', 'originalTranscription', 'questions'],
              },
            },
          }),
          AI_IMPORT_TIMEOUT_MS,
          'Quá thời gian xử lý phân tích tài liệu bằng AI (timeout). Vui lòng thử lại hoặc chia nhỏ đề thi.',
        );

        let parsed: {
          detectedTitle?: string;
          detectedSubject?: string;
          originalTranscription?: string;
          questions?: Array<{
            orderIndex?: number;
            type?: string;
            passageId?: string;
            sharedPassage?: string;
            rawText?: string;
            content?: string;
            options?: string[];
            correctAnswer?: string;
            explanation?: string;
            points?: number;
            images?: string[];
            confidence?: number;
            needsReview?: boolean;
            reviewReason?: string;
          }>;
        };

        try {
          parsed = JSON.parse(response.text || '{}');
        } catch {
          res.status(502).json({
            error: 'AI trả về dữ liệu không đúng định dạng JSON chuẩn. Vui lòng thử phân tích lại.',
          });
          return;
        }

        const resolvedOriginalText = originalText || (parsed.originalTranscription || '').trim();
        const rawQuestions = Array.isArray(parsed.questions) ? parsed.questions : [];
        const allowedImageSet = new Set(extractedImages);

        const initialDrafts: ImportedQuestionDraft[] = rawQuestions.map((q, idx) => ({
          id: `imp_${Date.now()}_${idx + 1}`,
          orderIndex: typeof q.orderIndex === 'number' ? q.orderIndex : idx + 1,
          type: normalizeImportedType(q.type || 'multiple_choice'),
          rawText: (q.rawText || q.content || '').slice(0, 8000),
          content: String(q.content || `Câu ${idx + 1}`),
          options: Array.isArray(q.options) ? q.options.map(String) : [],
          correctAnswer: String(q.correctAnswer || ''),
          explanation: String(q.explanation || ''),
          points: typeof q.points === 'number' && q.points > 0 ? q.points : 1,
          images: Array.isArray(q.images) ? q.images.map(String) : [],
          sharedPassage: typeof q.sharedPassage === 'string' ? q.sharedPassage.trim().slice(0, 8000) : '',
          passageId: typeof q.passageId === 'string' ? q.passageId.trim().slice(0, 64) : '',
          confidence: typeof q.confidence === 'number' ? q.confidence : undefined,
          needsReview: Boolean(q.needsReview),
          reviewReason: typeof q.reviewReason === 'string' && q.reviewReason.trim() ? q.reviewReason.trim() : null,
          warnings: [],
          latexValid: true,
        }));

        const evaluated = evaluateImportedQuestions(initialDrafts, allowedImageSet);

        res.json({
          fileName,
          fileType,
          originalText: resolvedOriginalText,
          detectedTitle: (parsed.detectedTitle || fileName.replace(/\.[^.]+$/, '')).slice(0, 160),
          detectedSubject: (parsed.detectedSubject || 'Toán học').slice(0, 80),
          extractedImages,
          questions: evaluated.questions,
          warningCount: evaluated.warningCount,
          errorCount: evaluated.errorCount,
          needsReviewCount: evaluated.needsReviewCount,
        });
      } catch (error) {
        const msg = error instanceof Error ? error.message : 'Lỗi phân tích tài liệu bằng AI.';
        console.error('AI import error:', msg);
        const status = msg.includes('timeout') ? 504 : 500;
        res.status(status).json({ error: msg });
      }
    },
  );

  // 3. Server-side Answer Key Vault (STRICT RBAC: verified Teacher owning exam OR Admin via Firestore rules)
  app.post('/api/exams/:examId/vault', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const examId = String(req.params.examId || '');
    if (!isSafeIdParam(examId)) {
      res.status(400).json({ error: 'Mã đề thi không hợp lệ.' });
      return;
    }

    const callerUid = req.authUser!.uid;
    const authCheck = await verifyTeacherOrAdminForExam(
      examId,
      callerUid,
      req.authUser!.email,
      req.authToken!,
    );
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const { answerKeys = [] } = req.body || {};
    if (!Array.isArray(answerKeys) || answerKeys.length === 0) {
      res.status(400).json({ error: 'Danh sách đáp án chuẩn không được để trống.' });
      return;
    }

    const sanitizedKeys: ExamAnswerKeyEntry[] = answerKeys.slice(0, 200).map((k: ExamAnswerKeyEntry, idx: number) => ({
      questionId: String(k.questionId || `q_${idx + 1}`).slice(0, 128),
      orderIndex: typeof k.orderIndex === 'number' ? k.orderIndex : idx,
      type: normalizeImportedType(k.type || 'multiple_choice'),
      correctAnswer: String(k.correctAnswer || '').slice(0, 1500),
      explanation: String(k.explanation || '').slice(0, 4000),
      points: Number(k.points) > 0 ? Number(k.points) : 1,
    }));

    // Prefer authoritative schedule & metadata directly from Firestore exam document
    const exData = authCheck.examData;
    const durationMinutes = Math.max(
      1,
      Math.min(300, Number(exData.durationMinutes ?? req.body?.durationMinutes) || 45),
    );
    const allowReview =
      typeof exData.allowReview === 'boolean'
        ? exData.allowReview
        : req.body?.allowReview !== false;
    const startAt =
      typeof exData.startAt === 'string'
        ? exData.startAt.slice(0, 40)
        : typeof req.body?.startAt === 'string'
          ? req.body.startAt.slice(0, 40)
          : '';
    const endAt =
      typeof exData.endAt === 'string'
        ? exData.endAt.slice(0, 40)
        : typeof req.body?.endAt === 'string'
          ? req.body.endAt.slice(0, 40)
          : '';
    const maxAttempts = Math.max(
      1,
      Math.min(20, Number(exData.maxAttempts ?? req.body?.maxAttempts) || 1),
    );

    await withSessionLock(`vault_${examId}`, async () => {
      const vaultMap = readJsonStore<Record<string, StoredExamVault>>(vaultFile, {});
      vaultMap[examId] = {
        examId,
        teacherId: String(exData.teacherId || callerUid),
        durationMinutes,
        allowReview,
        startAt,
        endAt,
        maxAttempts,
        answerKeys: sanitizedKeys,
        updatedAtMs: Date.now(),
      };
      writeJsonStore(vaultFile, vaultMap);
    });

    res.json({ ok: true, examId, storedCount: sanitizedKeys.length });
  });

  // 4. Teacher/Admin Endpoint to verify authoritative server-graded scores (detects client tampering)
  app.get('/api/exams/:examId/server-results', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const examId = String(req.params.examId || '');
    if (!isSafeIdParam(examId)) {
      res.status(400).json({ error: 'Mã đề thi không hợp lệ.' });
      return;
    }

    const authCheck = await verifyTeacherOrAdminForExam(
      examId,
      req.authUser!.uid,
      req.authUser!.email,
      req.authToken!,
    );
    if (!authCheck.ok) {
      res.status(authCheck.status).json({ error: authCheck.error });
      return;
    }

    const resultsMap = readJsonStore<Record<string, StoredExamResult[]>>(resultsFile, {});
    const summaries: Array<{
      studentId: string;
      attemptNumber: number;
      autoScore: number;
      hasEssay: boolean;
      maxScore: number;
      submittedAtMs: number;
      lateSeconds: number;
    }> = [];

    for (const attempts of Object.values(resultsMap)) {
      for (const entry of attempts) {
        if (entry.examId === examId) {
          summaries.push({
            studentId: entry.studentId,
            attemptNumber: entry.attemptNumber,
            autoScore: entry.autoScore,
            hasEssay: entry.hasEssay,
            maxScore: entry.maxScore,
            submittedAtMs: entry.submittedAtMs,
            lateSeconds: entry.lateSeconds,
          });
        }
      }
    }

    res.json({ examId, results: summaries });
  });

  // 5. Authoritative Server Timer Session Start/Resume (verifies enrollment, published status & schedule from Firestore)
  app.post('/api/exam-sessions/start', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser!.uid;
    const { examId = '' } = req.body || {};

    if (!isSafeIdParam(String(examId))) {
      res.status(400).json({ error: 'Mã kỳ thi không hợp lệ.' });
      return;
    }

    const requestedUserId = req.body?.studentId ?? req.body?.userId;
    if (requestedUserId && String(requestedUserId) !== uid) {
      res.status(403).json({ error: 'Không được phép khởi tạo phiên thi thay cho tài khoản khác.' });
      return;
    }

    const roleCheck = await verifyCallerRole(uid, req.authUser!.email, req.authToken!);
    if (!roleCheck.ok) {
      res.status(roleCheck.status).json({ error: roleCheck.error });
      return;
    }

    const examRes = await firestoreGetFn(`exams/${examId}`, req.authToken!);
    if (!examRes.ok || !examRes.data) {
      res.status(examRes.status === 404 ? 404 : 403).json({
        error:
          examRes.status === 404
            ? 'Không tìm thấy đề thi.'
            : 'Bạn chưa tham gia lớp học hoặc không có quyền truy cập đề thi này.',
      });
      return;
    }

    const examData = examRes.data;
    if (String(examData.status || '') !== 'published') {
      res.status(403).json({ error: 'Kỳ thi hiện chưa mở hoặc đã đóng.' });
      return;
    }

    // Also verify existing Firestore submission hasn't already finished
    const fsSubRes = await firestoreGetFn(`submissions/${examId}_${uid}`, req.authToken!);
    if (fsSubRes.ok && fsSubRes.data) {
      const fsStatus = String(fsSubRes.data.status || '');
      if (fsStatus === 'submitted' || fsStatus === 'graded') {
        res.status(403).json({ error: 'Bạn đã nộp bài cho kỳ thi này và không thể làm lại.' });
        return;
      }
    }

    const vaultMap = readJsonStore<Record<string, StoredExamVault>>(vaultFile, {});
    const vault = vaultMap[String(examId)];

    const effectiveDuration = Math.max(
      1,
      Math.min(300, Number(examData.durationMinutes ?? vault?.durationMinutes) || 45),
    );
    const effectiveStartAt =
      typeof examData.startAt === 'string' && examData.startAt.trim()
        ? examData.startAt.trim()
        : vault?.startAt || '';
    const effectiveEndAt =
      typeof examData.endAt === 'string' && examData.endAt.trim()
        ? examData.endAt.trim()
        : vault?.endAt || '';
    const effectiveMaxAttempts = Math.max(
      1,
      Math.min(20, Number(examData.maxAttempts ?? vault?.maxAttempts) || 1),
    );

    const nowMs = Date.now();
    if (effectiveStartAt) {
      const startMs = Date.parse(effectiveStartAt);
      if (!Number.isNaN(startMs) && nowMs < startMs) {
        res.status(403).json({
          error: `Kỳ thi chưa tới giờ mở (${new Date(startMs).toLocaleString('vi-VN')}).`,
        });
        return;
      }
    }
    if (effectiveEndAt) {
      const endMs = Date.parse(effectiveEndAt);
      if (!Number.isNaN(endMs) && nowMs > endMs) {
        res.status(403).json({
          error: `Kỳ thi đã hết hạn nộp bài lúc ${new Date(endMs).toLocaleString('vi-VN')}.`,
        });
        return;
      }
    }

    const key = `${examId}_${uid}`;
    const result = await withSessionLock(key, async () => {
      const resultsMap = readJsonStore<Record<string, StoredExamResult[]>>(resultsFile, {});
      const completedList = resultsMap[key] || [];

      const sessionsMap = readJsonStore<Record<string, StoredExamSession>>(sessionsFile, {});
      const existingSession = sessionsMap[key];

      if (existingSession && existingSession.status === 'in_progress') {
        return {
          status: 200,
          body: {
            startedAtMs: existingSession.startedAtMs,
            expiresAtMs: existingSession.expiresAtMs,
            serverNowMs: nowMs,
            attemptNumber: existingSession.attemptNumber,
            maxAttempts: effectiveMaxAttempts,
          },
        };
      }

      if (completedList.length >= effectiveMaxAttempts) {
        return {
          status: 403,
          body: {
            error: `Bạn đã hết số lần làm bài cho phép (${effectiveMaxAttempts} lượt).`,
          },
        };
      }

      const attemptNumber = completedList.length + 1;
      let expiresAtMs = nowMs + effectiveDuration * 60 * 1000;
      if (effectiveEndAt) {
        const endMs = Date.parse(effectiveEndAt);
        if (!Number.isNaN(endMs)) {
          expiresAtMs = Math.min(expiresAtMs, endMs);
        }
      }

      sessionsMap[key] = {
        examId: String(examId),
        studentId: uid,
        attemptNumber,
        startedAtMs: nowMs,
        expiresAtMs,
        status: 'in_progress',
      };
      writeJsonStore(sessionsFile, sessionsMap);

      return {
        status: 200,
        body: {
          startedAtMs: nowMs,
          expiresAtMs,
          serverNowMs: nowMs,
          attemptNumber,
          maxAttempts: effectiveMaxAttempts,
        },
      };
    });

    res.status(result.status).json(result.body);
  });

  // 6. Backend Deterministic Grading, Idempotent Submit Lock & Result Gate
  app.post('/api/exam-sessions/submit', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser!.uid;
    const { examId = '', answers = {} } = req.body || {};

    if (!isSafeIdParam(String(examId))) {
      res.status(400).json({ error: 'Mã kỳ thi không hợp lệ.' });
      return;
    }

    const requestedUserId = req.body?.studentId ?? req.body?.userId;
    if (requestedUserId && String(requestedUserId) !== uid) {
      res.status(403).json({ error: 'Không được phép nộp bài thay cho học sinh khác.' });
      return;
    }

    if (!answers || typeof answers !== 'object' || Array.isArray(answers)) {
      res.status(400).json({ error: 'Cấu trúc câu trả lời không hợp lệ.' });
      return;
    }

    const roleCheck = await verifyCallerRole(uid, req.authUser!.email, req.authToken!);
    if (!roleCheck.ok) {
      res.status(roleCheck.status).json({ error: roleCheck.error });
      return;
    }

    const examRes = await firestoreGetFn(`exams/${examId}`, req.authToken!);
    if (!examRes.ok || !examRes.data) {
      res.status(examRes.status === 404 ? 404 : 403).json({
        error:
          examRes.status === 404
            ? 'Không tìm thấy đề thi.'
            : 'Bạn không có quyền nộp bài cho đề thi này.',
      });
      return;
    }

    const fsSubRes = await firestoreGetFn(`submissions/${examId}_${uid}`, req.authToken!);
    const fsSubStatus = fsSubRes.ok && fsSubRes.data ? String(fsSubRes.data.status || '') : '';

    const key = `${examId}_${uid}`;
    const outcome = await withSessionLock(key, async () => {
      const vaultMap = readJsonStore<Record<string, StoredExamVault>>(vaultFile, {});
      const vault = vaultMap[String(examId)];

      if (!vault || vault.answerKeys.length === 0) {
        return {
          status: 404,
          body: { error: 'EXAM_VAULT_NOT_FOUND' },
        };
      }

      const liveAllowReview =
        typeof examRes.data?.allowReview === 'boolean'
          ? Boolean(examRes.data.allowReview)
          : vault.allowReview;

      const sessionsMap = readJsonStore<Record<string, StoredExamSession>>(sessionsFile, {});
      const session = sessionsMap[key];
      const resultsMap = readJsonStore<Record<string, StoredExamResult[]>>(resultsFile, {});
      const prevResults = resultsMap[key] || [];

      // Idempotency & Duplicate/Concurrent Submit Guard
      if (
        session?.status === 'submitted' ||
        fsSubStatus === 'submitted' ||
        fsSubStatus === 'graded' ||
        (session && prevResults.some((r) => r.attemptNumber === session.attemptNumber))
      ) {
        const lastSaved = prevResults[prevResults.length - 1];
        return {
          status: 409,
          body: {
            error: 'Bài thi đã được nộp trước đó và đã khóa. Không thể nộp lại hoặc sửa điểm.',
            alreadySubmitted: true,
            autoScore: lastSaved?.autoScore ?? 0,
            hasEssay: lastSaved?.hasEssay ?? false,
            maxScore: lastSaved?.maxScore ?? 0,
            serverSubmittedAtMs: lastSaved?.submittedAtMs ?? Date.now(),
            attemptNumber: lastSaved?.attemptNumber ?? session?.attemptNumber ?? 1,
            allowReview: liveAllowReview,
          },
        };
      }

      if (!session || session.status !== 'in_progress') {
        if (fsSubStatus !== 'in_progress') {
          return {
            status: 403,
            body: { error: 'Không tìm thấy phiên làm bài hợp lệ đang diễn ra cho kỳ thi này.' },
          };
        }
      }

      const nowMs = Date.now();
      let lateSeconds = 0;
      if (session) {
        const diffMs = nowMs - session.expiresAtMs;
        if (diffMs > 0) {
          lateSeconds = Math.floor(diffMs / 1000);
        }
        if (diffMs > SUBMIT_LATE_GRACE_MS) {
          return {
            status: 403,
            body: { error: 'Đã quá thời gian làm bài cho phép (hết giờ).' },
          };
        }
      }

      const validQuestionIds = new Set(vault.answerKeys.map((k) => k.questionId));
      const safeAnswers: Record<string, string> = {};
      for (const [rawQId, val] of Object.entries(answers as Record<string, unknown>)) {
        if (rawQId === '__proto__' || rawQId === 'constructor' || rawQId === 'prototype') {
          continue;
        }
        const qId = String(rawQId).slice(0, 128);
        if (validQuestionIds.has(qId)) {
          safeAnswers[qId] = String(val ?? '').slice(0, 8000);
        }
      }

      // Deterministic backend grading ONLY — client score fields are NEVER read or trusted
      const gradingInput = vault.answerKeys.map((k) => ({
        id: k.questionId,
        type: k.type,
        correctAnswer: k.correctAnswer,
        points: k.points,
      }));
      const graded = calculateAutoScore(gradingInput, safeAnswers);

      const attemptNumber = session?.attemptNumber || prevResults.length + 1;
      prevResults.push({
        examId: String(examId),
        studentId: uid,
        attemptNumber,
        autoScore: graded.autoScore,
        hasEssay: graded.hasEssay,
        maxScore: graded.maxScore,
        submittedAtMs: nowMs,
        lateSeconds,
        answers: safeAnswers,
      });
      resultsMap[key] = prevResults;
      writeJsonStore(resultsFile, resultsMap);

      if (session) {
        session.status = 'submitted';
        sessionsMap[key] = session;
        writeJsonStore(sessionsFile, sessionsMap);
      }

      const payload: Record<string, unknown> = {
        gradedByServer: true,
        autoScore: graded.autoScore,
        hasEssay: graded.hasEssay,
        maxScore: graded.maxScore,
        serverSubmittedAtMs: nowMs,
        lateSeconds,
        attemptNumber,
        allowReview: liveAllowReview,
      };

      if (liveAllowReview) {
        payload.breakdown = graded.breakdown;
        payload.answerKeys = vault.answerKeys.map((k) => ({
          questionId: k.questionId,
          correctAnswer: k.correctAnswer,
          explanation: k.explanation,
        }));
      }

      return { status: 200, body: payload };
    });

    res.status(outcome.status).json(outcome.body);
  });

  // 7. Post-submit Review Key Retrieval (ONLY returns answer keys after verified submission AND live allowReview=true)
  app.get('/api/exam-sessions/:examId/review', requireAuth, async (req: AuthenticatedRequest, res: Response) => {
    const uid = req.authUser!.uid;
    const examId = String(req.params.examId || '');
    if (!isSafeIdParam(examId)) {
      res.status(400).json({ error: 'Mã kỳ thi không hợp lệ.' });
      return;
    }

    const roleCheck = await verifyCallerRole(uid, req.authUser!.email, req.authToken!);
    if (!roleCheck.ok) {
      res.status(roleCheck.status).json({ error: roleCheck.error });
      return;
    }

    const key = `${examId}_${uid}`;
    const resultsMap = readJsonStore<Record<string, StoredExamResult[]>>(resultsFile, {});
    const submittedAttempts = resultsMap[key] || [];
    if (submittedAttempts.length === 0) {
      res.status(403).json({ error: 'Bạn chỉ có thể xem đáp án sau khi đã nộp bài hợp lệ.' });
      return;
    }

    const examRes = await firestoreGetFn(`exams/${examId}`, req.authToken!);
    const vaultMap = readJsonStore<Record<string, StoredExamVault>>(vaultFile, {});
    const vault = vaultMap[examId];
    if (!vault) {
      res.status(404).json({ error: 'EXAM_VAULT_NOT_FOUND' });
      return;
    }

    const liveAllowReview =
      examRes.ok && examRes.data && typeof examRes.data.allowReview === 'boolean'
        ? Boolean(examRes.data.allowReview)
        : vault.allowReview;

    if (!liveAllowReview) {
      res.status(403).json({ error: 'Giáo viên chưa cho phép xem đáp án và lời giải của đề thi này.' });
      return;
    }

    const latest = submittedAttempts[submittedAttempts.length - 1];
    res.json({
      allowReview: true,
      autoScore: latest.autoScore,
      maxScore: latest.maxScore,
      answerKeys: vault.answerKeys.map((k) => ({
        questionId: k.questionId,
        correctAnswer: k.correctAnswer,
        explanation: k.explanation,
      })),
    });
  });

  // Always return JSON for unmatched /api/* endpoints
  app.use('/api', (_req, res) => {
    res.status(404).json({ error: 'API endpoint không tồn tại.' });
  });

  // Ensure Multer upload errors, JSON syntax errors, and API errors return clean JSON without stack traces
  app.use((err: unknown, req: Request, res: Response, next: NextFunction) => {
    if (res.headersSent) {
      next(err);
      return;
    }
    if (err instanceof multer.MulterError) {
      if (err.code === 'LIMIT_FILE_SIZE') {
        res.status(413).json({ error: 'Tệp tải lên vượt quá giới hạn tối đa 15 MB.' });
        return;
      }
      if (err.code === 'LIMIT_UNEXPECTED_FILE') {
        res.status(400).json({
          error: 'Định dạng tệp bị từ chối. Chỉ hỗ trợ DOCX, DOC, PDF, TXT và ảnh PNG/JPG/WEBP.',
        });
        return;
      }
      res.status(400).json({ error: `Lỗi tải tệp lên: ${err.message}` });
      return;
    }
    if (err instanceof SyntaxError && 'body' in err) {
      res.status(400).json({ error: 'Dữ liệu JSON gửi lên không hợp lệ.' });
      return;
    }
    if (req.path === '/api' || req.path.startsWith('/api/')) {
      const msg = err instanceof Error ? err.message : 'Lỗi máy chủ nội bộ.';
      res.status(500).json({ error: msg });
      return;
    }
    next(err);
  });

  return app;
}

async function startServer() {
  const app = createStudyAiApp();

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
      app.use(express.static(distDir, { dotfiles: 'ignore' }));
      app.get('*', (req, res, next) => {
        if (req.path === '/api' || req.path.startsWith('/api/')) {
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

const isDirectRun =
  Boolean(process.argv[1]) &&
  path.resolve(process.argv[1]) === path.resolve(__filename);

if (isDirectRun) {
  startServer().catch((err) => {
    console.error('Failed to start StudyAI server:', err);
    process.exit(1);
  });
}
