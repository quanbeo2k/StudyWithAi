import React, { useMemo, useState } from 'react';
import { BarChart3, Eye, Sparkles } from 'lucide-react';
import type { Exam, ExamSubmission, UserProfile } from '../types/study';

interface AnalyticsViewProps {
  profile: UserProfile;
  exams: Exam[];
  submissions: ExamSubmission[];
  onReviewExam: (exam: Exam) => void;
  onAskTutor: (contextText: string, subject: string) => void;
}

export function AnalyticsView({
  profile,
  exams,
  submissions,
  onReviewExam,
  onAskTutor,
}: AnalyticsViewProps) {
  const isTeacherOrAdmin = profile.role === 'teacher' || profile.role === 'admin';
  const [subjectFilter, setSubjectFilter] = useState('all');

  const completedSubs = useMemo(() => {
    return submissions
      .filter((s) => s.status === 'submitted' || s.status === 'graded')
      .filter((s) => (subjectFilter === 'all' ? true : s.subject === subjectFilter));
  }, [submissions, subjectFilter]);

  const subjectsAvailable = useMemo(
    () => Array.from(new Set(submissions.map((s) => s.subject).filter(Boolean))),
    [submissions],
  );

  const metrics = useMemo(() => {
    if (completedSubs.length === 0) {
      return { avgTen: 0, highestTen: 0, passRate: 0, totalAttempts: 0 };
    }
    const scoresTen = completedSubs.map((s) =>
      s.maxScore > 0 ? Math.round((s.totalScore / s.maxScore) * 10 * 10) / 10 : 0,
    );
    const sum = scoresTen.reduce((a, b) => a + b, 0);
    const passed = scoresTen.filter((v) => v >= 5).length;
    return {
      avgTen: Math.round((sum / scoresTen.length) * 10) / 10,
      highestTen: Math.max(...scoresTen),
      passRate: Math.round((passed / scoresTen.length) * 100),
      totalAttempts: completedSubs.length,
    };
  }, [completedSubs]);

  const subjectBreakdown = useMemo(() => {
    const map = new Map<string, { sum: number; count: number }>();
    for (const s of completedSubs) {
      const score10 = s.maxScore > 0 ? (s.totalScore / s.maxScore) * 10 : 0;
      const cur = map.get(s.subject) || { sum: 0, count: 0 };
      map.set(s.subject, { sum: cur.sum + score10, count: cur.count + 1 });
    }
    return Array.from(map.entries()).map(([subject, stat]) => ({
      subject,
      avg: Math.round((stat.sum / stat.count) * 10) / 10,
      count: stat.count,
    }));
  }, [completedSubs]);

  const chartPoints = useMemo(() => {
    const recent = completedSubs.slice(0, 10).reverse();
    if (recent.length === 0) return [];
    const width = 520;
    const height = 160;
    const padX = 28;
    const padY = 20;
    return recent.map((s, idx) => {
      const score10 = s.maxScore > 0 ? (s.totalScore / s.maxScore) * 10 : 0;
      const x =
        recent.length === 1
          ? width / 2
          : padX + (idx / (recent.length - 1)) * (width - padX * 2);
      const y = height - padY - (score10 / 10) * (height - padY * 2);
      return {
        x,
        y,
        score10: Math.round(score10 * 10) / 10,
        label: s.examTitle,
      };
    });
  }, [completedSubs]);

  return (
    <div className="space-y-6">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-4">
        <div>
          <h2 className="text-xl font-bold text-slate-900 dark:text-white">
            {isTeacherOrAdmin ? 'Thống kê kết quả & Lịch sử thi' : 'Phân tích học tập & Lịch sử thi'}
          </h2>
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Theo dõi xu hướng điểm số quy đổi thang 10, năng lực theo môn và chi tiết từng bài đã nộp.
          </p>
        </div>

        <select
          value={subjectFilter}
          onChange={(e) => setSubjectFilter(e.target.value)}
          className="px-3.5 py-2 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-900 text-sm"
        >
          <option value="all">Tất cả môn học</option>
          {subjectsAvailable.map((s) => (
            <option key={s} value={s}>
              {s}
            </option>
          ))}
        </select>
      </div>

      {/* 4-column Summary Metrics */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-4">
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Tổng lượt thi đã nộp</p>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums">
            {metrics.totalAttempts}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Điểm trung bình (thang 10)</p>
          <p className="text-2xl font-bold text-indigo-600 dark:text-indigo-400 font-mono tabular-nums">
            {metrics.totalAttempts > 0 ? metrics.avgTen.toFixed(1) : '—'}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Điểm cao nhất</p>
          <p className="text-2xl font-bold text-emerald-600 dark:text-emerald-400 font-mono tabular-nums">
            {metrics.totalAttempts > 0 ? metrics.highestTen.toFixed(1) : '—'}
          </p>
        </div>
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-1">
          <p className="text-xs text-slate-500">Tỉ lệ đạt (&ge; 5.0)</p>
          <p className="text-2xl font-bold text-slate-900 dark:text-white font-mono tabular-nums">
            {metrics.totalAttempts > 0 ? `${metrics.passRate}%` : '—'}
          </p>
        </div>
      </div>

      {/* Charts Row */}
      {completedSubs.length === 0 ? (
        <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-12 text-center space-y-2">
          <BarChart3 className="w-8 h-8 text-slate-400 mx-auto" />
          <p className="text-sm text-slate-500 dark:text-slate-400">
            Chưa có dữ liệu bài thi đã nộp để dựng biểu đồ phân tích.
          </p>
        </div>
      ) : (
        <div className="grid grid-cols-1 lg:grid-cols-12 gap-6">
          <div className="lg:col-span-7 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Biểu đồ xu hướng điểm (10 bài gần nhất)
            </h3>
            <div className="w-full overflow-x-auto">
              <svg viewBox="0 0 520 170" className="w-full h-44">
                {[0, 5, 10].map((tick) => {
                  const y = 140 - (tick / 10) * 120;
                  return (
                    <g key={tick}>
                      <line
                        x1={24}
                        y1={y}
                        x2={500}
                        y2={y}
                        stroke="currentColor"
                        className="text-slate-200 dark:text-slate-800"
                        strokeDasharray="3 3"
                      />
                      <text
                        x={6}
                        y={y + 4}
                        className="fill-slate-400 text-[10px] font-mono"
                      >
                        {tick}
                      </text>
                    </g>
                  );
                })}
                {chartPoints.length > 1 && (
                  <polyline
                    fill="none"
                    stroke="#4F46E5"
                    strokeWidth="2.5"
                    points={chartPoints.map((p) => `${p.x},${p.y}`).join(' ')}
                  />
                )}
                {chartPoints.map((p, idx) => (
                  <g key={idx}>
                    <circle cx={p.x} cy={p.y} r="4.5" fill="#4F46E5" />
                    <text
                      x={p.x}
                      y={p.y - 10}
                      textAnchor="middle"
                      className="fill-slate-700 dark:fill-slate-200 text-[10px] font-mono font-semibold"
                    >
                      {p.score10}
                    </text>
                  </g>
                ))}
              </svg>
            </div>
          </div>

          <div className="lg:col-span-5 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
            <h3 className="text-sm font-semibold text-slate-900 dark:text-white">
              Điểm trung bình theo môn học
            </h3>
            <div className="space-y-3">
              {subjectBreakdown.map((item) => (
                <div key={item.subject} className="space-y-1">
                  <div className="flex items-center justify-between text-xs">
                    <span className="font-medium text-slate-800 dark:text-slate-200">
                      {item.subject} ({item.count})
                    </span>
                    <span className="font-mono font-semibold text-slate-900 dark:text-white tabular-nums">
                      {item.avg.toFixed(1)} / 10
                    </span>
                  </div>
                  <div className="h-2 rounded-full bg-slate-100 dark:bg-slate-800 overflow-hidden">
                    <div
                      className="h-full bg-indigo-600 rounded-full"
                      style={{ width: `${Math.min(100, item.avg * 10)}%` }}
                    />
                  </div>
                </div>
              ))}
            </div>
          </div>
        </div>
      )}

      {/* Exam History Table */}
      <div className="bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4">
        <h3 className="text-base font-semibold text-slate-900 dark:text-white">
          Lịch sử làm bài ({completedSubs.length})
        </h3>
        {completedSubs.length === 0 ? (
          <p className="text-xs text-slate-500">Chưa có bài thi nào hoàn tất.</p>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-sm">
              <thead>
                <tr className="border-b border-slate-200 dark:border-slate-800 text-left text-xs text-slate-500 dark:text-slate-400">
                  <th className="py-2.5 pr-4 font-medium">Đề thi</th>
                  {isTeacherOrAdmin && <th className="py-2.5 pr-4 font-medium">Học sinh</th>}
                  <th className="py-2.5 pr-4 font-medium">Môn học</th>
                  <th className="py-2.5 pr-4 font-medium">Trạng thái</th>
                  <th className="py-2.5 pr-4 font-medium text-right">Điểm</th>
                  <th className="py-2.5 font-medium text-right">Thao tác</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {completedSubs.map((sub) => {
                  const matchedExam = exams.find((e) => e.id === sub.examId);
                  const hideResult = !isTeacherOrAdmin && matchedExam?.allowReview === false;
                  return (
                    <tr key={sub.id} className="h-11 hover:bg-slate-50/70 dark:hover:bg-slate-800/40">
                      <td className="py-2 pr-4 font-medium text-slate-900 dark:text-white">
                        {sub.examTitle}
                      </td>
                      {isTeacherOrAdmin && (
                        <td className="py-2 pr-4 text-slate-600 dark:text-slate-300">
                          {sub.studentName}
                        </td>
                      )}
                      <td className="py-2 pr-4 text-slate-500 dark:text-slate-400">{sub.subject}</td>
                      <td className="py-2 pr-4 text-xs">
                        <span
                          className={
                            sub.status === 'graded'
                              ? 'text-emerald-600 dark:text-emerald-400 font-medium'
                              : 'text-amber-600 dark:text-amber-400 font-medium'
                          }
                        >
                          {sub.status === 'graded' ? 'Đã chấm đủ' : 'Chờ chấm tự luận'}
                        </span>
                      </td>
                      <td className="py-2 pr-4 text-right font-mono font-semibold tabular-nums text-slate-900 dark:text-white">
                        {hideResult ? 'Đang ẩn' : `${sub.totalScore} / ${sub.maxScore}`}
                      </td>
                      <td className="py-2 text-right whitespace-nowrap space-x-3 text-xs">
                        {!isTeacherOrAdmin && matchedExam && (
                          <button
                            type="button"
                            onClick={() => onReviewExam(matchedExam)}
                            className="inline-flex items-center gap-1 text-indigo-600 dark:text-indigo-400 hover:underline font-medium"
                          >
                            <Eye className="w-3.5 h-3.5" />
                            <span>Xem lại</span>
                          </button>
                        )}
                        <button
                          type="button"
                          onClick={() =>
                            onAskTutor(
                              hideResult
                                ? `Tôi muốn ôn tập lại kiến thức cho bài thi "${sub.examTitle}" (${sub.subject}).`
                                : `Tôi muốn ôn tập lại kiến thức cho bài thi "${sub.examTitle}" (${sub.subject}), kết quả đạt ${sub.totalScore}/${sub.maxScore}.`,
                              sub.subject,
                            )
                          }
                          className="inline-flex items-center gap-1 text-emerald-600 dark:text-emerald-400 hover:underline font-medium"
                        >
                          <Sparkles className="w-3.5 h-3.5" />
                          <span>Ôn với AI</span>
                        </button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>
    </div>
  );
}
