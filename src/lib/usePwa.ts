import { useCallback, useEffect, useRef, useState } from 'react';
import { registerSW } from 'virtual:pwa-register';

export interface BeforeInstallPromptEvent extends Event {
  prompt: () => Promise<void>;
  userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>;
}

function isRunningInNativeWrapper(): boolean {
  if (typeof window === 'undefined') return false;
  if (Boolean(window.smartbitzDesktop?.isElectron)) return true;
  if (Boolean(window.Capacitor?.isNativePlatform?.())) return true;
  return false;
}

function isStandaloneDisplayMode(): boolean {
  if (typeof window === 'undefined') return false;
  const mediaStandalone =
    typeof window.matchMedia === 'function' &&
    window.matchMedia('(display-mode: standalone)').matches;
  const iosStandalone =
    (window.navigator as unknown as { standalone?: boolean }).standalone === true;
  return Boolean(mediaStandalone || iosStandalone);
}

export function usePWAInstall() {
  const [deferredPrompt, setDeferredPrompt] =
    useState<BeforeInstallPromptEvent | null>(null);
  const [isInstalled, setIsInstalled] = useState<boolean>(() =>
    isStandaloneDisplayMode()
  );
  const [isNativeWrapper, setIsNativeWrapper] = useState<boolean>(() =>
    isRunningInNativeWrapper()
  );
  const [isIOS, setIsIOS] = useState(false);

  useEffect(() => {
    setIsInstalled(isStandaloneDisplayMode());
    setIsNativeWrapper(isRunningInNativeWrapper());

    const ua = window.navigator.userAgent.toLowerCase();
    setIsIOS(/iphone|ipad|ipod/.test(ua));

    const handleBeforeInstallPrompt = (e: Event) => {
      e.preventDefault();
      setDeferredPrompt(e as BeforeInstallPromptEvent);
    };

    const handleAppInstalled = () => {
      setIsInstalled(true);
      setDeferredPrompt(null);
    };

    const mediaQuery =
      typeof window.matchMedia === 'function'
        ? window.matchMedia('(display-mode: standalone)')
        : null;
    const handleDisplayChange = () => {
      if (isStandaloneDisplayMode()) {
        setIsInstalled(true);
      }
    };

    window.addEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
    window.addEventListener('appinstalled', handleAppInstalled);
    mediaQuery?.addEventListener?.('change', handleDisplayChange);

    return () => {
      window.removeEventListener('beforeinstallprompt', handleBeforeInstallPrompt);
      window.removeEventListener('appinstalled', handleAppInstalled);
      mediaQuery?.removeEventListener?.('change', handleDisplayChange);
    };
  }, []);

  const install = useCallback(async (): Promise<boolean> => {
    if (!deferredPrompt) return false;
    await deferredPrompt.prompt();
    const { outcome } = await deferredPrompt.userChoice;
    if (outcome === 'accepted') {
      setIsInstalled(true);
      setDeferredPrompt(null);
      return true;
    }
    return false;
  }, [deferredPrompt]);

  return {
    isInstallable: !isInstalled && !isNativeWrapper && Boolean(deferredPrompt),
    isInstalled: isInstalled || isNativeWrapper,
    isIOS: !isInstalled && !isNativeWrapper && isIOS,
    install,
  };
}

export function usePWAUpdate() {
  const [needRefresh, setNeedRefresh] = useState(false);
  const [offlineReady, setOfflineReady] = useState(false);
  const [updating, setUpdating] = useState(false);
  const updateSwRef = useRef<((reloadPage?: boolean) => Promise<void>) | null>(
    null
  );

  useEffect(() => {
    if (typeof window === 'undefined' || !('serviceWorker' in navigator)) {
      return;
    }
    if (isRunningInNativeWrapper()) {
      void navigator.serviceWorker
        .getRegistrations()
        .then((regs) => Promise.all(regs.map((r) => r.unregister())))
        .catch(() => undefined);
      return;
    }

    // Request persistent browser storage so IndexedDB / localStorage offline queues resist eviction
    try {
      const storage = navigator.storage as
        | { persist?: () => Promise<boolean> }
        | undefined;
      void storage?.persist?.().catch(() => undefined);
    } catch {
      // Ignore unsupported storage persistence API
    }

    try {
      const updateSW = registerSW({
        immediate: true,
        onNeedRefresh() {
          setNeedRefresh(true);
        },
        onOfflineReady() {
          setOfflineReady(true);
        },
        onRegisteredSW(_swUrl, registration) {
          if (!registration) return;
          // Periodically check for waiting updates while online without forcing a reload
          const interval = window.setInterval(() => {
            if (navigator.onLine) {
              void registration.update().catch(() => undefined);
            }
          }, 60 * 60 * 1000);
          window.addEventListener(
            'beforeunload',
            () => window.clearInterval(interval),
            { once: true }
          );
        },
        onRegisterError() {
          // Do not disrupt POS billing if service worker registration is unavailable
        },
      });
      updateSwRef.current = updateSW;
    } catch {
      // Safe fallback when SW API is restricted
    }
  }, []);

  const applyUpdate = useCallback(async () => {
    if (!updateSwRef.current || updating) return;
    setUpdating(true);
    try {
      await updateSwRef.current(true);
    } finally {
      setUpdating(false);
    }
  }, [updating]);

  const dismissNeedRefresh = useCallback(() => {
    setNeedRefresh(false);
  }, []);

  const dismissOfflineReady = useCallback(() => {
    setOfflineReady(false);
  }, []);

  return {
    needRefresh,
    offlineReady,
    updating,
    applyUpdate,
    dismissNeedRefresh,
    dismissOfflineReady,
  };
}
