import { CheckCircle2, RefreshCw, ShieldAlert, X } from 'lucide-react';
import { usePWAUpdate } from '../lib/usePwa';
import type { Language } from '../types';

interface PWAUpdatePromptProps {
  isOnline: boolean;
  pendingSyncCount: number;
  isSyncingOffline: boolean;
  onManualSync?: () => void;
  lang: Language;
}

export function PWAUpdatePrompt({
  isOnline,
  pendingSyncCount,
  isSyncingOffline,
  onManualSync,
  lang,
}: PWAUpdatePromptProps) {
  const {
    needRefresh,
    offlineReady,
    updating,
    applyUpdate,
    dismissNeedRefresh,
    dismissOfflineReady,
  } = usePWAUpdate();

  if (!needRefresh && !offlineReady) {
    return null;
  }

  if (needRefresh) {
    const hasPendingOffline = pendingSyncCount > 0;
    return (
      <div
        role="status"
        aria-live="polite"
        className="no-print fixed bottom-4 end-4 z-50 w-[min(420px,calc(100vw-2rem))] rounded-xl bg-white border border-slate-200 shadow-xl p-4 space-y-3"
      >
        <div className="flex items-start justify-between gap-3">
          <div className="flex items-start gap-2.5">
            <RefreshCw
              className="w-4 h-4 text-teal-700 mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <div className="space-y-1">
              <p className="text-sm font-bold text-slate-900">
                {lang === 'ur'
                  ? 'SmartBitz POS کی نئی اپڈیٹ دستیاب ہے'
                  : 'SmartBitz POS Update Ready'}
              </p>
              <p className="text-xs text-slate-600 leading-relaxed">
                {lang === 'ur'
                  ? 'آپ کے تمام محفوظ بل، انوینٹری اور آف لائن قطار محفوظ رہیں گے۔'
                  : 'Your local inventory, receipts, and offline queue remain safely preserved.'}
              </p>
            </div>
          </div>
          <button
            type="button"
            onClick={dismissNeedRefresh}
            aria-label={lang === 'ur' ? 'بند کریں' : 'Dismiss'}
            className="p-1 text-slate-400 hover:text-slate-700 rounded-lg cursor-pointer"
          >
            <X className="w-4 h-4" aria-hidden="true" />
          </button>
        </div>

        {hasPendingOffline && (
          <div className="flex items-start gap-2 rounded-lg bg-amber-50 border border-amber-200 px-3 py-2 text-xs text-amber-900">
            <ShieldAlert
              className="w-4 h-4 text-amber-700 mt-0.5 shrink-0"
              aria-hidden="true"
            />
            <span>
              {lang === 'ur'
                ? `${pendingSyncCount} آف لائن بل محفوظ ہیں۔ اپڈیٹ سے پہلے سنک کرنے کی تجویز دی جاتی ہے (یا محفوظ طریقے سے ری لوڈ کریں)۔`
                : `${pendingSyncCount} offline transaction(s) are queued safely in IndexedDB/localStorage. Syncing before reload is recommended.`}
            </span>
          </div>
        )}

        <div className="flex flex-wrap items-center justify-end gap-2">
          {hasPendingOffline && isOnline && onManualSync && (
            <button
              type="button"
              disabled={isSyncingOffline}
              onClick={onManualSync}
              className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-semibold bg-teal-50 text-teal-900 border border-teal-200 hover:bg-teal-100 disabled:opacity-50 cursor-pointer"
            >
              <RefreshCw
                className={`w-3.5 h-3.5 ${isSyncingOffline ? 'animate-spin' : ''}`}
                aria-hidden="true"
              />
              <span>
                {lang === 'ur' ? 'پہلے سنک کریں' : 'Sync Pending First'}
              </span>
            </button>
          )}

          <button
            type="button"
            onClick={dismissNeedRefresh}
            className="px-3 py-1.5 rounded-lg text-xs font-medium text-slate-700 bg-slate-100 hover:bg-slate-200 cursor-pointer"
          >
            {lang === 'ur' ? 'بعد میں' : 'Later'}
          </button>

          <button
            type="button"
            disabled={updating || isSyncingOffline}
            onClick={() => void applyUpdate()}
            className="inline-flex items-center gap-1.5 px-3.5 py-1.5 rounded-lg text-xs font-semibold bg-teal-700 text-white hover:bg-teal-800 disabled:opacity-50 cursor-pointer"
          >
            <RefreshCw
              className={`w-3.5 h-3.5 ${updating ? 'animate-spin' : ''}`}
              aria-hidden="true"
            />
            <span>
              {updating
                ? lang === 'ur'
                  ? 'اپڈیٹ ہو رہا ہے...'
                  : 'Updating...'
                : lang === 'ur'
                ? 'محفوظ اپڈیٹ کریں'
                : 'Update Safely'}
            </span>
          </button>
        </div>
      </div>
    );
  }

  return (
    <div
      role="status"
      aria-live="polite"
      className="no-print fixed bottom-4 end-4 z-50 flex items-center gap-2.5 rounded-xl bg-emerald-950 text-white px-3.5 py-2.5 text-xs font-medium shadow-lg border border-emerald-800"
    >
      <CheckCircle2 className="w-4 h-4 text-emerald-400 shrink-0" aria-hidden="true" />
      <span>
        {lang === 'ur'
          ? 'SmartBitz POS آف لائن استعمال کے لیے تیار ہے۔'
          : 'SmartBitz POS app shell cached for offline startup.'}
      </span>
      <button
        type="button"
        onClick={dismissOfflineReady}
        aria-label={lang === 'ur' ? 'بند کریں' : 'Dismiss'}
        className="p-0.5 text-emerald-300 hover:text-white rounded cursor-pointer"
      >
        <X className="w-3.5 h-3.5" aria-hidden="true" />
      </button>
    </div>
  );
}
