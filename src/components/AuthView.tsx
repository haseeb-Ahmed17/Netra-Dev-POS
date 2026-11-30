import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  KeyRound,
  Languages,
  Lock,
  Mail,
  RefreshCw,
  ShieldCheck,
  Store,
  WifiOff,
} from 'lucide-react';
import type { TranslationStrings } from '../i18n';
import { TwoFactorRequiredError } from '../lib/securityClient';
import { isSupabaseConfigured } from '../lib/supabaseClient';
import type { Language, PendingEmail2FaChallenge } from '../types';
import { PWAInstallButton } from './PWAInstallButton';

interface AuthViewProps {
  lang: Language;
  onToggleLanguage: () => void;
  onSignIn: (email: string, password: string) => Promise<void>;
  onVerify2FaOtp: (challengeId: string, code: string) => Promise<void>;
  onResend2FaOtp: (challengeId: string) => Promise<PendingEmail2FaChallenge>;
  onSignUp: (email: string, password: string, shopName: string) => Promise<void>;
  t: TranslationStrings;
}

export function AuthView({
  lang,
  onToggleLanguage,
  onSignIn,
  onVerify2FaOtp,
  onResend2FaOtp,
  onSignUp,
  t,
}: AuthViewProps) {
  const [mode, setMode] = useState<'signin' | 'signup'>('signin');
  const [shopName, setShopName] = useState('');
  const [email, setEmail] = useState('');
  const [password, setPassword] = useState('');
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [infoMsg, setInfoMsg] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Email 2FA OTP Challenge State
  const [pending2fa, setPending2fa] = useState<PendingEmail2FaChallenge | null>(null);
  const [otpCode, setOtpCode] = useState('');
  const [resendingOtp, setResendingOtp] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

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

  useEffect(() => {
    if (!pending2fa) {
      setCooldownSeconds(0);
      return;
    }
    const updateTimer = () => {
      const diff = Math.max(
        0,
        Math.ceil((new Date(pending2fa.resendAvailableAt).getTime() - Date.now()) / 1000)
      );
      setCooldownSeconds(diff);
    };
    updateTimer();
    const timer = window.setInterval(updateTimer, 1000);
    return () => window.clearInterval(timer);
  }, [pending2fa]);

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setErrorMsg(null);
    setInfoMsg(null);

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
      if (err instanceof TwoFactorRequiredError) {
        setPending2fa(err.challenge);
        setOtpCode('');
        setPassword('');
        setErrorMsg(null);
        setInfoMsg(null);
      } else {
        setErrorMsg(err instanceof Error ? err.message : 'Authentication failed.');
      }
    } finally {
      setSubmitting(false);
    }
  };

  const handleVerifyOtp = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!pending2fa || submitting) return;
    const clean = otpCode.trim();
    if (!/^\d{6}$/.test(clean)) {
      setErrorMsg(
        lang === 'ur'
          ? 'براہ کرم 6 ہندسوں کا عددی تصدیقی کوڈ درج کریں۔'
          : 'Please enter the 6-digit numeric verification code.'
      );
      return;
    }

    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await onVerify2FaOtp(pending2fa.challengeId, clean);
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Verification code is invalid or expired.'
      );
    } finally {
      setSubmitting(false);
    }
  };

  const handleResendOtp = async () => {
    if (!pending2fa || resendingOtp || cooldownSeconds > 0) return;
    setErrorMsg(null);
    setInfoMsg(null);
    setResendingOtp(true);
    try {
      const updated = await onResend2FaOtp(pending2fa.challengeId);
      setPending2fa(updated);
      setOtpCode('');
      setInfoMsg(
        lang === 'ur'
          ? 'نیا 6 ہندسوں کا تصدیقی کوڈ آپ کے ای میل پر بھیج دیا گیا ہے۔'
          : 'A fresh 6-digit verification code has been sent to your email.'
      );
    } catch (err) {
      setErrorMsg(
        err instanceof Error ? err.message : 'Unable to resend verification code.'
      );
    } finally {
      setResendingOtp(false);
    }
  };

  const handleDemoLogin = async () => {
    setErrorMsg(null);
    setInfoMsg(null);
    setSubmitting(true);
    try {
      await onSignIn('demo@khaasretail.pk', 'password123');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Demo login failed.');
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
        {pending2fa ? (
          <div className="w-full max-w-md bg-white border border-slate-200 rounded-xl p-6 sm:p-8 space-y-6">
            <div className="flex items-start gap-3">
              <div className="w-10 h-10 rounded-lg bg-teal-700 text-white flex items-center justify-center shrink-0">
                <ShieldCheck className="w-5 h-5" aria-hidden="true" />
              </div>
              <div>
                <h1 className="text-xl font-bold tracking-tight text-slate-900">
                  {t.sec2faOtpTitle}
                </h1>
                <p className="text-sm text-slate-600 mt-1 leading-relaxed">
                  {t.sec2faOtpSubtitle}{' '}
                  <span className="font-mono font-semibold text-slate-900" dir="ltr">
                    {pending2fa.maskedEmail}
                  </span>
                </p>
              </div>
            </div>

            {!isBrowserOnline && (
              <div
                role="status"
                className="flex items-start gap-2.5 px-4 py-3 text-xs font-medium text-amber-900 bg-amber-50 border border-amber-200 rounded-lg"
              >
                <WifiOff className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{t.secOfflineUnavailableNote}</span>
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
                className="px-4 py-3 text-xs font-medium text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg"
              >
                {infoMsg}
              </div>
            )}

            <form onSubmit={handleVerifyOtp} className="space-y-4">
              <div>
                <label
                  htmlFor="auth-2fa-otp"
                  className="block text-xs font-medium text-slate-700 mb-1.5"
                >
                  {t.secOtpCodeLabel}
                </label>
                <div className="relative">
                  <KeyRound
                    className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="auth-2fa-otp"
                    type="text"
                    inputMode="numeric"
                    autoComplete="one-time-code"
                    maxLength={6}
                    autoFocus
                    required
                    dir="ltr"
                    value={otpCode}
                    onChange={(e) => {
                      setErrorMsg(null);
                      setOtpCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="000000"
                    className="w-full h-12 ps-9 pe-3 text-center text-xl font-mono font-bold tracking-[0.45em] tabular-nums bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
              </div>

              <button
                type="submit"
                disabled={submitting || otpCode.trim().length !== 6 || !isBrowserOnline}
                className="w-full h-11 px-4 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
              >
                {submitting ? t.signingInLabel : t.secVerifyOtpBtn}
              </button>
            </form>

            <div className="pt-4 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setPending2fa(null);
                  setOtpCode('');
                  setErrorMsg(null);
                  setInfoMsg(null);
                }}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-medium text-slate-700 hover:text-slate-900 rounded-lg hover:bg-slate-100 min-h-[40px] cursor-pointer"
              >
                <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t.secBackToSignInBtn}</span>
              </button>

              <button
                type="button"
                disabled={resendingOtp || cooldownSeconds > 0 || !isBrowserOnline}
                onClick={() => void handleResendOtp()}
                className="inline-flex items-center gap-1.5 px-3 py-2 text-xs font-semibold text-teal-700 hover:text-teal-900 disabled:text-slate-400 rounded-lg hover:bg-teal-50 disabled:hover:bg-transparent min-h-[40px] tabular-nums cursor-pointer"
              >
                <RefreshCw
                  className={`w-3.5 h-3.5 shrink-0 ${resendingOtp ? 'animate-spin' : ''}`}
                  aria-hidden="true"
                />
                <span>
                  {cooldownSeconds > 0
                    ? `${t.secResendCooldownLabel} ${cooldownSeconds}s`
                    : t.secResendOtpBtn}
                </span>
              </button>
            </div>
          </div>
        ) : (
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
                  setInfoMsg(null);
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
                  setInfoMsg(null);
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

              <div>
                <label
                  htmlFor="auth-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  {t.passwordLabel}
                </label>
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

              <button
                type="submit"
                disabled={submitting}
                className="w-full h-11 px-4 text-sm font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg transition-colors cursor-pointer"
              >
                {submitting
                  ? t.signingInLabel
                  : mode === 'signin'
                  ? t.signInBtn
                  : t.createAccountBtn}
              </button>
            </form>

            {!isSupabaseConfigured && (
              <div className="pt-4 border-t border-slate-200">
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleDemoLogin}
                  className="w-full h-10 px-4 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 rounded-lg transition-colors cursor-pointer"
                >
                  {t.demoSignInBtn}
                </button>
              </div>
            )}
          </div>
        )}
      </main>
    </div>
  );
}
