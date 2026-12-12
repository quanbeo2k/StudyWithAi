# StudyAI Security Specification & Threat Model

## 1. Data Invariants
1. **Role Integrity**: A newly registered user can only initialize their `/users/{uid}` profile with `role == 'student'` (unless they are the bootstrapped Admin email `nghedeptrai837@gmail.com` with `email_verified == true`). Only Admins can change `role` or `isActive`.
2. **PII Isolation**: User email addresses reside exclusively in `/users/{uid}/private/info` and are accessible only to the owner or an Admin.
3. **Classroom Master Gate**: Access to exams, assignments, and exam questions for a class is derived strictly from `/classes/{classId}/members/{uid}` or classroom ownership (`teacherId == uid`).
4. **Terminal Exam Submission Lock**: Once an `/submissions/{submissionId}` document transitions from `in_progress` to `submitted` or `graded`, the student can no longer modify answers or scores. Only the exam's teacher or an Admin can grade essay scores and feedback.
5. **Temporal Integrity**: All `createdAt`, `updatedAt`, `joinedAt`, and `startedAt` fields must equal `request.time` at write time and `createdAt`/`startedAt` are immutable on update.
6. **AI Import Staging Isolation**: `/importDrafts/{draftId}` documents are strictly private to the creating teacher or Admin until manually confirmed and published as an Exam.

## 2. The "Dirty Dozen" Attack Payloads
1. **Self-Promotion on Signup**: User creates `/users/u1` with `{ role: "admin" }` or `{ role: "teacher" }` -> `PERMISSION_DENIED`.
2. **Shadow Role Escalation on Update**: Student updates `/users/u1` with `{ displayName: "Hack", role: "admin" }` -> `PERMISSION_DENIED`.
3. **Ghost Field Injection**: Teacher creates `/classes/c1` with extra field `isVerifiedSystem: true` -> `PERMISSION_DENIED`.
4. **Email Spoofing Admin Bypass**: Attacker with unverified email `nghedeptrai837@gmail.com` (`email_verified: false`) attempts to read `/users/other/private/info` -> `PERMISSION_DENIED`.
5. **PII Blanket Read**: Student attempts `get` on `/users/teacher1/private/info` -> `PERMISSION_DENIED`.
6. **Join Code Scraping**: Student runs `list` query on `/classCodes` -> `PERMISSION_DENIED`.
7. **ID Poisoning**: User creates `/questions/<1500-char-id>` -> `PERMISSION_DENIED`.
8. **Post-Submit Score Tampering**: Student updates `/submissions/sub1` after `status == 'submitted'` to set `autoScore: 100` -> `PERMISSION_DENIED`.
9. **Unauthorized Exam Access**: Unenrolled student attempts to read `/exams/e1/questions/q1` -> `PERMISSION_DENIED`.
10. **Client Timestamp Forgery**: Teacher creates `/exams/e1` with `createdAt: Timestamp(2020-01-01)` instead of `request.time` -> `PERMISSION_DENIED`.
11. **Draft Exam Theft**: Student attempts to read `/importDrafts/d1` -> `PERMISSION_DENIED`.
12. **Tutor Session Cross-Read**: User B attempts to list or read `/tutorSessions/s1/messages/m1` owned by User A -> `PERMISSION_DENIED`.
