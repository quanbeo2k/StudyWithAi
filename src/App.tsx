import React, { useCallback, useEffect, useState } from 'react';
import { onAuthStateChanged, signOut, type User } from 'firebase/auth';
import {
  collection,
  doc,
  getDoc,
  getDocs,
  limit,
  query,
  serverTimestamp,
  where,
  writeBatch,
} from 'firebase/firestore';
import {
  auth,
  BOOTSTRAPPED_ADMIN_EMAIL,
  db,
  handleFirestoreError,
  OperationType,
} from './firebase';
import { AppShell } from './components/AppShell';
import { AuthView } from './views/AuthView';
import { DashboardView } from './views/DashboardView';
import { ClassesView } from './views/ClassesView';
import { AssignmentsView } from './views/AssignmentsView';
import { QuestionBankView } from './views/QuestionBankView';
import { ExamsView } from './views/ExamsView';
import { ExamRoomView } from './views/ExamRoomView';
import { AiImporterView } from './views/AiImporterView';
import { GradingQueueView } from './views/GradingQueueView';
import { AnalyticsView } from './views/AnalyticsView';
import { AiTutorView } from './views/AiTutorView';
import { AdminUsersView } from './views/AdminUsersView';
import type {
  AppSection,
  Assignment,
  Classroom,
  Exam,
  ExamSubmission,
  QuestionItem,
  StudentEnrollment,
  UserProfile,
} from './types/study';

export default function App() {
  const [darkMode, setDarkMode] = useState<boolean>(() => {
    try {
      return localStorage.getItem('studyai_theme') === 'dark';
    } catch {
      return false;
    }
  });

  useEffect(() => {
    const root = document.documentElement;
    if (darkMode) {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    try {
      localStorage.setItem('studyai_theme', darkMode ? 'dark' : 'light');
    } catch {
      // ignore storage errors
    }
  }, [darkMode]);

  const [authReady, setAuthReady] = useState(false);
  const [firebaseUser, setFirebaseUser] = useState<User | null>(null);
  const [verificationTick, setVerificationTick] = useState(0);
  const [profile, setProfile] = useState<UserProfile | null>(null);
  const [loadingProfile, setLoadingProfile] = useState(false);

  const [activeSection, setActiveSection] = useState<AppSection>('dashboard');
  const [activeExam, setActiveExam] = useState<Exam | null>(null);
  const [tutorInitialPrompt, setTutorInitialPrompt] = useState<{
    text: string;
    subject: string;
  } | null>(null);

  const [classes, setClasses] = useState<Classroom[]>([]);
  const [enrollments, setEnrollments] = useState<StudentEnrollment[]>([]);
  const [exams, setExams] = useState<Exam[]>([]);
  const [assignments, setAssignments] = useState<Assignment[]>([]);
  const [questions, setQuestions] = useState<QuestionItem[]>([]);
  const [submissions, setSubmissions] = useState<ExamSubmission[]>([]);

  useEffect(() => {
    const unsubscribe = onAuthStateChanged(auth, (user) => {
      setFirebaseUser(user);
      setAuthReady(true);
      if (!user) {
        setProfile(null);
        setClasses([]);
        setEnrollments([]);
        setExams([]);
        setAssignments([]);
        setQuestions([]);
        setSubmissions([]);
        setActiveSection('dashboard');
        setActiveExam(null);
      }
    });
    return unsubscribe;
  }, []);

  // Load or bootstrap user profile when verified
  useEffect(() => {
    if (!authReady || !firebaseUser || !firebaseUser.emailVerified) {
      setProfile(null);
      return;
    }

    let active = true;
    async function ensureUserProfile(user: User) {
      setLoadingProfile(true);
      try {
        const userRef = doc(db, 'users', user.uid);
        const snap = await getDoc(userRef);

        if (snap.exists()) {
          if (!active) return;
          setProfile(snap.data() as UserProfile);
        } else {
          const isBootAdmin =
            (user.email || '').toLowerCase() === BOOTSTRAPPED_ADMIN_EMAIL.toLowerCase();
          const role = isBootAdmin ? 'admin' : 'student';
          const displayName =
            (user.displayName || user.email?.split('@')[0] || 'Người dùng').slice(0, 100);

          const batch = writeBatch(db);
          const now = serverTimestamp();

          batch.set(userRef, {
            uid: user.uid,
            displayName,
            role,
            isActive: true,
            createdAt: now,
            updatedAt: now,
          });

          batch.set(doc(db, 'users', user.uid, 'private', 'info'), {
            uid: user.uid,
            email: (user.email || 'user@studyai.local').slice(0, 200),
            updatedAt: now,
          });

          if (isBootAdmin) {
            batch.set(doc(db, 'admins', user.uid), {
              uid: user.uid,
              grantedBy: user.uid,
              createdAt: now,
            });
          }

          await batch.commit();
          const created = await getDoc(userRef);
          if (!active) return;
          setProfile(created.data() as UserProfile);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.WRITE, `users/${user.uid}`);
      } finally {
        if (active) setLoadingProfile(false);
      }
    }

    ensureUserProfile(firebaseUser);
    return () => {
      active = false;
    };
  }, [authReady, firebaseUser, verificationTick]);

  const loadWorkspaceData = useCallback(async () => {
    if (!profile || !firebaseUser?.emailVerified) return;

    try {
      if (profile.role === 'admin') {
        const [clsSnap, exSnap, asgSnap, qSnap, subSnap] = await Promise.all([
          getDocs(query(collection(db, 'classes'), limit(50))),
          getDocs(query(collection(db, 'exams'), limit(50))),
          getDocs(query(collection(db, 'assignments'), limit(50))),
          getDocs(query(collection(db, 'questions'), limit(100))),
          getDocs(query(collection(db, 'submissions'), limit(100))),
        ]);
        setClasses(clsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Classroom, 'id'>) })));
        setExams(exSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) })));
        setAssignments(
          asgSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Assignment, 'id'>) })),
        );
        setQuestions(
          qSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuestionItem, 'id'>) })),
        );
        setSubmissions(
          subSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSubmission, 'id'>) })),
        );
      } else if (profile.role === 'teacher') {
        const [clsSnap, exSnap, asgSnap, qSnap, subSnap] = await Promise.all([
          getDocs(query(collection(db, 'classes'), where('teacherId', '==', profile.uid), limit(50))),
          getDocs(query(collection(db, 'exams'), where('teacherId', '==', profile.uid), limit(50))),
          getDocs(
            query(collection(db, 'assignments'), where('teacherId', '==', profile.uid), limit(50)),
          ),
          getDocs(
            query(collection(db, 'questions'), where('teacherId', '==', profile.uid), limit(100)),
          ),
          getDocs(
            query(collection(db, 'submissions'), where('teacherId', '==', profile.uid), limit(100)),
          ),
        ]);
        setClasses(clsSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Classroom, 'id'>) })));
        setExams(exSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) })));
        setAssignments(
          asgSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<Assignment, 'id'>) })),
        );
        setQuestions(
          qSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<QuestionItem, 'id'>) })),
        );
        setSubmissions(
          subSnap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<ExamSubmission, 'id'>) })),
        );
      } else {
        // Student role: query enrollments + per-class exams/assignments + own submissions
        const [enrSnap, subSnap] = await Promise.all([
          getDocs(query(collection(db, 'users', profile.uid, 'enrollments'), limit(30))),
          getDocs(
            query(collection(db, 'submissions'), where('studentId', '==', profile.uid), limit(100)),
          ),
        ]);

        const subList = subSnap.docs.map((d) => ({
          id: d.id,
          ...(d.data() as Omit<ExamSubmission, 'id'>),
        }));

        const enrList = enrSnap.docs.map((d) => d.data() as StudentEnrollment);
        setEnrollments(enrList);
        setSubmissions(subList);

        const examResults: Exam[] = [];
        const asgResults: Assignment[] = [];

        await Promise.all(
          enrList.slice(0, 15).map(async (enr) => {
            const [exSnap, asgSnap] = await Promise.all([
              getDocs(
                query(
                  collection(db, 'exams'),
                  where('classId', '==', enr.classId),
                  where('status', '==', 'published'),
                  limit(30),
                ),
              ),
              getDocs(
                query(
                  collection(db, 'assignments'),
                  where('classId', '==', enr.classId),
                  limit(30),
                ),
              ),
            ]);
            exSnap.docs.forEach((d) =>
              examResults.push({ id: d.id, ...(d.data() as Omit<Exam, 'id'>) }),
            );
            asgSnap.docs.forEach((d) =>
              asgResults.push({ id: d.id, ...(d.data() as Omit<Assignment, 'id'>) }),
            );
          }),
        );

        // Also fetch closed exams where the student already has a submitted/graded submission
        const loadedExamIds = new Set(examResults.map((e) => e.id));
        const reviewExamIds = Array.from(
          new Set(
            subList
              .filter(
                (s) =>
                  (s.status === 'submitted' || s.status === 'graded') &&
                  !loadedExamIds.has(s.examId),
              )
              .map((s) => s.examId),
          ),
        );

        await Promise.all(
          reviewExamIds.slice(0, 30).map(async (exId) => {
            try {
              const exDoc = await getDoc(doc(db, 'exams', exId));
              if (exDoc.exists()) {
                examResults.push({ id: exDoc.id, ...(exDoc.data() as Omit<Exam, 'id'>) });
              }
            } catch {
              // Ignore if exam was deleted or access was revoked
            }
          }),
        );

        setExams(examResults);
        setAssignments(asgResults);
      }
    } catch (error) {
      handleFirestoreError(error, OperationType.LIST, 'workspace');
    }
  }, [profile, firebaseUser]);

  useEffect(() => {
    loadWorkspaceData();
  }, [loadWorkspaceData]);

  if (!authReady || loadingProfile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <div className="text-center space-y-2">
          <p className="text-lg font-bold text-slate-900 dark:text-white">StudyAI</p>
          <p className="text-xs text-slate-500 dark:text-slate-400">
            Đang khởi tạo không gian học tập...
          </p>
        </div>
      </div>
    );
  }

  if (!firebaseUser) {
    return (
      <AuthView
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
      />
    );
  }

  if (!firebaseUser.emailVerified) {
    return (
      <AuthView
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        unverifiedUser={firebaseUser}
        onVerificationReloaded={() => setVerificationTick((t) => t + 1)}
      />
    );
  }

  if (!profile) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950">
        <p className="text-sm text-slate-500">Đang đồng bộ hồ sơ tài khoản...</p>
      </div>
    );
  }

  if (!profile.isActive) {
    return (
      <div className="min-h-screen flex items-center justify-center bg-slate-50 dark:bg-slate-950 p-6">
        <div className="max-w-md w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 space-y-4 text-center">
          <h2 className="text-lg font-bold text-slate-900 dark:text-white">
            Tài khoản đang bị tạm khóa
          </h2>
          <p className="text-sm text-slate-600 dark:text-slate-300">
            Vui lòng liên hệ Quản trị viên hệ thống để kích hoạt lại tài khoản của bạn.
          </p>
          <button
            type="button"
            onClick={() => signOut(auth)}
            className="px-4 py-2 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
          >
            Đăng xuất
          </button>
        </div>
      </div>
    );
  }

  const handleStartExam = (exam: Exam) => {
    setActiveExam(exam);
    setActiveSection('exam_room');
  };

  const handleAskTutor = (contextText: string, subject: string) => {
    setTutorInitialPrompt({ text: contextText, subject });
    setActiveSection('ai_tutor');
  };

  return (
    <AppShell
      profile={profile}
      email={firebaseUser.email || ''}
      activeSection={activeSection}
      onSelectSection={(sec) => {
        if (sec !== 'exam_room') setActiveExam(null);
        setActiveSection(sec);
      }}
      darkMode={darkMode}
      onToggleDarkMode={() => setDarkMode((d) => !d)}
      onSignOut={() => signOut(auth)}
    >
      {activeSection === 'dashboard' && (
        <DashboardView
          profile={profile}
          classes={classes}
          enrollments={enrollments}
          exams={exams}
          assignments={assignments}
          questions={questions}
          submissions={submissions}
          onNavigate={setActiveSection}
          onStartExam={handleStartExam}
        />
      )}

      {activeSection === 'classes' && (
        <ClassesView
          profile={profile}
          classes={classes}
          enrollments={enrollments}
          onRefresh={loadWorkspaceData}
        />
      )}

      {activeSection === 'assignments' && (
        <AssignmentsView
          profile={profile}
          classes={classes}
          enrollments={enrollments}
          assignments={assignments}
          onRefresh={loadWorkspaceData}
        />
      )}

      {activeSection === 'question_bank' &&
        (profile.role === 'teacher' || profile.role === 'admin') && (
          <QuestionBankView
            profile={profile}
            questions={questions}
            onRefresh={loadWorkspaceData}
          />
        )}

      {activeSection === 'exams' && (
        <ExamsView
          profile={profile}
          classes={classes}
          exams={exams}
          questions={questions}
          submissions={submissions}
          onRefresh={loadWorkspaceData}
          onStartExam={handleStartExam}
          onNavigate={setActiveSection}
        />
      )}

      {activeSection === 'exam_room' && activeExam && (
        <ExamRoomView
          profile={profile}
          exam={activeExam}
          onExit={() => {
            setActiveExam(null);
            setActiveSection('exams');
          }}
          onSubmitted={loadWorkspaceData}
          onAskTutor={handleAskTutor}
        />
      )}

      {activeSection === 'ai_importer' &&
        (profile.role === 'teacher' || profile.role === 'admin') && (
          <AiImporterView
            profile={profile}
            classes={classes}
            onPublished={loadWorkspaceData}
            onNavigate={setActiveSection}
          />
        )}

      {activeSection === 'grading' &&
        (profile.role === 'teacher' || profile.role === 'admin') && (
          <GradingQueueView submissions={submissions} onRefresh={loadWorkspaceData} />
        )}

      {activeSection === 'analytics' && (
        <AnalyticsView
          profile={profile}
          exams={exams}
          submissions={submissions}
          onReviewExam={handleStartExam}
          onAskTutor={handleAskTutor}
        />
      )}

      {activeSection === 'ai_tutor' && (
        <AiTutorView
          profile={profile}
          initialPrompt={tutorInitialPrompt}
          onConsumeInitialPrompt={() => setTutorInitialPrompt(null)}
        />
      )}

      {activeSection === 'admin_users' && profile.role === 'admin' && (
        <AdminUsersView currentAdmin={profile} />
      )}
    </AppShell>
  );
}
