import React, { useState } from 'react';
import {
  createUserWithEmailAndPassword,
  sendEmailVerification,
  sendPasswordResetEmail,
  signInWithEmailAndPassword,
  signInWithPopup,
  signOut,
  updateProfile,
  type User,
} from 'firebase/auth';
import { CheckCircle2, KeyRound, Mail, Moon, RefreshCw, ShieldAlert, Sun } from 'lucide-react';
import { auth, googleProvider } from '../firebase';

interface AuthViewProps {
  darkMode: boolean;
  onToggleDarkMode: () => void;
  unverifiedUser?: User | null;
  onVerificationReloaded?: () => void;
}

export function AuthView({
  darkMode,
  onToggleDarkMode,
  unverifiedUser,
  onVerificationReloaded,
}: AuthViewProps) {
  const [mode, setMode] = useState<'login' | 'register' | 'reset'>('login');
  const [displayName, setDisplayName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [loading, setLoading] = useState(false);
  const [errorMsg, setErrorMsg] = useState('');
  const [infoMsg, setInfoMsg] = useState('');
  const [showEmailSetupHint, setShowEmailSetupHint] = useState(false);

  const mapAuthError = (err: unknown): string => {
    const code = (err as { code?: string })?.code || '';
    if (code === 'auth/operation-not-allowed') {
      setShowEmailSetupHint(true);
      return 'Phương thức Email/Mật khẩu chưa được bật trong Firebase Console. Bạn có thể bật trong Authentication > Sign-in method hoặc đăng nhập nhanh bằng Google bên dưới.';
    }
    if (code === 'auth/invalid-credential' || code === 'auth/wrong-password' || code === 'auth/user-not-found') {
      return 'Email hoặc mật khẩu không chính xác.';
    }
    if (code === 'auth/email-already-in-use') {
      return 'Địa chỉ email này đã được đăng ký. Vui lòng chuyển sang đăng nhập.';
    }
    if (code === 'auth/weak-password') {
      return 'Mật khẩu cần tối thiểu 6 ký tự.';
    }
    if (code === 'auth/invalid-email') {
      return 'Địa chỉ email không đúng định dạng.';
    }
    if (code === 'auth/popup-closed-by-user') {
      return 'Cửa sổ đăng nhập Google đã bị đóng trước khi hoàn tất.';
    }
    return err instanceof Error ? err.message : 'Không thể xác thực tài khoản. Vui lòng thử lại.';
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg('');
    setInfoMsg('');
    setShowEmailSetupHint(false);
    setLoading(true);

    try {
      if (mode === 'login') {
        await signInWithEmailAndPassword(auth, email.trim(), password);
      } else if (mode === 'register') {
        if (!displayName.trim()) {
          setErrorMsg('Vui lòng nhập họ và tên.');
          setLoading(false);
          return;
        }
        const cred = await createUserWithEmailAndPassword(auth, email.trim(), password);
        await updateProfile(cred.user, { displayName: displayName.trim() });
        await sendEmailVerification(cred.user);
        setInfoMsg('Đã tạo tài khoản và gửi email xác minh. Vui lòng kiểm tra hộp thư của bạn.');
      } else {
        await sendPasswordResetEmail(auth, email.trim());
        setInfoMsg('Đã gửi liên kết đặt lại mật khẩu tới email của bạn.');
      }
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  const handleGoogleSignIn = async () => {
    setErrorMsg('');
    setInfoMsg('');
    setLoading(true);
    try {
      await signInWithPopup(auth, googleProvider);
    } catch (err) {
      setErrorMsg(mapAuthError(err));
    } finally {
      setLoading(false);
    }
  };

  if (unverifiedUser) {
    return (
      <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex items-center justify-center p-6">
        <div className="max-w-lg w-full bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-8 space-y-6">
          <div className="flex items-center justify-between">
            <span className="text-lg font-bold text-slate-900 dark:text-white">StudyAI</span>
            <button
              type="button"
              onClick={onToggleDarkMode}
              className="p-2 rounded-lg border border-slate-200 dark:border-slate-700 text-slate-600 dark:text-slate-300"
              aria-label="Đổi giao diện sáng tối"
            >
              {darkMode ? <Sun className="w-4 h-4" /> : <Moon className="w-4 h-4" />}
            </button>
          </div>

          <div className="space-y-2">
            <div className="inline-flex items-center gap-2 text-amber-600 dark:text-amber-400 text-sm font-medium">
              <Mail className="w-4 h-4" />
              <span>Chờ xác minh địa chỉ email</span>
            </div>
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              Xác nhận email để kích hoạt tài khoản
            </h2>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed">
              Chúng tôi đã gửi liên kết xác minh tới{' '}
              <span className="font-semibold text-slate-900 dark:text-white">
                {unverifiedUser.email}
              </span>
              . Sau khi bấm liên kết trong hộp thư, hãy nhấn nút kiểm tra bên dưới để vào hệ thống.
            </p>
          </div>

          {errorMsg && (
            <div className="p-3 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-sm text-red-700 dark:text-red-300">
              {errorMsg}
            </div>
          )}
          {infoMsg && (
            <div className="p-3 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-sm text-emerald-700 dark:text-emerald-300">
              {infoMsg}
            </div>
          )}

          <div className="flex flex-wrap gap-3">
            <button
              type="button"
              disabled={loading}
              onClick={async () => {
                setLoading(true);
                setErrorMsg('');
                try {
                  await unverifiedUser.reload();
                  if (auth.currentUser?.emailVerified) {
                    onVerificationReloaded?.();
                  } else {
                    setErrorMsg('Email vẫn chưa được xác minh. Vui lòng kiểm tra hộp thư hoặc thư mục Spam.');
                  }
                } catch (err) {
                  setErrorMsg(mapAuthError(err));
                } finally {
                  setLoading(false);
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors disabled:opacity-50"
            >
              <CheckCircle2 className="w-4 h-4" />
              <span>Tôi đã xác minh — Kiểm tra lại</span>
            </button>

            <button
              type="button"
              disabled={loading}
              onClick={async () => {
                setLoading(true);
                setErrorMsg('');
                setInfoMsg('');
                try {
                  await sendEmailVerification(unverifiedUser);
                  setInfoMsg('Đã gửi lại email xác minh mới.');
                } catch (err) {
                  setErrorMsg(mapAuthError(err));
                } finally {
                  setLoading(false);
                }
              }}
              className="inline-flex items-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 transition-colors"
            >
              <RefreshCw className="w-4 h-4" />
              <span>Gửi lại email</span>
            </button>

            <button
              type="button"
              onClick={() => signOut(auth)}
              className="px-4 py-2.5 rounded-lg text-sm font-medium text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
            >
              Đăng xuất
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="min-h-screen bg-slate-50 dark:bg-slate-950 flex flex-col">
      <header className="h-16 px-6 border-b border-slate-200 dark:border-slate-800 bg-white dark:bg-slate-900 flex items-center justify-between gap-8">
        <span className="text-lg font-bold tracking-tight text-slate-900 dark:text-white whitespace-nowrap shrink-0">
          StudyAI
        </span>
        <div className="flex items-center gap-3 shrink-0">
          <button
            type="button"
            onClick={onToggleDarkMode}
            className="inline-flex items-center gap-2 px-3 py-1.5 rounded-lg border border-slate-200 dark:border-slate-700 text-xs font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-100 dark:hover:bg-slate-800 whitespace-nowrap shrink-0"
          >
            {darkMode ? <Sun className="w-3.5 h-3.5" /> : <Moon className="w-3.5 h-3.5" />}
            <span>{darkMode ? 'Sáng' : 'Tối'}</span>
          </button>
        </div>
      </header>

      <main className="flex-1 max-w-6xl w-full mx-auto px-4 sm:px-6 py-8 lg:py-12 grid grid-cols-1 lg:grid-cols-12 gap-8 items-stretch">
        {/* Left Academic Editorial Panel */}
        <section className="lg:col-span-6 flex flex-col justify-between bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl overflow-hidden">
          <div className="p-6 sm:p-8 space-y-4">
            <p className="text-xs font-medium text-indigo-600 dark:text-indigo-400">
              Nền tảng học tập &amp; khảo thí thông minh
            </p>
            <h1 className="text-2xl sm:text-3xl font-bold text-slate-900 dark:text-white leading-tight">
              Tổ chức thi trực tuyến chuẩn xác với trợ lý Gemini và KaTeX
            </h1>
            <p className="text-sm text-slate-600 dark:text-slate-300 leading-relaxed max-w-prose">
              Số hóa đề thi từ DOCX, PDF, TXT và hình ảnh; kiểm lỗi công thức toán học tự động; chấm điểm tức thì và đồng hành cùng gia sư AI theo từng môn học.
            </p>
            <div className="pt-2 flex flex-wrap items-center gap-3 text-xs text-slate-500 dark:text-slate-400">
              <span>Phân quyền Admin · Giáo viên · Học sinh</span>
              <span aria-hidden="true">·</span>
              <span>Kiểm lỗi KaTeX nghiêm ngặt</span>
              <span aria-hidden="true">·</span>
              <span>Tự lưu bài thi</span>
            </div>
          </div>

          <div className="relative h-64 sm:h-72 lg:flex-1 bg-slate-100 dark:bg-slate-800">
            <img
              src="/src/assets/images/studyai_auth_hero_1797084694457.jpg"
              alt="Không gian học tập và nghiên cứu học thuật StudyAI"
              referrerPolicy="no-referrer"
              className="w-full h-full object-cover"
            />
          </div>
        </section>

        {/* Right Authentication Form */}
        <section className="lg:col-span-6 bg-white dark:bg-slate-900 border border-slate-200 dark:border-slate-800 rounded-xl p-6 sm:p-8 flex flex-col justify-center space-y-6">
          <div className="space-y-1">
            <h2 className="text-xl font-bold text-slate-900 dark:text-white">
              {mode === 'login'
                ? 'Đăng nhập vào StudyAI'
                : mode === 'register'
                  ? 'Đăng ký tài khoản mới'
                  : 'Khôi phục mật khẩu'}
            </h2>
            <p className="text-xs text-slate-500 dark:text-slate-400">
              Tài khoản mới mặc định mang vai trò Học sinh; Quản trị viên sẽ cấp quyền Giáo viên khi cần.
            </p>
          </div>

          <div className="flex items-center gap-1 p-1 bg-slate-100 dark:bg-slate-800 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setMode('login');
                setErrorMsg('');
                setInfoMsg('');
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'login'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              Đăng nhập
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('register');
                setErrorMsg('');
                setInfoMsg('');
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'register'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              Đăng ký
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('reset');
                setErrorMsg('');
                setInfoMsg('');
              }}
              className={`flex-1 py-2 px-3 text-xs font-medium rounded-md transition-colors whitespace-nowrap ${
                mode === 'reset'
                  ? 'bg-white dark:bg-slate-900 text-slate-900 dark:text-white shadow-sm'
                  : 'text-slate-600 dark:text-slate-300 hover:text-slate-900'
              }`}
            >
              Quên mật khẩu
            </button>
          </div>

          {errorMsg && (
            <div className="p-3.5 rounded-lg bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-900 text-xs text-red-700 dark:text-red-300 space-y-2">
              <div className="flex items-start gap-2">
                <ShieldAlert className="w-4 h-4 shrink-0 mt-0.5" />
                <span>{errorMsg}</span>
              </div>
              {showEmailSetupHint && (
                <div className="pl-6 text-[11px] text-red-600 dark:text-red-300 leading-relaxed">
                  Hướng dẫn bật nhanh: Mở Firebase Console &rarr; Authentication &rarr; Sign-in method &rarr; Add new provider &rarr; chọn Email/Password và bật Enable.
                </div>
              )}
            </div>
          )}

          {infoMsg && (
            <div className="p-3.5 rounded-lg bg-emerald-50 dark:bg-emerald-950/40 border border-emerald-200 dark:border-emerald-900 text-xs text-emerald-700 dark:text-emerald-300">
              {infoMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'register' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Họ và tên
                </label>
                <input
                  type="text"
                  required
                  value={displayName}
                  onChange={(e) => setDisplayName(e.target.value)}
                  placeholder="Ví dụ: Nguyễn Minh Anh"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            <div>
              <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                Địa chỉ Email
              </label>
              <input
                type="email"
                required
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder="tenban@truonghoc.edu.vn"
                className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
              />
            </div>

            {mode !== 'reset' && (
              <div>
                <label className="block text-xs font-medium text-slate-700 dark:text-slate-300 mb-1.5">
                  Mật khẩu
                </label>
                <input
                  type="password"
                  required
                  minLength={6}
                  value={password}
                  onChange={(e) => setPassword(e.target.value)}
                  placeholder="Tối thiểu 6 ký tự"
                  className="w-full px-3.5 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm focus:outline-none focus:ring-2 focus:ring-indigo-500"
                />
              </div>
            )}

            <button
              type="submit"
              disabled={loading}
              className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg bg-indigo-600 text-white text-sm font-medium hover:bg-indigo-700 transition-colors disabled:opacity-50"
            >
              <KeyRound className="w-4 h-4" />
              <span>
                {loading
                  ? 'Đang xử lý...'
                  : mode === 'login'
                    ? 'Đăng nhập bằng Email'
                    : mode === 'register'
                      ? 'Tạo tài khoản'
                      : 'Gửi email khôi phục'}
              </span>
            </button>
          </form>

          <div className="relative flex items-center py-1">
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
            <span className="shrink-0 mx-3 text-xs text-slate-400">hoặc</span>
            <div className="flex-grow border-t border-slate-200 dark:border-slate-800" />
          </div>

          <button
            type="button"
            disabled={loading}
            onClick={handleGoogleSignIn}
            className="w-full inline-flex items-center justify-center gap-2 px-4 py-2.5 rounded-lg border border-slate-200 dark:border-slate-700 bg-white dark:bg-slate-950 text-sm font-medium text-slate-700 dark:text-slate-200 hover:bg-slate-50 dark:hover:bg-slate-800 transition-colors disabled:opacity-50"
          >
            <span>Đăng nhập nhanh bằng Google</span>
          </button>
        </section>
      </main>
    </div>
  );
}
