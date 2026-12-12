import React from 'react';
import {
  ArrowRight,
  BarChart3,
  BookOpen,
  ClipboardCheck,
  Database,
  FileUp,
  GraduationCap,
  ShieldCheck,
} from 'lucide-react';
import type {
  AppSection,
  Assignment,
  Classroom,
  Exam,
  ExamSubmission,
  QuestionItem,
  StudentEnrollment,
  UserProfile,
} from '../types/study';
import { ROLE_LABELS } from '../types/study';

interface DashboardViewProps {
  profile: UserProfile;
  classes: Classroom[];
  enrollments: StudentEnrollment[];
  exams: Exam[];
  assignments: Assignment[];
  questions: QuestionItem[];
  submissions: ExamSubmission[];
  onNavigate: (section: AppSection) => void;
  onStartExam: (exam: Exam) => void;
}

export function DashboardView({
  profile,
  classes,
  enrollments,
  exams,
  assignments,
  questions,
  submissions,
  onNavigate,
  onStartExam,
}: DashboardViewProps) {
  const isTeacherOrAdmin = profile.role === 'teacher' || profile.role === 'admin';
  const pendingGradingCount = submissions.filter((s) => s.status === 'submitted').length;
  const gradedSubs = submissions.filter((s) => s.status === 'graded' || s.status === 'submitted');
  const avgPercentage =
    gradedSubs.length > 0
      ? Math.round(
          (gradedSubs.reduce((acc, s) => acc + (s.maxScore > 0 ? (s.totalScore / s.maxScore) * 10 : 0), 0) /
            gradedSubs.length) *
            10,
        ) / 10
      : null;

  const publishedExams = exams.filter((e) => e.status === 'published');

  const kpis = isTeacherOrAdmin
    ? [
        { label: 'Lớp học đang quản lý', value: String(classes.length), meta: 'Hoạt động' },
        { label: 'Đề thi đã tạo', value: String(exams.length), meta: `${publishedExams.length} đang mở` },
        { label: 'Ngân hàng câu hỏi', value: String(questions.length), meta: 'Chuẩn KaTeX' },
        { label: 'Bài chờ chấm tự luận', value: String(pendingGradingCount), meta: 'Hàng đợi chấm' },
      ]
    : [
        { label: 'Lớp học đã tham gia', value: String(enrollments.length), meta: 'Đang theo học' },
        { label: 'Kỳ thi đang mở', value: String(publishedExams.length), meta: 'Sẵn sàng làm bài' },
        { label: 'Bài tập được giao', value: String(assignments.length), meta: 'Theo lớp' },
        {
          label: 'Điểm trung bình (thang 10)',
          value: avgPercentage !== null ? avgPercentage.toFixed(1) : '—',
          meta: `${gradedSubs.length} lượt thi`,
        },
      ];

  const quickActions = isTeacherOrAdmin
    ? [
        {
          title: 'Nhập đề thi bằng AI',
          desc: 'Tải lên DOCX, PDF, TXT hoặc Ảnh; tự động tách câu hỏi và kiểm lỗi KaTeX.',
          icon: FileUp,
          section: 'ai_importer' as AppSection,
        },
        {
          title: 'Ngân hàng câu hỏi',
          desc: 'Soạn thảo câu hỏi Trắc nghiệm, Đúng/Sai, Điền khuyết và Tự luận.',
          icon: Database,
          section: 'question_bank' as AppSection,
        },
        {
          title: 'Chấm bài & Duyệt điểm',
          desc: 'Xem điểm chấm tự động và chấm, nhận xét phần bài làm tự luận của học sinh.',
          icon: ClipboardCheck,
          section: 'grading' as AppSection,
        },
        ...(profile.role === 'admin'
          ? [
              {
                title: 'Quản trị phân quyền',
                desc: 'Quản lý tài khoản và phân công vai trò Giáo viên / Học sinh.',
                icon: ShieldCheck,
                section: 'admin_users' as AppSection,
              },
            ]
          : []),
      ]
    : [
        {
          title: 'Tham gia lớp học',
          desc: 'Nhập mã lớp do giáo viên cung cấp để nhận đề thi và bài tập.',
          icon: BookOpen,
          section: 'classes' as AppSection,
        },
        {
          title: 'Kỳ thi trực tuyến',
          desc: 'Vào phòng thi làm bài trực tuyến, lưu nháp tự động và xem kết quả sau khi nộp.',
          icon: GraduationCap,
          section: 'exams' as AppSection,
        },
        {
          title: 'Lịch sử & Phân tích điểm',
          desc: 'Theo dõi xu hướng điểm số, xem lại đáp án chi tiết từng câu hỏi.',
          icon: BarChart3,
          section: 'analytics' as AppSection,
        },
      ];

  return (
    <div className="space-y-8">
      {/* Welcome Header */}
      <section className="flex flex-col sm:flex-row sm:items-end justify-between gap-4 border-b border-slate-200 dark:border-slate-800 pb-6">
        <div className="space-y-1">
          <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
            Không gian làm việc · {ROLE_LABELS[profile.role]}
          </p>
          <h2 className="text-2xl font-bold text-slate-900 dark:text-white">
            Xin chào, {profile.displayName}
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            {isTeacherOrAdmin
              ? 'Quản lý lớp học, nhập đề thi bằng AI và theo dõi tiến độ học sinh tại một nơi.'
              : 'Theo dõi lịch thi sắp tới, hoàn thành bài tập và xem lại kết quả thi của bạn.'}
          </p>
        </div>

        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={() => onNavigate(isTeacherOrAdmin ? 'ai_importer' : 'exams')}
            className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors whitespace-nowrap shrink-0"
          >
            <GraduationCap className="w-4 h-4" />
            <span>{isTeacherOrAdmin ? 'Nhập đề thi AI' : 'Vào danh sách kỳ thi'}</span>
          </button>
        </div>
      </section>

      {/* 4-column KPI Strip */}
      <section className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        {kpis.map((kpi) => (
          <div
            key={kpi.label}
            className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-2"
          >
            <p className="text-xs text-slate-500 dark:text-slate-400">{kpi.label}</p>
            <p className="text-3xl font-bold text-slate-900 dark:text-white font-mono tabular-nums">
              {kpi.value}
            </p>
            <p className="text-xs text-slate-500 dark:text-slate-400">{kpi.meta}</p>
          </div>
        ))}
      </section>

      {/* Split Lower Workspace: Available Exams + Quick Actions */}
      <section className="grid grid-cols-1 lg:grid-cols-12 gap-6">
        <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <div className="flex items-center justify-between">
            <h3 className="text-base font-semibold text-slate-900 dark:text-white">
              {isTeacherOrAdmin ? 'Đề thi gần đây' : 'Kỳ thi đang mở cho bạn'}
            </h3>
            <button
              type="button"
              onClick={() => onNavigate('exams')}
              className="text-xs font-medium text-indigo-600 dark:text-indigo-400 hover:underline whitespace-nowrap"
            >
              Xem tất cả
            </button>
          </div>

          {(isTeacherOrAdmin ? exams : publishedExams).length === 0 ? (
            <div className="py-10 text-center space-y-3">
              <p className="text-sm text-slate-500 dark:text-slate-400">
                {isTeacherOrAdmin
                  ? 'Chưa có đề thi nào. Bạn có thể tạo mới hoặc nhập từ file DOCX/PDF/Ảnh bằng AI.'
                  : 'Chưa có kỳ thi nào đang mở trong các lớp bạn tham gia.'}
              </p>
              <button
                type="button"
                onClick={() => onNavigate(isTeacherOrAdmin ? 'ai_importer' : 'classes')}
                className="inline-flex items-center gap-2 px-4 py-2 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium hover:bg-slate-50 dark:hover:bg-slate-800"
              >
                <span>{isTeacherOrAdmin ? 'Thử nhập đề bằng AI' : 'Tham gia lớp học ngay'}</span>
                <ArrowRight className="w-3.5 h-3.5" />
              </button>
            </div>
          ) : (
            <div className="divide-y divide-slate-200 dark:divide-slate-800">
              {(isTeacherOrAdmin ? exams : publishedExams).slice(0, 5).map((exam) => {
                const sub = submissions.find(
                  (s) => s.examId === exam.id && s.studentId === profile.uid,
                );
                return (
                  <div
                    key={exam.id}
                    className="py-3.5 flex flex-col sm:flex-row sm:items-center justify-between gap-3"
                  >
                    <div className="min-w-0 space-y-0.5">
                      <p className="text-sm font-medium text-slate-900 dark:text-white truncate">
                        {exam.title}
                      </p>
                      <div className="flex flex-wrap items-center gap-2 text-xs text-slate-500 dark:text-slate-400">
                        <span>{exam.className}</span>
                        <span aria-hidden="true">·</span>
                        <span>{exam.subject}</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{exam.durationMinutes} phút</span>
                        <span aria-hidden="true">·</span>
                        <span className="tabular-nums">{exam.questionCount} câu</span>
                      </div>
                    </div>

                    <div className="flex items-center gap-3 shrink-0">
                      {!isTeacherOrAdmin && exam.status === 'published' && (
                        <button
                          type="button"
                          onClick={() => onStartExam(exam)}
                          className="px-3.5 py-1.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 transition-colors whitespace-nowrap"
                        >
                          {sub?.status === 'in_progress'
                            ? 'Tiếp tục làm bài'
                            : sub
                              ? exam.allowReview === false
                                ? 'Xem bài làm'
                                : 'Xem kết quả'
                              : 'Bắt đầu thi'}
                        </button>
                      )}
                      {isTeacherOrAdmin && (
                        <span className="text-xs font-medium text-slate-600 dark:text-slate-300 whitespace-nowrap">
                          {exam.status === 'published'
                            ? 'Đang mở'
                            : exam.status === 'draft'
                              ? 'Bản nháp'
                              : 'Đã đóng'}
                        </span>
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          )}
        </div>

        <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
          <h3 className="text-base font-semibold text-slate-900 dark:text-white">
            Thao tác nhanh
          </h3>
          <div className="divide-y divide-slate-200 dark:divide-slate-800">
            {quickActions.map((act) => {
              const Icon = act.icon;
              return (
                <button
                  key={act.title}
                  type="button"
                  onClick={() => onNavigate(act.section)}
                  className="w-full py-3.5 flex items-start gap-3 text-left group hover:bg-slate-50/70 dark:hover:bg-slate-800/40 rounded-lg px-2 -mx-2 transition-colors"
                >
                  <Icon className="w-4 h-4 text-indigo-600 dark:text-indigo-400 shrink-0 mt-1" />
                  <div className="flex-1 min-w-0">
                    <p className="text-sm font-medium text-slate-900 dark:text-white group-hover:text-indigo-600 dark:group-hover:text-indigo-400 transition-colors">
                      {act.title}
                    </p>
                    <p className="text-xs text-slate-500 dark:text-slate-400 leading-relaxed mt-0.5">
                      {act.desc}
                    </p>
                  </div>
                  <ArrowRight className="w-4 h-4 text-slate-400 shrink-0 mt-1" />
                </button>
              );
            })}
          </div>
        </div>
      </section>
    </div>
  );
}
