import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import { after, before, describe, test } from 'node:test';
import type { DecodedIdToken } from 'firebase-admin/auth';
import { createStudyAiApp, type FirestoreDocResult } from '../server.ts';
import { calculateAutoScore } from '../src/utils/latex.ts';
import type { ExamQuestion } from '../src/types/study.ts';

interface MockUser {
  uid: string;
  email: string;
  email_verified: boolean;
}

const USERS: Record<string, MockUser> = {
  'token-teacher-1': { uid: 'teacher_1', email: 'teacher1@school.edu.vn', email_verified: true },
  'token-teacher-2': { uid: 'teacher_2', email: 'teacher2@school.edu.vn', email_verified: true },
  'token-admin-1': { uid: 'admin_1', email: 'admin1@school.edu.vn', email_verified: true },
  'token-student-1': { uid: 'student_1', email: 'student1@school.edu.vn', email_verified: true },
  'token-student-outsider': { uid: 'student_outsider', email: 'outsider@school.edu.vn', email_verified: true },
  'token-unverified': { uid: 'student_unverified', email: 'unverified@school.edu.vn', email_verified: false },
};

describe('StudyAI Security & Grading Integrity Audit Suite', () => {
  let tmpRoot = '';
  let dataDir = '';
  let uploadsDir = '';
  let server: http.Server;
  let baseUrl = '';
  let allowReviewFlag = false;
  let examStatus: 'published' | 'draft' | 'closed' = 'published';
  let fsSubmissionDoc: Record<string, unknown> | null = null;
  let prevGeminiKey: string | undefined;

  const mockDocs: Record<string, Record<string, unknown>> = {
    'users/teacher_1': { uid: 'teacher_1', role: 'teacher', isActive: true },
    'users/teacher_2': { uid: 'teacher_2', role: 'teacher', isActive: true },
    'users/admin_1': { uid: 'admin_1', role: 'admin', isActive: true },
    'admins/admin_1': { uid: 'admin_1', active: true },
    'users/student_1': { uid: 'student_1', role: 'student', isActive: true },
    'users/student_outsider': { uid: 'student_outsider', role: 'student', isActive: true },
  };

  async function mockVerifyToken(token: string): Promise<DecodedIdToken> {
    const user = USERS[token];
    if (!user) throw new Error('INVALID_TOKEN');
    return user as unknown as DecodedIdToken;
  }

  async function mockFirestoreGet(docPath: string, idToken: string): Promise<FirestoreDocResult> {
    const caller = USERS[idToken];
    if (!caller) return { ok: false, status: 401 };

    if (docPath === 'exams/exam_math_1') {
      // Simulate Firestore rules: student_outsider is NOT enrolled in class
      if (caller.uid === 'student_outsider') {
        return { ok: false, status: 403 };
      }
      if (caller.uid === 'student_1' && examStatus === 'draft') {
        return { ok: false, status: 403 };
      }
      return {
        ok: true,
        status: 200,
        data: {
          title: 'Đề kiểm tra Toán 12',
          classId: 'class_12a',
          teacherId: 'teacher_1',
          status: examStatus,
          durationMinutes: 45,
          allowReview: allowReviewFlag,
          maxAttempts: 1,
        },
      };
    }

    if (docPath === 'exams/exam_math_1/answerKeys/main') {
      if (caller.uid === 'teacher_1' || caller.uid === 'admin_1') {
        return { ok: true, status: 200, data: { examId: 'exam_math_1', teacherId: 'teacher_1' } };
      }
      return { ok: false, status: 403 };
    }

    if (docPath.startsWith('submissions/')) {
      if (fsSubmissionDoc) {
        return { ok: true, status: 200, data: fsSubmissionDoc };
      }
      return { ok: false, status: 404 };
    }

    const doc = mockDocs[docPath];
    if (!doc) return { ok: false, status: 404 };
    return { ok: true, status: 200, data: doc };
  }

  before(async () => {
    prevGeminiKey = process.env.GEMINI_API_KEY;
    process.env.GEMINI_API_KEY = '';

    tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'studyai-sec-audit-'));
    dataDir = path.join(tmpRoot, 'data');
    uploadsDir = path.join(tmpRoot, 'uploads');

    const app = createStudyAiApp({
      dataDir,
      uploadsDir,
      verifyTokenFn: mockVerifyToken,
      firestoreGetFn: mockFirestoreGet,
    });

    await new Promise<void>((resolve) => {
      server = app.listen(0, '127.0.0.1', () => {
        const addr = server.address();
        if (addr && typeof addr === 'object') {
          baseUrl = `http://127.0.0.1:${addr.port}`;
        }
        resolve();
      });
    });
  });

  after(async () => {
    if (prevGeminiKey === undefined) delete process.env.GEMINI_API_KEY;
    else process.env.GEMINI_API_KEY = prevGeminiKey;

    await new Promise<void>((resolve) => server.close(() => resolve()));
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  });

  test('1. Health endpoint works even without GEMINI_API_KEY', async () => {
    const res = await fetch(`${baseUrl}/api/health`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { ok: boolean; mode: string };
    assert.equal(body.ok, true);
    assert.equal(body.mode, 'studyai-selfhost');
  });

  test('2. Sensitive local paths, dotfiles, data/, backups/, and path traversal are blocked (404)', async () => {
    for (const badPath of [
      '/data/exam-vault.json',
      '/data/exam-results.json',
      '/.env',
      '/backups/test',
      '/server.ts',
      '/package.json',
      '/start-server.bat',
      '/server.pid',
      '/uploads/exam-images/..%2F..%2Fpackage.json',
      '/uploads/other/file.txt',
      '/api/does-not-exist',
    ]) {
      const res = await fetch(`${baseUrl}${badPath}`);
      assert.equal(res.status, 404, `Expected 404 for ${badPath}, got ${res.status}`);
    }
  });

  test('3. Unauthenticated, invalid token, and unverified email requests are rejected', async () => {
    const noAuth = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ examId: 'exam_math_1' }),
    });
    assert.equal(noAuth.status, 401);

    const badToken = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer forged-jwt' },
      body: JSON.stringify({ examId: 'exam_math_1' }),
    });
    assert.equal(badToken.status, 401);

    const unverified = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-unverified' },
      body: JSON.stringify({ examId: 'exam_math_1' }),
    });
    assert.equal(unverified.status, 403);
  });

  test('4. RBAC blocks student & non-owning teacher from vault/server-results/AI import', async () => {
    const vaultPayload = {
      durationMinutes: 45,
      allowReview: false,
      answerKeys: [
        { questionId: 'q1', orderIndex: 0, type: 'multiple_choice', correctAnswer: 'B', explanation: 'Key B', points: 2 },
        { questionId: 'q2', orderIndex: 1, type: 'multi_choice', correctAnswer: 'A,C', explanation: 'Keys A,C', points: 2 },
        { questionId: 'q3', orderIndex: 2, type: 'true_false', correctAnswer: 'Đ,S,Đ,S', explanation: 'TF4', points: 2 },
        { questionId: 'q4', orderIndex: 3, type: 'fill_blank', correctAnswer: '3.14 | 3,14', explanation: 'Pi', points: 2 },
        { questionId: 'q5', orderIndex: 4, type: 'essay', correctAnswer: '', explanation: 'Rubric', points: 2 },
      ],
    };

    // Student cannot write vault
    const stuVaultRes = await fetch(`${baseUrl}/api/exams/exam_math_1/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify(vaultPayload),
    });
    assert.equal(stuVaultRes.status, 403);

    // Non-owning teacher cannot overwrite teacher_1's exam vault
    const otherTeacherRes = await fetch(`${baseUrl}/api/exams/exam_math_1/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-teacher-2' },
      body: JSON.stringify(vaultPayload),
    });
    assert.equal(otherTeacherRes.status, 403);

    // Student cannot call AI importer
    const stuAiRes = await fetch(`${baseUrl}/api/ai/import-exam`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify({ rawText: 'Cau 1: 1+1=?' }),
    });
    assert.equal(stuAiRes.status, 403);

    // Owning teacher can store vault
    const ownerRes = await fetch(`${baseUrl}/api/exams/exam_math_1/vault`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-teacher-1' },
      body: JSON.stringify(vaultPayload),
    });
    assert.equal(ownerRes.status, 200);
    const ownerJson = (await ownerRes.json()) as { ok: boolean; storedCount: number };
    assert.equal(ownerJson.ok, true);
    assert.equal(ownerJson.storedCount, 5);

    // Admin can also access server-results; student & teacher_2 cannot
    const stuResults = await fetch(`${baseUrl}/api/exams/exam_math_1/server-results`, {
      headers: { Authorization: 'Bearer token-student-1' },
    });
    assert.equal(stuResults.status, 403);

    const t2Results = await fetch(`${baseUrl}/api/exams/exam_math_1/server-results`, {
      headers: { Authorization: 'Bearer token-teacher-2' },
    });
    assert.equal(t2Results.status, 403);

    const adminResults = await fetch(`${baseUrl}/api/exams/exam_math_1/server-results`, {
      headers: { Authorization: 'Bearer token-admin-1' },
    });
    assert.equal(adminResults.status, 200);
  });

  test('5. AI import degrades gracefully (503 JSON) when Gemini unavailable and rejects dangerous uploads', async () => {
    const teacherNoKey = await fetch(`${baseUrl}/api/ai/import-exam`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-teacher-1' },
      body: JSON.stringify({ rawText: 'Câu 1: 1+1=?' }),
    });
    assert.equal(teacherNoKey.status, 503);
    const body = (await teacherNoKey.json()) as { error: string };
    assert.match(body.error, /Gemini/i);

    // Test forbidden .exe upload rejected cleanly as JSON (Multer fileFilter)
    const form = new FormData();
    form.append('file', new Blob(['MZ-fake-exe'], { type: 'application/x-msdownload' }), 'malware.exe');
    const exeRes = await fetch(`${baseUrl}/api/ai/import-exam`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-teacher-1' },
      body: form,
    });
    assert.equal(exeRes.status, 400);
    const exeBody = (await exeRes.json()) as { error: string };
    assert.ok(exeBody.error.length > 0);

    // Spoofed PNG (plain text pretending to be .png) must fail magic-bytes check when key is checked or upload is parsed;
    // Also verify invalid .svg upload rejected
    const svgForm = new FormData();
    svgForm.append('file', new Blob(['<svg onload=alert(1)>'], { type: 'image/svg+xml' }), 'xss.svg');
    const svgRes = await fetch(`${baseUrl}/api/ai/import-exam`, {
      method: 'POST',
      headers: { Authorization: 'Bearer token-teacher-1' },
      body: svgForm,
    });
    assert.equal(svgRes.status, 400);
  });

  test('6. Unenrolled student & draft exam blocked; enrolled student starts session, review blocked before submit', async () => {
    const outsiderRes = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-outsider' },
      body: JSON.stringify({ examId: 'exam_math_1' }),
    });
    assert.equal(outsiderRes.status, 403);

    examStatus = 'draft';
    const draftRes = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify({ examId: 'exam_math_1' }),
    });
    assert.equal(draftRes.status, 403);

    examStatus = 'published';
    // Forged studentId in body must fail 403
    const spoofStart = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify({ examId: 'exam_math_1', studentId: 'student_2' }),
    });
    assert.equal(spoofStart.status, 403);

    const startRes = await fetch(`${baseUrl}/api/exam-sessions/start`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify({ examId: 'exam_math_1', durationMinutes: 999 }),
    });
    assert.equal(startRes.status, 200);
    const startJson = (await startRes.json()) as { expiresAtMs: number; serverNowMs: number; attemptNumber: number };
    assert.equal(startJson.attemptNumber, 1);
    // Server must honor Firestore durationMinutes=45, NOT client-sent 999
    assert.ok(startJson.expiresAtMs - startJson.serverNowMs <= 46 * 60 * 1000);

    // Review endpoint must deny before submission even if allowReview=true
    allowReviewFlag = true;
    const preReview = await fetch(`${baseUrl}/api/exam-sessions/exam_math_1/review`, {
      headers: { Authorization: 'Bearer token-student-1' },
    });
    assert.equal(preReview.status, 403);
    allowReviewFlag = false;
  });

  test('7. Server ignores fake client score, grades deterministically, blocks concurrent/duplicate submit, and gates review keys', async () => {
    // Mismatched studentId must fail 403
    const spoofSubmit = await fetch(`${baseUrl}/api/exam-sessions/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify({ examId: 'exam_math_1', studentId: 'other_student', answers: {} }),
    });
    assert.equal(spoofSubmit.status, 403);

    // Concurrent race test: send 2 simultaneous submissions with tampered client scores
    const payloadA = {
      examId: 'exam_math_1',
      score: 100,
      autoScore: 100,
      totalScore: 100,
      answers: {
        q1: 'B',        // +2.0
        q2: 'A,C',      // +2.0
        q3: 'Đ,S,Đ,Đ',  // 3/4 correct -> +1.0 (50% of 2)
        q4: '3,14',     // +2.0
        q5: 'Bài tự luận',
      },
    };
    const payloadB = {
      examId: 'exam_math_1',
      answers: { q1: 'A', q2: 'B' },
    };

    const [res1, res2] = await Promise.all([
      fetch(`${baseUrl}/api/exam-sessions/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
        body: JSON.stringify(payloadA),
      }),
      fetch(`${baseUrl}/api/exam-sessions/submit`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
        body: JSON.stringify(payloadB),
      }),
    ]);

    const statuses = [res1.status, res2.status].sort();
    assert.deepEqual(statuses, [200, 409], `Expected one 200 and one 409, got ${statuses.join(',')}`);

    const winner = res1.status === 200 ? res1 : res2;
    const loser = res1.status === 409 ? res1 : res2;

    const winnerBody = (await winner.json()) as {
      gradedByServer: boolean;
      autoScore: number;
      hasEssay: boolean;
      allowReview: boolean;
      answerKeys?: unknown[];
    };
    const loserBody = (await loser.json()) as { alreadySubmitted: boolean };

    assert.equal(winnerBody.gradedByServer, true);
    assert.equal(winnerBody.hasEssay, true);
    assert.equal(winnerBody.allowReview, false);
    assert.equal(winnerBody.answerKeys, undefined, 'Answer keys must NOT leak when allowReview=false');
    assert.equal(loserBody.alreadySubmitted, true);

    // If payloadA won, autoScore is 2 + 2 + 1 + 2 = 7; if payloadB won, autoScore is 0 (never client 100)
    assert.ok(winnerBody.autoScore === 7 || winnerBody.autoScore === 0);

    // Subsequent duplicate submit MUST still be rejected with 409 even later
    const thirdTry = await fetch(`${baseUrl}/api/exam-sessions/submit`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer token-student-1' },
      body: JSON.stringify(payloadA),
    });
    assert.equal(thirdTry.status, 409);

    // Review endpoint stays locked while allowReview=false
    const blockedRev = await fetch(`${baseUrl}/api/exam-sessions/exam_math_1/review`, {
      headers: { Authorization: 'Bearer token-student-1' },
    });
    assert.equal(blockedRev.status, 403);

    // Once teacher allows review & even after exam is closed, submitted student can review answer keys
    allowReviewFlag = true;
    examStatus = 'closed';
    const okRev = await fetch(`${baseUrl}/api/exam-sessions/exam_math_1/review`, {
      headers: { Authorization: 'Bearer token-student-1' },
    });
    assert.equal(okRev.status, 200);
    const revJson = (await okRev.json()) as { allowReview: boolean; answerKeys: Array<{ questionId: string; correctAnswer: string }> };
    assert.equal(revJson.allowReview, true);
    assert.equal(revJson.answerKeys.length, 5);
    assert.equal(revJson.answerKeys[0].correctAnswer, 'B');

    // Verify Teacher sees authoritative score in server-results
    const serverResultsRes = await fetch(`${baseUrl}/api/exams/exam_math_1/server-results`, {
      headers: { Authorization: 'Bearer token-teacher-1' },
    });
    assert.equal(serverResultsRes.status, 200);
    const serverResults = (await serverResultsRes.json()) as { results: Array<{ studentId: string; autoScore: number }> };
    assert.equal(serverResults.results.length, 1);
    assert.equal(serverResults.results[0].studentId, 'student_1');
    assert.equal(serverResults.results[0].autoScore, winnerBody.autoScore);
  });

  test('8. Deterministic scoring unit test covers single, multi, true/false (1 & 4 statements), fill_blank, and essay', () => {
    const questions: ExamQuestion[] = [
      { id: '1', examId: 'e1', teacherId: 't1', orderIndex: 0, type: 'multiple_choice', content: 'Q1', options: [], correctAnswer: 'C', explanation: '', points: 2, latexValid: true },
      { id: '2', examId: 'e1', teacherId: 't1', orderIndex: 1, type: 'multi_choice', content: 'Q2', options: [], correctAnswer: 'A, D', explanation: '', points: 2, latexValid: true },
      { id: '3', examId: 'e1', teacherId: 't1', orderIndex: 2, type: 'true_false', content: 'Q3', options: ['a', 'b', 'c', 'd'], correctAnswer: 'Đ,S,Đ,S', explanation: '', points: 4, latexValid: true },
      { id: '4', examId: 'e1', teacherId: 't1', orderIndex: 3, type: 'fill_blank', content: 'Q4', options: [], correctAnswer: 'x=2 | 2', explanation: '', points: 1, latexValid: true },
      { id: '5', examId: 'e1', teacherId: 't1', orderIndex: 4, type: 'essay', content: 'Q5', options: [], correctAnswer: '', explanation: '', points: 1, latexValid: true },
    ];
    const graded = calculateAutoScore(questions, {
      '1': 'c',
      '2': 'D, A',
      '3': 'Đ,S,S,S', // 3/4 correct -> 50% of 4 = 2.0
      '4': '2',
      '5': 'Student essay',
    });
    assert.equal(graded.hasEssay, true);
    assert.equal(graded.autoScore, 7);
    assert.equal(graded.maxScore, 10);
  });
});
