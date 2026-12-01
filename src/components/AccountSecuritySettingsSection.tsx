import { useCallback, useEffect, useRef, useState } from 'react';
import {
  AlertCircle,
  CheckCircle2,
  KeyRound,
  Lock,
  MailCheck,
  RefreshCw,
  ShieldCheck,
  WifiOff,
} from 'lucide-react';
import { formatDateTime, type TranslationStrings } from '../i18n';
import { isValidAppPinFormat } from '../lib/pinSecurity';
import {
  confirm2FaToggle,
  disableAppPin,
  fetchAccountSecuritySettings,
  request2FaSettingsChallenge,
  resend2FaSettingsChallenge,
  setOrChangeAppPin,
} from '../lib/securityClient';
import type {
  AccountSecuritySettingsSummary,
  PendingEmail2FaChallenge,
} from '../types';

interface AccountSecuritySettingsSectionProps {
  userId: string;
  userEmail: string;
  isOffline: boolean;
  onSecurityUpdated?: (summary: AccountSecuritySettingsSummary) => void;
  onLockAppNow?: () => void;
  t: TranslationStrings;
}

export function AccountSecuritySettingsSection({
  userId,
  userEmail,
  isOffline,
  onSecurityUpdated,
  onLockAppNow,
  t,
}: AccountSecuritySettingsSectionProps) {
  const [summary, setSummary] = useState<AccountSecuritySettingsSummary>({
    email2faEnabled: false,
    appPinEnabled: false,
    appPinVersion: 1,
    failedPinAttempts: 0,
  });
  const [loading, setLoading] = useState(true);
  const [errorMsg, setErrorMsg] = useState<string | null>(null);
  const [successMsg, setSuccessMsg] = useState<string | null>(null);

  // Email 2FA Enable / Disable flow
  const [twoFaMode, setTwoFaMode] = useState<'idle' | 'password' | 'otp'>('idle');
  const [twoFaTargetAction, setTwoFaTargetAction] = useState<'enable' | 'disable'>('enable');
  const [twoFaPassword, setTwoFaPassword] = useState('');
  const [twoFaChallenge, setTwoFaChallenge] = useState<PendingEmail2FaChallenge | null>(null);
  const [twoFaOtp, setTwoFaOtp] = useState('');
  const [twoFaCooldown, setTwoFaCooldown] = useState(0);
  const [twoFaBusy, setTwoFaBusy] = useState(false);

  // App PIN Enable / Change / Disable flow
  const [pinMode, setPinMode] = useState<'idle' | 'set' | 'disable'>('idle');
  const [currentPinInput, setCurrentPinInput] = useState('');
  const [currentPasswordForPin, setCurrentPasswordForPin] = useState('');
  const [newPinInput, setNewPinInput] = useState('');
  const [confirmPinInput, setConfirmPinInput] = useState('');
  const [pinBusy, setPinBusy] = useState(false);

  const onSecurityUpdatedRef = useRef(onSecurityUpdated);
  onSecurityUpdatedRef.current = onSecurityUpdated;
  const activeRequestIdRef = useRef(0);
  const mountedRef = useRef(true);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const loadSettings = useCallback(async () => {
    const requestId = ++activeRequestIdRef.current;
    setLoading(true);
    try {
      const res = await fetchAccountSecuritySettings(userId);
      if (!mountedRef.current || activeRequestIdRef.current !== requestId) {
        return;
      }
      if (res.ok && res.summary) {
        setSummary(res.summary);
        setErrorMsg(null);
        onSecurityUpdatedRef.current?.(res.summary);
      } else {
        if (res.localState) {
          setSummary((prev) => ({
            ...prev,
            appPinEnabled: res.localState!.appPinEnabled,
            appPinVersion: res.localState!.appPinVersion,
            failedPinAttempts: res.localState!.failedAttempts,
            lastSecurityVerifiedAt: res.localState!.lastSecurityVerifiedAt,
          }));
        }
        if (!res.offline && res.error) {
          setErrorMsg(res.error);
        }
      }
    } catch (err) {
      if (mountedRef.current && activeRequestIdRef.current === requestId) {
        setErrorMsg(
          err instanceof Error ? err.message : 'Unable to load account security settings.'
        );
      }
    } finally {
      if (mountedRef.current && activeRequestIdRef.current === requestId) {
        setLoading(false);
      }
    }
  }, [userId]);

  const prevOfflineRef = useRef(isOffline);

  useEffect(() => {
    void loadSettings();
  }, [loadSettings]);

  useEffect(() => {
    const wasOffline = prevOfflineRef.current;
    prevOfflineRef.current = isOffline;
    if (wasOffline && !isOffline) {
      void loadSettings();
    }
  }, [isOffline, loadSettings]);

  useEffect(() => {
    if (!twoFaChallenge) {
      setTwoFaCooldown(0);
      return;
    }
    const tick = () => {
      const diff = Math.max(
        0,
        Math.ceil(
          (new Date(twoFaChallenge.resendAvailableAt).getTime() - Date.now()) / 1000
        )
      );
      setTwoFaCooldown(diff);
    };
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [twoFaChallenge]);

  const handleStart2FaFlow = (action: 'enable' | 'disable') => {
    setErrorMsg(null);
    setSuccessMsg(null);
    setTwoFaTargetAction(action);
    setTwoFaPassword('');
    setTwoFaOtp('');
    setTwoFaChallenge(null);
    setTwoFaMode('password');
  };

  const handleSend2FaCode = async (e: React.FormEvent) => {
    e.preventDefault();
    if (isOffline || twoFaBusy || !twoFaPassword) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setTwoFaBusy(true);
    try {
      const challenge = await request2FaSettingsChallenge(twoFaTargetAction, twoFaPassword);
      setTwoFaChallenge(challenge);
      setTwoFaPassword('');
      setTwoFaOtp('');
      setTwoFaMode('otp');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to send 2FA code.');
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleResend2FaCode = async () => {
    if (!twoFaChallenge || twoFaBusy || twoFaCooldown > 0 || isOffline) return;
    setErrorMsg(null);
    setTwoFaBusy(true);
    try {
      const updated = await resend2FaSettingsChallenge(twoFaChallenge.challengeId);
      setTwoFaChallenge(updated);
      setTwoFaOtp('');
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to resend code.');
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleConfirm2FaToggle = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!twoFaChallenge || twoFaBusy || isOffline) return;
    setErrorMsg(null);
    setTwoFaBusy(true);
    try {
      const updated = await confirm2FaToggle(
        twoFaTargetAction,
        twoFaChallenge.challengeId,
        twoFaOtp.trim()
      );
      setSummary(updated);
      onSecurityUpdatedRef.current?.(updated);
      setTwoFaMode('idle');
      setTwoFaChallenge(null);
      setTwoFaOtp('');
      setSuccessMsg(
        updated.email2faEnabled
          ? `${t.secEmail2faTitle}: ${t.secStatusEnabled}`
          : `${t.secEmail2faTitle}: ${t.secStatusDisabled}`
      );
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Failed to verify code.');
    } finally {
      setTwoFaBusy(false);
    }
  };

  const handleSaveAppPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinBusy || isOffline) return;
    setErrorMsg(null);
    setSuccessMsg(null);

    if (!isValidAppPinFormat(newPinInput)) {
      setErrorMsg(t.secAppPinFormatError);
      return;
    }
    if (newPinInput.trim() !== confirmPinInput.trim()) {
      setErrorMsg(t.pinMismatchError);
      return;
    }

    setPinBusy(true);
    try {
      const res = await setOrChangeAppPin({
        userId,
        newPin: newPinInput.trim(),
        currentPin: summary.appPinEnabled ? currentPinInput.trim() : undefined,
        currentPassword: summary.appPinEnabled && !currentPinInput.trim() ? currentPasswordForPin : undefined,
      });
      setSummary(res.summary);
      onSecurityUpdatedRef.current?.(res.summary);
      setPinMode('idle');
      setCurrentPinInput('');
      setCurrentPasswordForPin('');
      setNewPinInput('');
      setConfirmPinInput('');
      setSuccessMsg(`${t.secAppPinSectionTitle}: ${t.secStatusEnabled}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to save App PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  const handleDisableAppPin = async (e: React.FormEvent) => {
    e.preventDefault();
    if (pinBusy || isOffline) return;
    setErrorMsg(null);
    setSuccessMsg(null);
    setPinBusy(true);
    try {
      const updated = await disableAppPin({
        userId,
        currentPin: currentPinInput.trim() || undefined,
        currentPassword: currentPasswordForPin || undefined,
      });
      setSummary(updated);
      onSecurityUpdatedRef.current?.(updated);
      setPinMode('idle');
      setCurrentPinInput('');
      setCurrentPasswordForPin('');
      setSuccessMsg(`${t.secAppPinSectionTitle}: ${t.secStatusDisabled}`);
    } catch (err) {
      setErrorMsg(err instanceof Error ? err.message : 'Unable to disable App PIN.');
    } finally {
      setPinBusy(false);
    }
  };

  return (
    <section className="bg-white border border-slate-200 rounded-xl p-6 space-y-5">
      <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3 pb-4 border-b border-slate-200">
        <div className="flex items-start gap-3">
          <div className="w-9 h-9 rounded-lg bg-slate-900 text-white flex items-center justify-center shrink-0">
            <ShieldCheck className="w-4 h-4" aria-hidden="true" />
          </div>
          <div>
            <h2 className="text-base font-bold text-slate-900">{t.secSettingsTitle}</h2>
            <p className="text-xs text-slate-600 mt-0.5">{t.secSettingsSubtitle}</p>
          </div>
        </div>

        <div className="flex items-center gap-3 text-xs text-slate-500 tabular-nums">
          {loading && (
            <span className="inline-flex items-center gap-1.5 text-slate-500">
              <RefreshCw className="w-3.5 h-3.5 animate-spin shrink-0" aria-hidden="true" />
              <span>{t.loadingWorkspace}</span>
            </span>
          )}
          {summary.lastSecurityVerifiedAt && (
            <span>
              {t.secLastVerifiedLabel}:{' '}
              <strong className="font-mono text-slate-800">
                {formatDateTime(summary.lastSecurityVerifiedAt)}
              </strong>
            </span>
          )}
        </div>
      </div>

      {isOffline && (
        <div
          role="status"
          className="flex items-center gap-2.5 px-4 py-3 text-xs font-medium text-amber-950 bg-amber-50 border border-amber-200 rounded-lg"
        >
          <WifiOff className="w-4 h-4 text-amber-700 shrink-0" aria-hidden="true" />
          <span>{t.secOfflineUnavailableNote}</span>
        </div>
      )}

      {errorMsg && (
        <div
          role="alert"
          className="flex items-center justify-between gap-3 px-4 py-3 text-xs font-medium text-red-800 bg-red-50 border border-red-200 rounded-lg"
        >
          <div className="flex items-center gap-2.5">
            <AlertCircle className="w-4 h-4 text-red-700 shrink-0" aria-hidden="true" />
            <span>{errorMsg}</span>
          </div>
          <button
            type="button"
            disabled={loading || isOffline}
            onClick={() => void loadSettings()}
            className="inline-flex items-center gap-1 px-2.5 py-1 text-[11px] font-semibold text-red-900 bg-white hover:bg-red-100 border border-red-200 disabled:opacity-50 rounded cursor-pointer shrink-0"
          >
            <RefreshCw className={`w-3 h-3 ${loading ? 'animate-spin' : ''}`} aria-hidden="true" />
            <span>{t.retryBtn}</span>
          </button>
        </div>
      )}

      {successMsg && (
        <div
          role="status"
          className="flex items-center gap-2.5 px-4 py-3 text-xs font-semibold text-emerald-900 bg-emerald-50 border border-emerald-200 rounded-lg"
        >
          <CheckCircle2 className="w-4 h-4 text-emerald-700 shrink-0" aria-hidden="true" />
          <span>{successMsg}</span>
        </div>
      )}

      <div className="grid grid-cols-1 lg:grid-cols-2 gap-6">
        {/* Email 2FA Control */}
        <div className="border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <MailCheck className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">{t.secEmail2faTitle}</h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  {t.secEmail2faDesc}
                </p>
                {userEmail && (
                  <p className="text-[11px] font-mono text-slate-500 mt-1" dir="ltr">
                    {userEmail}
                  </p>
                )}
              </div>
            </div>

            <span
              className={`px-2.5 py-1 text-[11px] font-semibold rounded border shrink-0 ${
                summary.email2faEnabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {summary.email2faEnabled ? t.secStatusEnabled : t.secStatusDisabled}
            </span>
          </div>

          {summary.emailProviderConfigured === false && (
            <p className="text-[11px] text-amber-800 bg-amber-50 border border-amber-200 rounded-lg px-3 py-2">
              {t.secEmailProviderNotice}
            </p>
          )}

          {twoFaMode === 'idle' && (
            <div className="flex flex-wrap gap-2">
              {!summary.email2faEnabled ? (
                <button
                  type="button"
                  disabled={loading || isOffline}
                  onClick={() => handleStart2FaFlow('enable')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {t.secEnable2faBtn}
                </button>
              ) : (
                <button
                  type="button"
                  disabled={loading || isOffline}
                  onClick={() => handleStart2FaFlow('disable')}
                  className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-slate-800 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-50 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {t.secDisable2faBtn}
                </button>
              )}
            </div>
          )}

          {twoFaMode === 'password' && (
            <form onSubmit={(e) => void handleSend2FaCode(e)} className="space-y-3 pt-2 border-t border-slate-200">
              <div>
                <label
                  htmlFor="sec-2fa-password"
                  className="block text-xs font-medium text-slate-700 mb-1"
                >
                  {t.secCurrentPasswordLabel}
                </label>
                <input
                  id="sec-2fa-password"
                  type="password"
                  required
                  autoFocus
                  value={twoFaPassword}
                  onChange={(e) => setTwoFaPassword(e.target.value)}
                  placeholder="••••••••"
                  className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                />
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={twoFaBusy || !twoFaPassword || isOffline}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {twoFaBusy ? t.loadingWorkspace : t.secSendCodeBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setTwoFaMode('idle')}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
              </div>
            </form>
          )}

          {twoFaMode === 'otp' && twoFaChallenge && (
            <form onSubmit={(e) => void handleConfirm2FaToggle(e)} className="space-y-3 pt-2 border-t border-slate-200">
              <p className="text-xs text-slate-600">
                {t.sec2faOtpSubtitle}{' '}
                <span className="font-mono font-semibold text-slate-900" dir="ltr">
                  {twoFaChallenge.maskedEmail}
                </span>
              </p>
              <input
                type="text"
                inputMode="numeric"
                maxLength={6}
                autoFocus
                dir="ltr"
                value={twoFaOtp}
                onChange={(e) => setTwoFaOtp(e.target.value.replace(/\D/g, '').slice(0, 6))}
                placeholder="000000"
                className="w-full h-11 px-3 text-center text-lg font-mono font-bold tracking-[0.4em] tabular-nums bg-slate-50 border border-slate-300 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
              />
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="flex items-center gap-2">
                  <button
                    type="submit"
                    disabled={twoFaBusy || twoFaOtp.trim().length !== 6 || isOffline}
                    className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
                  >
                    {twoFaBusy ? t.loadingWorkspace : t.secConfirm2faChangeBtn}
                  </button>
                  <button
                    type="button"
                    onClick={() => {
                      setTwoFaMode('idle');
                      setTwoFaChallenge(null);
                    }}
                    className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg min-h-[40px] cursor-pointer"
                  >
                    {t.cancelBtn}
                  </button>
                </div>

                <button
                  type="button"
                  disabled={twoFaBusy || twoFaCooldown > 0 || isOffline}
                  onClick={() => void handleResend2FaCode()}
                  className="inline-flex items-center gap-1 text-xs font-semibold text-teal-700 hover:text-teal-900 disabled:text-slate-400 tabular-nums cursor-pointer"
                >
                  <RefreshCw className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                  <span>
                    {twoFaCooldown > 0 ? `${twoFaCooldown}s` : t.secResendOtpBtn}
                  </span>
                </button>
              </div>
            </form>
          )}
        </div>

        {/* Optional App Lock PIN Control */}
        <div className="border border-slate-200 rounded-xl p-5 space-y-4">
          <div className="flex items-start justify-between gap-3">
            <div className="flex items-start gap-2.5">
              <KeyRound className="w-4 h-4 text-teal-700 mt-0.5 shrink-0" aria-hidden="true" />
              <div>
                <h3 className="text-sm font-bold text-slate-900">{t.secAppPinSectionTitle}</h3>
                <p className="text-xs text-slate-600 mt-0.5 leading-relaxed">
                  {t.secAppPinSectionDesc}
                </p>
                {summary.appPinUpdatedAt && (
                  <p className="text-[11px] font-mono text-slate-500 mt-1 tabular-nums">
                    v{summary.appPinVersion} • {formatDateTime(summary.appPinUpdatedAt)}
                  </p>
                )}
              </div>
            </div>

            <span
              className={`px-2.5 py-1 text-[11px] font-semibold rounded border shrink-0 ${
                summary.appPinEnabled
                  ? 'bg-emerald-50 text-emerald-800 border-emerald-200'
                  : 'bg-slate-100 text-slate-700 border-slate-200'
              }`}
            >
              {summary.appPinEnabled ? t.secStatusEnabled : t.secStatusDisabled}
            </span>
          </div>

          {pinMode === 'idle' && (
            <div className="flex flex-wrap gap-2">
              <button
                type="button"
                disabled={loading || isOffline}
                onClick={() => {
                  setErrorMsg(null);
                  setSuccessMsg(null);
                  setCurrentPinInput('');
                  setCurrentPasswordForPin('');
                  setNewPinInput('');
                  setConfirmPinInput('');
                  setPinMode('set');
                }}
                className="inline-flex items-center gap-2 px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
              >
                {summary.appPinEnabled ? t.secChangeAppPinBtn : t.secEnableAppPinBtn}
              </button>

              {summary.appPinEnabled && (
                <>
                  {onLockAppNow && (
                    <button
                      type="button"
                      onClick={onLockAppNow}
                      className="inline-flex items-center gap-1.5 px-3.5 py-2 text-xs font-semibold text-amber-900 bg-amber-50 hover:bg-amber-100 border border-amber-200 rounded-lg min-h-[40px] cursor-pointer"
                    >
                      <Lock className="w-3.5 h-3.5 shrink-0" aria-hidden="true" />
                      <span>{t.secLockAppBtn}</span>
                    </button>
                  )}

                  <button
                    type="button"
                    disabled={loading || isOffline}
                    onClick={() => {
                      setErrorMsg(null);
                      setSuccessMsg(null);
                      setCurrentPinInput('');
                      setCurrentPasswordForPin('');
                      setPinMode('disable');
                    }}
                    className="inline-flex items-center gap-2 px-3.5 py-2 text-xs font-semibold text-slate-700 bg-slate-100 hover:bg-slate-200 border border-slate-200 disabled:opacity-50 rounded-lg min-h-[40px] cursor-pointer"
                  >
                    {t.secDisableAppPinBtn}
                  </button>
                </>
              )}
            </div>
          )}

          {pinMode === 'set' && (
            <form onSubmit={(e) => void handleSaveAppPin(e)} className="space-y-3 pt-2 border-t border-slate-200">
              {summary.appPinEnabled && (
                <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                  <div>
                    <label
                      htmlFor="sec-current-app-pin"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      {t.secCurrentAppPinLabel}
                    </label>
                    <input
                      id="sec-current-app-pin"
                      type="password"
                      inputMode="numeric"
                      maxLength={6}
                      dir="ltr"
                      value={currentPinInput}
                      onChange={(e) =>
                        setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                      }
                      placeholder="••••"
                      className="w-full h-10 px-3 text-sm font-mono tracking-[0.3em] tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                    />
                  </div>
                  <div>
                    <label
                      htmlFor="sec-pin-reauth-pw"
                      className="block text-xs font-medium text-slate-700 mb-1"
                    >
                      {t.secCurrentPasswordLabel}
                    </label>
                    <input
                      id="sec-pin-reauth-pw"
                      type="password"
                      value={currentPasswordForPin}
                      onChange={(e) => setCurrentPasswordForPin(e.target.value)}
                      placeholder="••••••••"
                      className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                    />
                  </div>
                </div>
              )}

              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="sec-new-app-pin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secRecoveryNewPinLabel}
                  </label>
                  <input
                    id="sec-new-app-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    dir="ltr"
                    value={newPinInput}
                    onChange={(e) =>
                      setNewPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="4–6 digits"
                    className="w-full h-10 px-3 text-sm font-mono tracking-[0.3em] tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
                <div>
                  <label
                    htmlFor="sec-confirm-app-pin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secRecoveryConfirmPinLabel}
                  </label>
                  <input
                    id="sec-confirm-app-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    required
                    dir="ltr"
                    value={confirmPinInput}
                    onChange={(e) =>
                      setConfirmPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="4–6 digits"
                    className="w-full h-10 px-3 text-sm font-mono tracking-[0.3em] tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900 focus:outline-none focus:border-teal-700 focus:bg-white"
                  />
                </div>
              </div>

              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={pinBusy || isOffline || !isValidAppPinFormat(newPinInput)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-teal-700 hover:bg-teal-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {pinBusy ? t.loadingWorkspace : t.saveProductBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setPinMode('idle')}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
              </div>
            </form>
          )}

          {pinMode === 'disable' && (
            <form onSubmit={(e) => void handleDisableAppPin(e)} className="space-y-3 pt-2 border-t border-slate-200">
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div>
                  <label
                    htmlFor="sec-disable-pin"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secCurrentAppPinLabel}
                  </label>
                  <input
                    id="sec-disable-pin"
                    type="password"
                    inputMode="numeric"
                    maxLength={6}
                    dir="ltr"
                    value={currentPinInput}
                    onChange={(e) =>
                      setCurrentPinInput(e.target.value.replace(/\D/g, '').slice(0, 6))
                    }
                    placeholder="••••"
                    className="w-full h-10 px-3 text-sm font-mono tracking-[0.3em] tabular-nums bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
                <div>
                  <label
                    htmlFor="sec-disable-pw"
                    className="block text-xs font-medium text-slate-700 mb-1"
                  >
                    {t.secCurrentPasswordLabel}
                  </label>
                  <input
                    id="sec-disable-pw"
                    type="password"
                    value={currentPasswordForPin}
                    onChange={(e) => setCurrentPasswordForPin(e.target.value)}
                    placeholder="••••••••"
                    className="w-full h-10 px-3 text-sm bg-slate-50 border border-slate-200 rounded-lg text-slate-900"
                  />
                </div>
              </div>
              <div className="flex items-center gap-2">
                <button
                  type="submit"
                  disabled={pinBusy || isOffline || (!currentPinInput && !currentPasswordForPin)}
                  className="px-4 py-2 text-xs font-semibold text-white bg-red-700 hover:bg-red-800 disabled:bg-slate-300 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {pinBusy ? t.loadingWorkspace : t.secDisableAppPinBtn}
                </button>
                <button
                  type="button"
                  onClick={() => setPinMode('idle')}
                  className="px-3 py-2 text-xs font-medium text-slate-600 hover:text-slate-900 rounded-lg min-h-[40px] cursor-pointer"
                >
                  {t.cancelBtn}
                </button>
              </div>
            </form>
          )}
        </div>
      </div>
    </section>
  );
}
