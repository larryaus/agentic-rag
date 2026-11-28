import { useEffect, useMemo, useRef, useState } from 'react';
import { flushSync } from 'react-dom';

import { beginDeviceUnlockRecovery } from './auth/auth';
import {
  createDeviceCredential,
  isDeviceUnlockAvailable,
  type DeviceCredential,
} from './auth/device-credential';
import {
  disableDeviceUnlock,
  enableDeviceUnlock,
  getSessionStatus,
  isSavedDeviceLock,
  lockSession,
  SESSION_STORAGE_KEY,
  unlockSession,
} from './auth/session';
import { AppShell } from './components/AppShell';
import { DeviceUnlockControls, DeviceUnlockScreen } from './components/DeviceUnlock';
import { LoginScreen } from './components/LoginScreen';
import { loadConfig } from './config';

function deviceUnlockError(cause: unknown): string {
  if (cause instanceof DOMException && cause.name === 'NotAllowedError') {
    return 'Device verification did not finish. Please try again.';
  }
  return cause instanceof Error && cause.message !== ''
    ? cause.message
    : 'Device unlock could not be completed. Please try again.';
}

export function App(props: { authError?: string }): React.JSX.Element {
  const config = useMemo(loadConfig, []);
  const [status, setStatus] = useState(getSessionStatus);
  const [lastSessionId, setLastSessionId] = useState<string>();
  const [shellVersion, setShellVersion] = useState(0);
  const [available, setAvailable] = useState(false);
  const [credential, setCredential] = useState<DeviceCredential>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState(props.authError);
  const action = useRef<AbortController | undefined>(undefined);

  useEffect(() => {
    let mounted = true;
    void isDeviceUnlockAvailable().then((supported) => {
      if (mounted) setAvailable(supported);
    });
    return () => { mounted = false; };
  }, []);

  useEffect(() => {
    const lockOpenSession = (): void => {
      const current = getSessionStatus();
      if (current === 'unlocked') lockSession();
      if (current === 'unlocked' || current === 'locked') {
        flushSync(() => setStatus('locked'));
      }
    };
    const onVisibilityChange = (): void => {
      if (document.visibilityState === 'hidden') lockOpenSession();
    };
    const onPageHide = (): void => {
      action.current?.abort();
      lockOpenSession();
    };
    const syncSession = (): void => {
      const current = getSessionStatus();
      setStatus(current);
      if (current === 'signed-out') setLastSessionId(undefined);
    };
    const onStorage = (event: StorageEvent): void => {
      if (event.key !== SESSION_STORAGE_KEY && event.key !== null) return;
      if (isSavedDeviceLock(event.oldValue) && getSessionStatus() === 'signed-in') {
        // A fresh login in another tab can replace the lock with a different account.
        setLastSessionId(undefined);
        setShellVersion((version) => version + 1);
      }
      syncSession();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);
    window.addEventListener('pagehide', onPageHide);
    window.addEventListener('pageshow', syncSession);
    window.addEventListener('storage', onStorage);
    return () => {
      action.current?.abort();
      action.current = undefined;
      document.removeEventListener('visibilitychange', onVisibilityChange);
      window.removeEventListener('pagehide', onPageHide);
      window.removeEventListener('pageshow', syncSession);
      window.removeEventListener('storage', onStorage);
    };
  }, []);

  const runAction = async (perform: (signal: AbortSignal) => void | Promise<void>): Promise<void> => {
    if (action.current !== undefined) return;
    const controller = new AbortController();
    action.current = controller;
    setBusy(true);
    setError(undefined);
    try {
      await perform(controller.signal);
      if (document.visibilityState === 'hidden' && getSessionStatus() === 'unlocked') {
        lockSession();
      }
    } catch (cause) {
      if (!controller.signal.aborted) setError(deviceUnlockError(cause));
    } finally {
      if (action.current === controller) {
        action.current = undefined;
        setBusy(false);
        setStatus(getSessionStatus());
      }
    }
  };

  if (status === 'signed-out') {
    return (
      <LoginScreen
        config={config}
        {...(props.authError === undefined ? {} : { error: props.authError })}
      />
    );
  }
  if (status === 'locked') {
    return (
      <DeviceUnlockScreen
        busy={busy}
        {...(error === undefined ? {} : { error })}
        onUnlock={() => void runAction(unlockSession)}
        onSignIn={() => void runAction(() => beginDeviceUnlockRecovery(config))}
      />
    );
  }

  return (
    <AppShell
      key={shellVersion}
      config={config}
      {...(lastSessionId === undefined ? {} : { initialSessionId: lastSessionId })}
      onSessionChange={setLastSessionId}
      deviceUnlockControls={available || status === 'unlocked' ? (
        <DeviceUnlockControls
          enabled={status === 'unlocked'}
          needsConfirmation={credential !== undefined}
          busy={busy}
          {...(error === undefined ? {} : { error })}
          onEnable={() => void runAction(async (signal) => {
            const created = await createDeviceCredential(signal);
            signal.throwIfAborted();
            setCredential(created);
          })}
          onConfirm={() => {
            if (credential === undefined) return;
            void runAction(async (signal) => {
              await enableDeviceUnlock(credential, signal);
              setCredential(undefined);
            });
          }}
          onCancel={() => {
            setCredential(undefined);
            setError(undefined);
          }}
          onLock={() => {
            lockSession();
            setStatus(getSessionStatus());
          }}
          onDisable={() => void runAction(disableDeviceUnlock)}
        />
      ) : undefined}
    />
  );
}
