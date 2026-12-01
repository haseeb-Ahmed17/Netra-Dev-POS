import { useEffect, useState } from 'react';
import {
  KeyRound,
  Lock,
  LogOut,
  WifiOff,
} from 'lucide-react';
import type { TranslationStrings } from '../i18n';
import { isValidAppPinFormat } from '../lib/pinSecurity';
import { verifyAppPinUnlock } from '../lib/securityClient';
import type { Language } from '../types';

interface AppPinLockModalProps {
  isOpen: boolean;
  userId: string;
  userEmail: string;
  shopName: string;
  isOffline: boolean;
  lang: Language;
  onUnlocked: (appPinVersion: number) => void;
  onLogout: () => void;
  t: TranslationStrings;
}

export function AppPinLockModal({
  isOpen,
  userId,
  userEmail,
  shopName,
  isOffline,
  lang,
  onUnlocked,
  onLogout,
  t,
}: AppPinLockModalProps) {
  const [pinInput, setPinInput] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (isOpen) {
      setPinInput('');
      setError(null);
    }
  }, [isOpen]);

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
                {t.secAppPinLockTitle}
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

        {/* Normal App PIN Unlock Screen */}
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

          <div className="pt-3 border-t border-slate-200 flex items-center justify-end">
            <button
              type="button"
              onClick={onLogout}
              className="inline-flex items-center gap-1.5 text-xs font-medium text-slate-600 hover:text-red-700 min-h-[36px] cursor-pointer"
            >
              <LogOut className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
              <span>{t.logoutBtn}</span>
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
