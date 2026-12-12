import React, { useEffect, useRef, useState } from 'react';
import {
  collection,
  doc,
  getDocs,
  limit,
  orderBy,
  query,
  serverTimestamp,
  setDoc,
  updateDoc,
  where,
} from 'firebase/firestore';
import { MessageSquarePlus, Send } from 'lucide-react';
import { auth, db, handleFirestoreError, OperationType } from '../firebase';
import { MathText } from '../components/MathText';
import type { TutorMessage, TutorSession, UserProfile } from '../types/study';
import { SUBJECT_OPTIONS } from '../types/study';

interface AiTutorViewProps {
  profile: UserProfile;
  initialPrompt?: { text: string; subject: string } | null;
  onConsumeInitialPrompt?: () => void;
}

export function AiTutorView({
  profile,
  initialPrompt,
  onConsumeInitialPrompt,
}: AiTutorViewProps) {
  const [sessions, setSessions] = useState<TutorSession[]>([]);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [messages, setMessages] = useState<TutorMessage[]>([]);
  const [subject, setSubject] = useState(initialPrompt?.subject || SUBJECT_OPTIONS[0]);
  const [inputText, setInputText] = useState(initialPrompt?.text || '');
  const [streamingText, setStreamingText] = useState('');
  const [sending, setSending] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');

  const bottomRef = useRef<HTMLDivElement>(null);

  useEffect(() => {
    if (initialPrompt) {
      setSubject(initialPrompt.subject || SUBJECT_OPTIONS[0]);
      setInputText(initialPrompt.text);
      onConsumeInitialPrompt?.();
    }
  }, [initialPrompt, onConsumeInitialPrompt]);

  useEffect(() => {
    let active = true;
    async function loadSessions() {
      try {
        const snap = await getDocs(
          query(
            collection(db, 'tutorSessions'),
            where('userId', '==', profile.uid),
            limit(30),
          ),
        );
        const list = snap.docs
          .map((d) => ({ id: d.id, ...(d.data() as Omit<TutorSession, 'id'>) }))
          .sort((a, b) => {
            const ta = (a.updatedAt as { toMillis?: () => number })?.toMillis?.() ?? 0;
            const tb = (b.updatedAt as { toMillis?: () => number })?.toMillis?.() ?? 0;
            return tb - ta;
          });
        if (!active) return;
        setSessions(list);
        if (list.length > 0 && !activeSessionId) {
          setActiveSessionId(list[0].id);
        }
      } catch (error) {
        handleFirestoreError(error, OperationType.LIST, 'tutorSessions');
      }
    }
    loadSessions();
    return () => {
      active = false;
    };
  }, [profile.uid, activeSessionId]);

  useEffect(() => {
    if (!activeSessionId) {
      setMessages([]);
      return;
    }
    let active = true;
    async function loadMessages() {
      try {
        const snap = await getDocs(
          query(
            collection(db, 'tutorSessions', activeSessionId!, 'messages'),
            orderBy('createdAt', 'asc'),
            limit(80),
          ),
        );
        if (!active) return;
        setMessages(
          snap.docs.map((d) => ({ id: d.id, ...(d.data() as Omit<TutorMessage, 'id'>) })),
        );
      } catch (error) {
        handleFirestoreError(
          error,
          OperationType.LIST,
          `tutorSessions/${activeSessionId}/messages`,
        );
      }
    }
    loadMessages();
    return () => {
      active = false;
    };
  }, [activeSessionId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [messages, streamingText]);

  const startNewSession = () => {
    setActiveSessionId(null);
    setMessages([]);
    setStreamingText('');
    setErrorMsg('');
  };

  const handleSend = async (e: React.FormEvent) => {
    e.preventDefault();
    const promptText = inputText.trim();
    if (!promptText || sending) return;

    setSending(true);
    setErrorMsg('');
    setInputText('');
    setStreamingText('');

    let sessionId = activeSessionId;
    try {
      const now = serverTimestamp();
      if (!sessionId) {
        sessionId = `tut_${Date.now()}`;
        const title = promptText.slice(0, 60) + (promptText.length > 60 ? '...' : '');
        await setDoc(doc(db, 'tutorSessions', sessionId), {
          userId: profile.uid,
          title,
          subject,
          createdAt: now,
          updatedAt: now,
        });
        setActiveSessionId(sessionId);
        setSessions((prev) => [
          { id: sessionId!, userId: profile.uid, title, subject },
          ...prev,
        ]);
      } else {
        await updateDoc(doc(db, 'tutorSessions', sessionId), {
          subject,
          updatedAt: now,
        });
      }

      const userMsgId = `msg_${Date.now()}_u`;
      await setDoc(doc(db, 'tutorSessions', sessionId, 'messages', userMsgId), {
        sessionId,
        userId: profile.uid,
        sender: 'user',
        content: promptText.slice(0, 16000),
        createdAt: serverTimestamp(),
      });

      const localUserMsg: TutorMessage = {
        id: userMsgId,
        sessionId,
        userId: profile.uid,
        sender: 'user',
        content: promptText,
      };
      setMessages((prev) => [...prev, localUserMsg]);

      const token = await auth.currentUser?.getIdToken();
      if (!token) throw new Error('Phiên đăng nhập không hợp lệ.');

      const res = await fetch('/api/ai/tutor', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({
          history: messages.slice(-8).map((m) => ({ sender: m.sender, content: m.content })),
          message: promptText,
          subject,
        }),
      });

      if (!res.ok) {
        const errData = (await res.json().catch(() => ({}))) as { error?: string };
        throw new Error(errData.error || 'Không thể kết nối Gia sư AI.');
      }

      const reader = res.body?.getReader();
      const decoder = new TextDecoder();
      let fullReply = '';
      let buffer = '';

      if (reader) {
        while (true) {
          const { done, value } = await reader.read();
          if (done) break;
          buffer += decoder.decode(value, { stream: true });
          const lines = buffer.split('\n');
          buffer = lines.pop() || '';
          for (const line of lines) {
            const trimmed = line.trim();
            if (!trimmed.startsWith('data:')) continue;
            const payload = trimmed.slice(5).trim();
            if (payload === '[DONE]') continue;
            try {
              const parsed = JSON.parse(payload) as { text?: string; error?: string };
              if (parsed.error) throw new Error(parsed.error);
              if (parsed.text) {
                fullReply += parsed.text;
                setStreamingText(fullReply);
              }
            } catch {
              // ignore incomplete JSON lines
            }
          }
        }
      }

      if (fullReply.trim()) {
        const aiMsgId = `msg_${Date.now()}_a`;
        await setDoc(doc(db, 'tutorSessions', sessionId, 'messages', aiMsgId), {
          sessionId,
          userId: profile.uid,
          sender: 'assistant',
          content: fullReply.slice(0, 16000),
          createdAt: serverTimestamp(),
        });
        setMessages((prev) => [
          ...prev,
          {
            id: aiMsgId,
            sessionId: sessionId!,
            userId: profile.uid,
            sender: 'assistant',
            content: fullReply,
          },
        ]);
      }
      setStreamingText('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Lỗi khi trao đổi với Gia sư AI.');
    } finally {
      setSending(false);
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-12 gap-6 items-start">
      {/* Left Conversation History */}
      <aside className="lg:col-span-4 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-5 space-y-4">
        <div className="flex items-center gap-3 pb-3 border-b border-slate-100 dark:border-slate-800">
          <img
            src="/src/assets/images/studyai_tutor_avatar_1797084693229.jpg"
            alt="Biểu tượng Gia sư StudyAI"
            referrerPolicy="no-referrer"
            className="w-10 h-10 rounded-lg object-cover shrink-0"
          />
          <div className="min-w-0">
            <h2 className="text-sm font-bold text-slate-900 dark:text-white truncate">
              Gia sư AI StudyAI
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400 truncate">
              Giải đáp từng bước chuẩn KaTeX
            </p>
          </div>
        </div>

        <button
          type="button"
          onClick={startNewSession}
          className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700"
        >
          <MessageSquarePlus className="w-4 h-4" />
          <span>Cuộc trò chuyện mới</span>
        </button>

        <div className="space-y-1 max-h-96 overflow-y-auto">
          {sessions.length === 0 ? (
            <p className="text-xs text-slate-500 py-4 text-center">
              Chưa có lịch sử trò chuyện.
            </p>
          ) : (
            sessions.map((s) => (
              <button
                key={s.id}
                type="button"
                onClick={() => {
                  setActiveSessionId(s.id);
                  setSubject(s.subject || SUBJECT_OPTIONS[0]);
                }}
                className={`w-full text-left px-3 py-2.5 rounded-lg text-xs transition-colors ${
                  activeSessionId === s.id
                    ? 'bg-indigo-50 dark:bg-indigo-950/60 text-indigo-700 dark:text-indigo-300 font-medium'
                    : 'text-slate-600 dark:text-slate-300 hover:bg-slate-50 dark:hover:bg-slate-800/50'
                }`}
              >
                <p className="truncate">{s.title}</p>
                <p className="text-[11px] text-slate-400 mt-0.5">{s.subject}</p>
              </button>
            ))
          )}
        </div>
      </aside>

      {/* Right Chat Stream */}
      <section className="lg:col-span-8 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl flex flex-col h-[calc(100vh-11rem)] min-h-[520px]">
        <div className="px-5 py-3.5 border-b border-slate-200 dark:border-slate-800 flex items-center justify-between gap-4">
          <span className="text-sm font-semibold text-slate-900 dark:text-white">
            Phòng học cùng Gia sư AI
          </span>
          <select
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-xs"
          >
            {SUBJECT_OPTIONS.map((s) => (
              <option key={s} value={s}>
                {s}
              </option>
            ))}
          </select>
        </div>

        <div className="flex-1 overflow-y-auto p-5 space-y-4">
          {messages.length === 0 && !streamingText && (
            <div className="py-12 text-center space-y-4 max-w-md mx-auto">
              <p className="text-sm text-slate-600 dark:text-slate-300">
                Đặt câu hỏi về bất kỳ bài tập Toán, Lý, Hóa, Ngữ văn hay Tiếng Anh nào để nhận hướng dẫn giải từng bước.
              </p>
              <div className="flex flex-wrap justify-center gap-2">
                {[
                  'Hướng dẫn mình cách tìm cực trị hàm số bậc ba bằng đạo hàm',
                  'Giải thích định luật bảo toàn cơ năng kèm ví dụ có công thức',
                  'Cách phân biệt các thì quá khứ đơn và hiện tại hoàn thành',
                ].map((sample) => (
                  <button
                    key={sample}
                    type="button"
                    onClick={() => setInputText(sample)}
                    className="px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 text-left"
                  >
                    {sample}
                  </button>
                ))}
              </div>
            </div>
          )}

          {messages.map((m) => (
            <div
              key={m.id}
              className={`flex ${m.sender === 'user' ? 'justify-end' : 'justify-start'}`}
            >
              <div
                className={`max-w-[85%] rounded-xl px-4 py-3 text-sm ${
                  m.sender === 'user'
                    ? 'bg-indigo-600 text-white'
                    : 'bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100'
                }`}
              >
                <MathText text={m.content} />
              </div>
            </div>
          ))}

          {streamingText && (
            <div className="flex justify-start">
              <div className="max-w-[85%] rounded-xl px-4 py-3 text-sm bg-slate-50 dark:bg-slate-950 border border-slate-200 dark:border-slate-800 text-slate-900 dark:text-slate-100">
                <MathText text={streamingText} />
              </div>
            </div>
          )}
          <div ref={bottomRef} />
        </div>

        {errorMsg && (
          <div className="mx-5 mb-2 p-2.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300">
            {errorMsg}
          </div>
        )}

        <form
          onSubmit={handleSend}
          className="p-4 border-t border-slate-200 dark:border-slate-800 flex items-end gap-3"
        >
          <textarea
            rows={2}
            value={inputText}
            onChange={(e) => setInputText(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) {
                e.preventDefault();
                handleSend(e);
              }
            }}
            placeholder="Nhập câu hỏi hoặc công thức ($x^2 + y^2 = r^2$)..."
            className="flex-1 px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm resize-none focus:outline-none focus:ring-2 focus:ring-indigo-500"
          />
          <button
            type="submit"
            disabled={sending || !inputText.trim()}
            className="inline-flex items-center gap-1.5 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-xs font-medium hover:bg-indigo-700 disabled:opacity-50 shrink-0"
          >
            <Send className="w-4 h-4" />
            <span>{sending ? 'Đang trả lời...' : 'Gửi'}</span>
          </button>
        </form>
      </section>
    </div>
  );
}
