import { useEffect, useState } from 'react';
import {
  Languages,
  Lock,
  Mail,
  Store,
  WifiOff,
} from 'lucide-react';
import type { TranslationStrings } from '../i18n';
import { isSupabaseConfigured } from '../lib/supabaseClient';
import type { Language } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthViewProps {
  lang: Language;
  onToggleLanguage: () => void;
  onSignIn: (email: string, password: string) => Promise<void>;
  onSignUp: (email: string, password: string, shopName: string) => Promise<void>;
  onTryDemo?: () => Promise<void> | void;
  onRequestPasswordReset?: (email: string) => Promise<{ ok: boolean; message: string }>;
  t: TranslationStrings;
}

export function AuthView({
  lang,
  onToggleLanguage,
  onSignIn,
  onSignUp,
  onTryDemo,
  onRequestPasswordReset,
  t,
}: AuthViewProps) {
  const [mode, setMode] = useState<'signin' | 'signup' | 'forgot'>('signin');
  const [shopName, setShopName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  const [isBrowserOnline, setIsBrowserOnline] = useState<boolean>(() =>
    typeof navigator === 'undefined' ? true : navigator.onLine !== false
  );

  useEffect(() => {
    const onOnline = () => setIsBrowserOnline(true);
    const onOffline = () => setIsBrowserOnline(false);
    window.addEventListener('online', onOnline);
    window.addEventListener('offline', onOffline);
    return () => {
      window.removeEventListener('online', onOnline);
      window.removeEventListener('offline', onOffline);
    };
  }, []);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

    if (mode === 'forgot') {
      if (!onRequestPasswordReset) return;
      setSubmitting(true);
      try {
        const res = await onRequestPasswordReset(email);
        setInfoMsg(res.message);
      } catch (err) {
        setErrorMsg(err instanceof Error ? err.message : 'Unable to request password reset.');
      } finally {
        setSubmitting(false);
      }
      return;
    }

    if (password.length < 6) {
      setErrorMsg(t.passwordMinLengthError);
      return;
    }

    setSubmitting(true);
    try {
      if (mode === 'signin') {
        await onSignIn(email, password);
      } else {
        await onSignUp(email, password, shopName);
      }
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
    } finally {
      setSubmitting(false);
    }
  };

  const handleDemoLogin = async () => {
    if (!onTryDemo) return;
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await onTryDemo();
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to start demo mode.');
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 flex flex-col">
      {/* Minimal Top Bar with Brand & Language Toggle */}
      <header className="bg-white border-b border-slate-200">
        <div className="max-w-[1440px] mx-auto px-4 sm:px-6 h-16 flex items-center justify-between gap-8">
          <span className="text-lg font-bold tracking-tight text-slate-900 whitespace-nowrap shrink-0">
            {t.brandName}
          </span>

          <div className="flex items-center gap-2 shrink-0">
            <PWAInstallButton lang={lang} variant="auth" />
            <button
              type="button"
              onClick={onToggleLanguage}
              className="inline-flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white bg-slate-900 hover:bg-slate-800 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer"
            >
              <Languages className="w-4 h-4 shrink-0" aria-hidden="true" />
              <span>{lang === 'en' ? 'EN / اردو' : 'اردو / EN'}</span>
            </button>
          </div>
        </div>
      </header>

      {/* Centered Auth Card */}
      <main className="flex-1 flex items-center justify-center p-4 sm:p-6">
        <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
          <div>
            <h1 className="text-2xl font-bold tracking-tight text-slate-900">
              {t.authTitle}
            </h1>
            <p className="text-sm text-slate-600 mt-1.5 leading-relaxed">
              {t.authSubtitle}
            </p>
          </div>

          {/* Segmented Mode Switch */}
          <div className="grid grid-cols-2 gap-1 p-1 bg-slate-100 rounded-lg">
            <button
              type="button"
              onClick={() => {
                setMode('signin');
                setErrorMsg(null);
              }}
              className={`py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'signin'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.signInTab}
            </button>
            <button
              type="button"
              onClick={() => {
                setMode('signup');
                setErrorMsg(null);
              }}
              className={`py-2 text-xs font-medium rounded-md transition-colors cursor-pointer ${
                mode === 'signup'
                  ? 'bg-white text-slate-900 shadow-xs font-semibold'
                  : 'text-slate-600 hover:text-slate-900'
              }`}
            >
              {t.signUpTab}
            </button>
          </div>

          {!isBrowserOnline && isSupabaseConfigured && (
            <div
              role="status"
              className="flex items-start gap-2.5 px-4 py-3 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
            >
              <WifiOff className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" aria-hidden="true" />
              <span>
                {lang === 'ur'
                  ? 'نیا لاگ ان یا اکاؤنٹ بنانے کے لیے انٹرنیٹ کنکشن ضروری ہے۔ پہلے سے لاگ ان شدہ دکانیں آف لائن کام کر سکتی ہیں۔'
                  : 'Internet connection is required for sign-in or creating a new store. Previously signed-in stores continue to work offline.'}
              </span>
            </div>
          )}

          {errorMsg && (
            <div
              role="alert"
              className="px-4 py-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg"
            >
              {errorMsg}
            </div>
          )}

          {infoMsg && (
            <div
              role="status"
              className="px-4 py-3 text-xs font-medium text-teal-900 bg-teal-50 border border-teal-200 rounded-lg"
            >
              {infoMsg}
            </div>
          )}

          <form onSubmit={handleSubmit} className="space-y-4">
            {mode === 'signup' && (
              <div>
                <label
                  htmlFor="auth-shop-name"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  {t.shopNameLabel}
                </label>
                <div className="relative">
                  <Store
                    className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="auth-shop-name"
                    type="text"
                    required
                    value={shopName}
                    onChange={(e) => setShopName(e.target.value)}
                    placeholder={lang === 'ur' ? 'مثلاً خاص جنرل اسٹور' : 'e.g., Khaas General Store'}
                    className="w-full h-10 ps-9 pe-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
              </div>
            )}

            <div>
              <label
                htmlFor="auth-email"
                className="block text-xs font-medium text-slate-700 mb-1"
              >
                {t.emailLabel}
              </label>
              <div className="relative">
                <Mail
                  className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                  aria-hidden="true"
                />
                <input
                  id="auth-email"
                  type="email"
                  required
                  value={email}
                  onChange={(e) => setEmail(e.target.value)}
                  placeholder="shopkeeper@example.com"
                  className="w-full h-10 ps-9 pe-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                />
              </div>
            </div>

            {mode !== 'forgot' && (
              <div>
                <div className="flex items-center justify-between mb-1">
                  <label
                    htmlFor="auth-password"
                    className="block text-xs font-medium text-slate-700"
                  >
                    {t.passwordLabel}
                  </label>
                  {mode === 'signin' && onRequestPasswordReset && isSupabaseConfigured && (
                    <button
                      type="button"
                      onClick={() => {
                        setMode('forgot');
                        setErrorMsg(null);
                        setInfoMsg(null);
                      }}
                      className="text-xs font-medium text-teal-700 hover:text-teal-800 cursor-pointer"
                    >
                      {lang === 'ur' ? 'پاس ورڈ بھول گئے؟' : 'Forgot password?'}
                    </button>
                  )}
                </div>
                <div className="relative">
                  <Lock
                    className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="auth-password"
                    type="password"
                    required
                    minLength={6}
                    value={password}
                    onChange={(e) => setPassword(e.target.value)}
                    placeholder="••••••••"
                    className="w-full h-10 ps-9 pe-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
              </div>
            )}

            <button
              type="submit"
              disabled={submitting}
              className="w-full h-11 px-4 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
            >
              {submitting
                ? t.signingInLabel
                : mode === 'forgot'
                ? lang === 'ur'
                  ? 'ری سیٹ لنک بھیجیں'
                  : 'Send Reset Link'
                : mode === 'signin'
                ? t.signInBtn
                : t.createAccountBtn}
            </button>
            {mode === 'forgot' && (
              <button
                type="button"
                onClick={() => {
                  setMode('signin');
                  setErrorMsg(null);
                  setInfoMsg(null);
                }}
                className="w-full text-xs font-medium text-slate-600 hover:text-slate-900 cursor-pointer"
              >
                {lang === 'ur' ? 'سائن ان پر واپس جائیں' : 'Back to Sign In'}
              </button>
            )}
          </form>

          {onTryDemo && (
            <div className="pt-4 border-t border-slate-200 space-y-2">
              <button
                type="button"
                disabled={submitting}
                onClick={handleDemoLogin}
                data-testid="try-demo-btn"
                className="w-full h-10 px-4 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors cursor-pointer"
              >
                {t.tryDemoBtn}
              </button>
              <p className="text-[11px] leading-relaxed text-slate-500 text-center">
                {t.tryDemoNote}
              </p>
            </div>
          )}
        </div>
      </main>
    </div>
  );
}
