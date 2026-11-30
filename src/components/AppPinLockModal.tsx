import { useEffect, useState } from 'react';
import {
  ArrowLeft,
  CheckCircle2,
  KeyRound,
  Lock,
  LogOut,
  Mail,
  RefreshCw,
  WifiOff,
} from 'lucide-react';
import type { TranslationStrings } from '../i18n';
import { isValidAppPinFormat } from '../lib/pinSecurity';
import {
  completePinRecoveryReset,
  resendPinRecoveryEmail,
  startPinRecoveryEmail,
  verifyAppPinUnlock,
  verifyPinRecoveryCode,
} from '../lib/securityClient';
import type { Language, PendingEmail2FaChallenge } from '../types';

interface AppPinLockModalProps {
  isOpen: boolean;
  userId: string;
  userEmail: string;
  shopName: string;
  isOffline: boolean;
  lang: Language;
  onUnlocked: (appPinVersion: number) => void;
  onRecoveryCompleted: (appPinVersion: number) => void;
  onLogout: () => void;
  t: TranslationStrings;
}

type RecoveryStep = 'idle' | 'send' | 'verify_code' | 'new_pin' | 'done';

export function AppPinLockModal({
  isOpen,
  userId,
  userEmail,
  shopName,
  isOffline,
  lang,
  onUnlocked,
  onRecoveryCompleted,
  onLogout,
  t,
}: AppPinLockModalProps) {
  const [pinInput, setPinInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  // Forgot PIN recovery state
  const [recoveryStep, setRecoveryStep] = useState<RecoveryStep>('idle');
  const [recoveryChallenge, setRecoveryChallenge] =
    useState<PendingEmail2FaChallenge | null>(null);
  const [recoveryCode, setRecoveryCode] = useState('');
  const [recoveryToken, setRecoveryToken] = useState('');
  const [newPin, setNewPin] = useState('');
  const [confirmNewPin, setConfirmNewPin] = useState('');
  const [recoveryError, setRecoveryError] = useState<string | null>(null);
  const [recoveryBusy, setRecoveryBusy] = useState(false);
  const [cooldownSeconds, setCooldownSeconds] = useState(0);

  useEffect(() => {
    if (isOpen) {
      setPinInput('');
      setError(null);
      setRecoveryStep('idle');
      setRecoveryChallenge(null);
      setRecoveryCode('');
      setRecoveryToken('');
      setNewPin('');
      setConfirmNewPin('');
      setRecoveryError(null);
    }
  }, [isOpen]);

  useEffect(() => {
    if (!recoveryChallenge) {
      setCooldownSeconds(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.ceil(
          (new Date(recoveryChallenge.resendAvailableAt).getTime() - Date.now()) / 1000
        )
      );
      setCooldownSeconds(diff);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [recoveryChallenge]);

  if (!isOpen) return null;

  const handlePinSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    if (submitting) return;
    setError(null);

    if (!isValidAppPinFormat(pinInput)) {
      setError(t.secAppPinFormatError);
      return;
    }

    setSubmitting(true);
    try {
      const result = await verifyAppPinUnlock({
        userId,
        pin: pinInput,
        isOffline,
      });
      if (!result.ok) {
        setError(result.error || t.invalidPinError);
        return;
      }
      setPinInput('');
      onUnlocked(result.appPinVersion ?? 1);
    } finally {
      setSubmitting(false);
    }
  };

  const appendDigit = (digit: string) => {
    if (submitting) return;
    setError(null);
    setPinInput((prev) => (prev.length < 6 ? `${prev}${digit}` : prev));
  };

  const handleBackspace = () => {
    if (submitting) return;
    setError(null);
    setPinInput((prev) => prev.slice(0, -1));
  };

  const handleSendRecoveryCode = async () => {
    if (isOffline) {
      setRecoveryError(t.secRecoveryOfflineError);
      return;
    }
    setRecoveryError(null);
    setRecoveryBusy(true);
    try {
      const challenge = await startPinRecoveryEmail();
      setRecoveryChallenge(challenge);
      setRecoveryCode('');
      setRecoveryStep('verify_code');
    } catch (err) {
      setRecoveryError(
        err instanceof Error ? err.message : 'Unable to send recovery code.'
      );
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleResendRecoveryCode = async () => {
    if (!recoveryChallenge || recoveryBusy || cooldownSeconds > 0 || isOffline) return;
    setRecoveryError(null);
    setRecoveryBusy(true);
    try {
      const updated = await resendPinRecoveryEmail(recoveryChallenge.challengeId);
      setRecoveryChallenge(updated);
      setRecoveryCode('');
    } catch (err) {
      setRecoveryError(
        err instanceof Error ? err.message : 'Unable to resend recovery code.'
      );
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleVerifyRecoveryCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recoveryChallenge || recoveryBusy) return;
    if (isOffline) {
      setRecoveryError(t.secRecoveryOfflineError);
      return;
    }
    if (!/^\d{6}$/.test(recoveryCode.trim())) {
      setRecoveryError(
        lang === 'ur'
          ? '6 ہندسوں کا عددی ریکوری کوڈ درج کریں۔'
          : 'Enter the 6-digit recovery code sent to your email.'
      );
      return;
    }

    setRecoveryError(null);
    setRecoveryBusy(true);
    try {
      const verified = await verifyPinRecoveryCode(
        recoveryChallenge.challengeId,
        recoveryCode.trim()
      );
      setRecoveryToken(verified.recoveryToken);
      setNewPin('');
      setConfirmNewPin('');
      setRecoveryStep('new_pin');
    } catch (err) {
      setRecoveryError(
        err instanceof Error ? err.message : 'Recovery code is invalid or expired.'
      );
    } finally {
      setRecoveryBusy(false);
    }
  };

  const handleSaveNewPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!recoveryToken || recoveryBusy) return;
    if (isOffline) {
      setRecoveryError(t.secRecoveryOfflineError);
      return;
    }
    if (!isValidAppPinFormat(newPin)) {
      setRecoveryError(t.secAppPinFormatError);
      return;
    }
    if (newPin.trim() !== confirmNewPin.trim()) {
      setRecoveryError(t.pinMismatchError);
      return;
    }

    setRecoveryError(null);
    setRecoveryBusy(true);
    try {
      const res = await completePinRecoveryReset({
        userId,
        recoveryToken,
        newPin: newPin.trim(),
        confirmPin: confirmNewPin.trim(),
      });
      setRecoveryStep('done');
      window.setTimeout(() => {
        onRecoveryCompleted(res.summary.appPinVersion);
      }, 900);
    } catch (err) {
      setRecoveryError(
        err instanceof Error ? err.message : 'Unable to reset App PIN.'
      );
    } finally {
      setRecoveryBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-50 flex items-center justify-center p-4 overflow-y-auto bg-slate-900/95"
      role="dialog"
      aria-modal="true"
      aria-labelledby="app-pin-modal-title"
    >
      <div className="bg-white border border-slate-200 rounded-2xl w-full max-w-md overflow-hidden shadow-2xl">
        {/* Header */}
        <div className="px-5 py-4 border-b border-slate-200 flex items-center justify-between gap-3 bg-slate-50">
          <div className="flex items-center gap-2.5 min-w-0">
            <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
              <Lock className="w-4 h-4" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <h2
                id="app-pin-modal-title"
                className="text-sm font-bold text-slate-900 truncate"
              >
                {recoveryStep === 'idle' ? t.secAppPinLockTitle : t.secRecoveryTitle}
              </h2>
              <p className="text-[11px] text-slate-500 truncate">
                {shopName} {userEmail ? `• ${userEmail}` : ''}
              </p>
            </div>
          </div>

          {isOffline && (
            <span className="inline-flex items-center gap-1 px-2 py-1 text-[11px] font-medium bg-amber-50 text-amber-800 border border-amber-200 rounded-md shrink-0">
              <WifiOff className="w-3 h-3 shrink-0" aria-hidden="true" />
              <span>{lang === 'ur' ? 'آف لائن' : 'Offline'}</span>
            </span>
          )}
        </div>

        {/* Recovery Flow */}
        {recoveryStep !== 'idle' ? (
          <div className="p-5 space-y-4">
            <p className="text-xs text-slate-600 leading-relaxed">
              {t.secRecoverySubtitle}
            </p>

            {isOffline && (
              <div
                role="alert"
                className="flex items-start gap-2.5 px-3.5 py-3 text-xs font-medium text-amber-950 bg-amber-50 border border-amber-200 rounded-lg"
              >
                <WifiOff className="w-4 h-4 text-amber-700 mt-0.5 shrink-0" aria-hidden="true" />
                <span>{t.secRecoveryOfflineError}</span>
              </div>
            )}

            {recoveryError && (
              <div
                role="alert"
                className="px-3.5 py-2.5 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg"
              >
                {recoveryError}
              </div>
            )}

            {recoveryStep === 'send' && (
              <div className="space-y-4">
                <div className="px-3.5 py-3 bg-slate-50 border border-slate-200 rounded-lg flex items-center gap-2.5">
                  <Mail className="w-4 h-4 text-teal-700 shrink-0" aria-hidden="true" />
                  <div className="min-w-0">
                    <p className="text-[11px] text-slate-500">{t.emailLabel}</p>
                    <p className="text-xs font-mono font-semibold text-slate-900 truncate" dir="ltr">
                      {userEmail}
                    </p>
                  </div>
                </div>

                <button
                  type="button"
                  disabled={recoveryBusy || isOffline}
                  onClick={() => void handleSendRecoveryCode()}
                  className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {recoveryBusy ? t.loadingWorkspace : t.secRecoverySendCodeBtn}
                </button>
              </div>
            )}

            {recoveryStep === 'verify_code' && recoveryChallenge && (
              <form onSubmit={(e) => void handleVerifyRecoveryCode(e)} className="space-y-4">
                <p className="text-xs text-slate-600">
                  {t.sec2faOtpSubtitle}{' '}
                  <span className="font-mono font-semibold text-slate-900" dir="ltr">
                    {recoveryChallenge.maskedEmail}
                  </span>
                </p>

                <div>
                  <label
                    htmlFor="app-pin-recovery-code"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secOtpCodeLabel}
                  </label>
                  <input
                    id="app-pin-recovery-code"
                    type="text"
                    inputMode="numeric"
                    maxLength={6}
                    autoFocus
                    dir="ltr"
                    value={recoveryCode}
                    onChange={(e) => {
                      setRecoveryError(null);
                      setRecoveryCode(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="000000"
                    className="w-full h-12 px-4 text-center text-xl font-mono font-bold tracking-[0.45em] tabular-nums bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>

                <div className="flex items-center justify-between gap-2">
                  <button
                    type="button"
                    disabled={recoveryBusy || cooldownSeconds > 0 || isOffline}
                    onClick={() => void handleResendRecoveryCode()}
                    className="inline-flex items-center gap-1.5 text-xs font-semibold text-teal-700 hover:text-teal-900 disabled:text-slate-400 tabular-nums cursor-pointer"
                  >
                    <RefreshCw
                      className={`w-3.5 h-3.5 shrink-0 ${recoveryBusy ? 'animate-spin' : ''}`}
                      aria-hidden="true"
                    />
                    <span>
                      {cooldownSeconds > 0
                        ? `${t.secResendCooldownLabel} ${cooldownSeconds}s`
                        : t.secResendOtpBtn}
                    </span>
                  </button>
                </div>

                <button
                  type="submit"
                  disabled={recoveryBusy || recoveryCode.trim().length !== 6 || isOffline}
                  className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {recoveryBusy ? t.loadingWorkspace : t.secRecoveryVerifyCodeBtn}
                </button>
              </form>
            )}

            {recoveryStep === 'new_pin' && (
              <form onSubmit={(e) => void handleSaveNewPin(e)} className="space-y-4">
                <div>
                  <label
                    htmlFor="recovery-new-pin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secRecoveryNewPinLabel}
                  </label>
                  <input
                    id="recovery-new-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    autoFocus
                    dir="ltr"
                    value={newPin}
                    onChange={(e) => {
                      setRecoveryError(null);
                      setNewPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="••••••"
                    className="w-full h-11 px-3 text-center text-lg font-mono tracking-[0.4em] tabular-nums bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>

                <div>
                  <label
                    htmlFor="recovery-confirm-pin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secRecoveryConfirmPinLabel}
                  </label>
                  <input
                    id="recovery-confirm-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    dir="ltr"
                    value={confirmNewPin}
                    onChange={(e) => {
                      setRecoveryError(null);
                      setConfirmNewPin(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="••••••"
                    className="w-full h-11 px-3 text-center text-lg font-mono tracking-[0.4em] tabular-nums bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>

                <button
                  type="submit"
                  disabled={
                    recoveryBusy ||
                    !isValidAppPinFormat(newPin) ||
                    newPin !== confirmNewPin ||
                    isOffline
                  }
                  className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 text-sm font-semibold text-white transition-colors cursor-pointer"
                >
                  {recoveryBusy ? t.loadingWorkspace : t.secRecoverySavePinBtn}
                </button>
              </form>
            )}

            {recoveryStep === 'done' && (
              <div className="px-4 py-4 rounded-xl bg-emerald-50 border border-emerald-200 flex items-center gap-3 text-xs font-semibold text-emerald-900">
                <CheckCircle2 className="w-5 h-5 text-emerald-700 shrink-0" aria-hidden="true" />
                <span>{t.secRecoverySuccessMsg}</span>
              </div>
            )}

            {recoveryStep !== 'done' && (
              <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-3">
                <button
                  type="button"
                  onClick={() => {
                    setRecoveryStep('idle');
                    setRecoveryError(null);
                  }}
                  className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-700 hover:text-slate-900 min-h-[36px] cursor-pointer"
                >
                  <ArrowLeft className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.secBackToPinLockBtn}</span>
                </button>

                <button
                  type="button"
                  onClick={onLogout}
                  className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-red-700 min-h-[36px] cursor-pointer"
                >
                  <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>{t.logoutBtn}</span>
                </button>
              </div>
            )}
          </div>
        ) : (
          /* Normal App PIN Unlock Screen */
          <div className="p-5 space-y-5">
            <p className="text-xs text-slate-600 leading-relaxed">
              {t.secAppPinLockSubtitle}
            </p>

            <form onSubmit={(e) => void handlePinSubmit(e)} className="space-y-3">
              <div>
                <label
                  htmlFor="app-pin-unlock-input"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  {t.secAppPinInputLabel}
                </label>
                <div className="relative">
                  <KeyRound
                    className="w-4 h-4 text-slate-400 absolute top-1/2 -translate-y-1/2 start-3 pointer-events-none"
                    aria-hidden="true"
                  />
                  <input
                    id="app-pin-unlock-input"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    autoFocus
                    dir="ltr"
                    value={pinInput}
                    onChange={(e) => {
                      setError(null);
                      setPinInput(e.target.value.replace(/\D/g, '').slice(0, 6));
                    }}
                    placeholder="••••••"
                    className="w-full h-12 ps-9 pe-4 text-center text-2xl font-mono tracking-[0.45em] tabular-nums bg-slate-50 border border-slate-300 rounded-xl text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
              </div>

              {error && (
                <p
                  role="alert"
                  className="text-xs font-medium text-red-700 bg-red-50 border border-red-200 rounded-lg px-3 py-2 text-center"
                >
                  {error}
                </p>
              )}

              {/* Numeric Keypad */}
              <div className="grid grid-cols-3 gap-2" dir="ltr">
                {['1', '2', '3', '4', '5', '6', '7', '8', '9'].map((digit) => (
                  <button
                    key={digit}
                    type="button"
                    disabled={submitting}
                    onClick={() => appendDigit(digit)}
                    className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 font-mono text-base font-bold text-slate-900 transition-colors cursor-pointer"
                  >
                    {digit}
                  </button>
                ))}
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => {
                    setError(null);
                    setPinInput('');
                  }}
                  className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  {t.clearCart}
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={() => appendDigit('0')}
                  className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 font-mono text-base font-bold text-slate-900 transition-colors cursor-pointer"
                >
                  0
                </button>
                <button
                  type="button"
                  disabled={submitting}
                  onClick={handleBackspace}
                  className="h-11 rounded-lg bg-slate-100 hover:bg-slate-200 disabled:opacity-50 text-xs font-semibold text-slate-700 cursor-pointer"
                >
                  ⌫
                </button>
              </div>

              <button
                type="submit"
                disabled={!isValidAppPinFormat(pinInput) || submitting}
                className="w-full h-11 rounded-xl bg-teal-700 hover:bg-teal-800 disabled:bg-slate-200 disabled:text-slate-400 text-sm font-semibold text-white transition-colors cursor-pointer"
              >
                {submitting ? t.loadingWorkspace : t.secUnlockAppBtn}
              </button>
            </form>

            <div className="pt-3 border-t border-slate-200 flex items-center justify-between gap-3">
              <button
                type="button"
                onClick={() => {
                  setRecoveryError(null);
                  setRecoveryStep('send');
                }}
                className="text-xs font-semibold text-teal-700 hover:text-teal-900 min-h-[36px] cursor-pointer"
              >
                {t.secForgotPinBtn}
              </button>

              <button
                type="button"
                onClick={onLogout}
                className="inline-flex items-center gap-1 text-xs font-medium text-slate-600 hover:text-red-700 min-h-[36px] cursor-pointer"
              >
                <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                <span>{t.logoutBtn}</span>
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}
