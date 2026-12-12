export type UserRole = 'admin' | 'teacher' | 'student';

export type QuestionType =
  | 'multiple_choice'
  | 'multi_choice'
  | 'true_false'
  | 'fill_blank'
  | 'essay';

export type DifficultyLevel = 'nhan_biet' | 'thong_hieu' | 'van_dung' | 'van_dung_cao';

export type ImportQualityStatus = 'normalized' | 'needs_review' | 'error';

export interface UserProfile {
  uid: string;
  displayName: string;
  role: UserRole;
  isActive: boolean;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface UserWithEmail extends UserProfile {
  email?: string;
}

export interface Classroom {
  id: string;
  name: string;
  subject: string;
  gradeLevel: string;
  description: string;
  joinCode: string;
  teacherId: string;
  teacherName: string;
  memberCount: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface StudentEnrollment {
  classId: string;
  className: string;
  subject: string;
  gradeLevel: string;
  teacherId: string;
  teacherName: string;
  joinCode: string;
  joinedAt?: unknown;
}

export interface ClassMember {
  studentId: string;
  classId: string;
  studentName: string;
  joinedAt?: unknown;
}

export interface QuestionItem {
  id: string;
  teacherId: string;
  subject: string;
  topic: string;
  difficulty: DifficultyLevel;
  type: QuestionType;
  content: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  points: number;
  latexValid: boolean;
  images?: string[];
  sharedPassage?: string;
  passageId?: string;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Exam {
  id: string;
  title: string;
  description: string;
  subject: string;
  classId: string;
  className: string;
  teacherId: string;
  teacherName: string;
  durationMinutes: number;
  status: 'draft' | 'published' | 'closed';
  questionCount: number;
  totalPoints: number;
  sourceType: 'manual' | 'ai_import';
  allowReview?: boolean;
  startAt?: string;
  endAt?: string;
  maxAttempts?: number;
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamQuestion {
  id: string;
  examId: string;
  teacherId: string;
  orderIndex: number;
  type: QuestionType;
  content: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  points: number;
  latexValid: boolean;
  images?: string[];
  sharedPassage?: string;
  passageId?: string;
}

export interface ExamAnswerKeyEntry {
  questionId: string;
  orderIndex: number;
  type: QuestionType;
  correctAnswer: string;
  explanation: string;
  points: number;
}

export interface LatexValidationIssue {
  field: string;
  formula: string;
  message: string;
  severity: 'error' | 'warning';
}

export interface ImportedQuestionDraft {
  id: string;
  orderIndex: number;
  type: QuestionType;
  rawText: string;
  content: string;
  options: string[];
  correctAnswer: string;
  explanation: string;
  points: number;
  warnings: string[];
  latexValid: boolean;
  images?: string[];
  sharedPassage?: string;
  passageId?: string;
  confidence?: number;
  needsReview?: boolean;
  reviewReason?: string | null;
  qualityStatus?: ImportQualityStatus;
}

export interface ImportAnalysisResult {
  fileName: string;
  fileType: 'docx' | 'pdf' | 'txt' | 'image';
  originalText: string;
  originalHtml?: string;
  detectedTitle: string;
  detectedSubject: string;
  extractedImages?: string[];
  questions: ImportedQuestionDraft[];
  warningCount: number;
  errorCount: number;
  needsReviewCount?: number;
}

export interface ImportDraftRecord {
  id: string;
  teacherId: string;
  fileName: string;
  fileType: 'docx' | 'pdf' | 'txt' | 'image';
  originalText: string;
  detectedTitle: string;
  detectedSubject: string;
  warningCount: number;
  errorCount: number;
  status: 'pending_review' | 'confirmed' | 'discarded';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface Assignment {
  id: string;
  title: string;
  description: string;
  classId: string;
  className: string;
  teacherId: string;
  teacherName: string;
  dueDate: string;
  maxPoints: number;
  status: 'active' | 'closed';
  createdAt?: unknown;
  updatedAt?: unknown;
}

export interface AssignmentSubmission {
  id: string;
  assignmentId: string;
  classId: string;
  teacherId: string;
  studentId: string;
  studentName: string;
  content: string;
  status: 'submitted' | 'graded';
  score: number;
  feedback: string;
  submittedAt?: unknown;
  updatedAt?: unknown;
}

export interface ExamSubmission {
  id: string;
  examId: string;
  examTitle: string;
  subject: string;
  classId: string;
  teacherId: string;
  studentId: string;
  studentName: string;
  status: 'in_progress' | 'submitted' | 'graded';
  answers: Record<string, string>;
  autoScore: number;
  essayScore: number;
  totalScore: number;
  maxScore: number;
  teacherFeedback: string;
  attemptNumber?: number;
  startedAt?: unknown;
  submittedAt?: unknown;
  updatedAt?: unknown;
}

export type AppSection =
  | 'dashboard'
  | 'classes'
  | 'assignments'
  | 'question_bank'
  | 'exams'
  | 'ai_importer'
  | 'grading'
  | 'analytics'
  | 'admin_users'
  | 'exam_room';

export const QUESTION_TYPE_LABELS: Record<QuestionType, string> = {
  multiple_choice: 'Trắc nghiệm (1 đáp án)',
  multi_choice: 'Trắc nghiệm (nhiều đáp án)',
  true_false: 'Đúng / Sai',
  fill_blank: 'Điền khuyết',
  essay: 'Tự luận',
};

export const DIFFICULTY_LABELS: Record<DifficultyLevel, string> = {
  nhan_biet: 'Nhận biết',
  thong_hieu: 'Thông hiểu',
  van_dung: 'Vận dụng',
  van_dung_cao: 'Vận dụng cao',
};

export const ROLE_LABELS: Record<UserRole, string> = {
  admin: 'Quản trị viên',
  teacher: 'Giáo viên',
  student: 'Học sinh',
};

export const SUBJECT_OPTIONS = [
  'Toán học',
  'Vật lí',
  'Hóa học',
  'Sinh học',
  'Ngữ văn',
  'Tiếng Anh',
  'Lịch sử',
  'Địa lí',
  'Tin học',
  'Giáo dục công dân',
];
