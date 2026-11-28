import { useState } from 'react';
import { Download, Share, X } from 'lucide-react';
import { usePWAInstall } from '../lib/usePwa';
import type { Language } from '../types';

interface PWAInstallButtonProps {
  lang: Language;
  variant?: 'topbar' | 'auth';
}

export function PWAInstallButton({
  lang,
  variant = 'topbar',
}: PWAInstallButtonProps) {
  const { isInstallable, isInstalled, isIOS, install } = usePWAInstall();
  const [showIOSGuide, setShowIOSGuide] = useState(false);

  if (isInstalled) {
    return null;
  }

  const labelInstall = lang === 'ur' ? 'ایپ انسٹال کریں' : 'Install App';
  const labelIOS = lang === 'ur' ? 'iOS انسٹال' : 'Install App';

  if (isInstallable) {
    return (
      <button
        type="button"
        onClick={() => void install()}
        aria-label={labelInstall}
        className={
          variant === 'auth'
            ? 'inline-flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer'
            : 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] cursor-pointer'
        }
      >
        <Download className="w-3.5 h-3.5 shrink-0 text-teal-700" aria-hidden="true" />
        <span>{labelInstall}</span>
      </button>
    );
  }

  if (isIOS) {
    return (
      <>
        <button
          type="button"
          onClick={() => setShowIOSGuide(true)}
          aria-label={labelIOS}
          className={
            variant === 'auth'
              ? 'inline-flex items-center gap-2 px-3.5 py-2 text-xs sm:text-sm font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[40px] cursor-pointer'
              : 'inline-flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-teal-900 bg-teal-50 hover:bg-teal-100 border border-teal-200 rounded-lg transition-colors whitespace-nowrap shrink-0 min-h-[38px] cursor-pointer'
          }
        >
          <Share className="w-3.5 h-3.5 shrink-0 text-teal-700" aria-hidden="true" />
          <span>{labelIOS}</span>
        </button>

        {showIOSGuide && (
          <div
            className="no-print fixed inset-0 z-50 flex items-center justify-center bg-slate-900/50 p-4"
            role="dialog"
            aria-modal="true"
            aria-labelledby="pwa-ios-install-title"
          >
            <div className="w-full max-w-sm rounded-xl bg-white border border-slate-200 p-6 shadow-xl space-y-4">
              <div className="flex items-start justify-between gap-3">
                <h3
                  id="pwa-ios-install-title"
                  className="text-base font-bold text-slate-900"
                >
                  {lang === 'ur'
                    ? 'iPhone / iPad پر SmartBitz POS انسٹال کریں'
                    : 'Install SmartBitz POS on iPhone / iPad'}
                </h3>
                <button
                  type="button"
                  onClick={() => setShowIOSGuide(false)}
                  aria-label={lang === 'ur' ? 'بند کریں' : 'Close'}
                  className="p-1 text-slate-500 hover:text-slate-800 rounded-lg cursor-pointer"
                >
                  <X className="w-4 h-4" aria-hidden="true" />
                </button>
              </div>

              <ol className="space-y-2 text-sm text-slate-700 leading-relaxed list-decimal ps-5">
                <li>
                  {lang === 'ur'
                    ? 'Safari ٹول بار میں Share بٹن دبائیں۔'
                    : 'Tap the Share button in the Safari toolbar.'}
                </li>
                <li>
                  {lang === 'ur'
                    ? 'نیچے سکرول کریں اور Add to Home Screen منتخب کریں۔'
                    : 'Scroll down and tap Add to Home Screen.'}
                </li>
                <li>
                  {lang === 'ur'
                    ? 'ایپ شامل کرنے کے لیے Add پر ٹیپ کریں۔'
                    : 'Tap Add to install SmartBitz POS as a standalone app.'}
                </li>
              </ol>

              <button
                type="button"
                onClick={() => setShowIOSGuide(false)}
                className="w-full rounded-lg bg-slate-900 py-2.5 text-sm font-semibold text-white hover:bg-slate-800 cursor-pointer"
              >
                {lang === 'ur' ? 'سمجھ آ گیا' : 'Got it'}
              </button>
            </div>
          </div>
        )}
      </>
    );
  }

  return null;
}
