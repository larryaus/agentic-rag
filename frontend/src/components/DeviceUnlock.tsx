import { useEffect, useRef } from 'react';

export function DeviceUnlockControls(props: {
  enabled: boolean;
  needsConfirmation: boolean;
  busy: boolean;
  error?: string;
  onEnable: () => void;
  onConfirm: () => void;
  onCancel: () => void;
  onLock: () => void;
  onDisable: () => void;
}): React.JSX.Element {
  return (
    <section
      className="device-unlock-settings"
      aria-labelledby="device-unlock-title"
    >
      <h2 id="device-unlock-title">Device unlock</h2>
      {props.enabled ? null : (
        <p>
          {props.needsConfirmation
            ? 'Verify once more to finish setup.'
            : 'Require device verification when you return to the app.'}
        </p>
      )}
      {props.error === undefined ? null : (
        <p className="error-banner" role="alert">
          {props.error}
        </p>
      )}
      <div className="device-unlock-actions">
        {props.enabled ? (
          <>
            <button
              type="button"
              className="primary-button"
              disabled={props.busy}
              onClick={props.onLock}
            >
              Lock now
            </button>
            <button
              type="button"
              className="device-unlock-secondary"
              disabled={props.busy}
              onClick={props.onDisable}
            >
              Turn off device unlock
            </button>
          </>
        ) : props.needsConfirmation ? (
          <>
            <button
              type="button"
              className="primary-button"
              disabled={props.busy}
              onClick={props.onConfirm}
            >
              Confirm device unlock
            </button>
            <button
              type="button"
              className="device-unlock-secondary"
              disabled={props.busy}
              onClick={props.onCancel}
            >
              Cancel
            </button>
          </>
        ) : (
          <button
            type="button"
            className="primary-button"
            disabled={props.busy}
            onClick={props.onEnable}
          >
            Enable device unlock
          </button>
        )}
      </div>
      <p className="device-unlock-status" role="status">
        {props.busy ? 'Follow the prompt on your device.' : ''}
      </p>
    </section>
  );
}

export function DeviceUnlockScreen(props: {
  busy: boolean;
  error?: string;
  onUnlock: () => void;
  onSignIn: () => void;
}): React.JSX.Element {
  const heading = useRef<HTMLHeadingElement>(null);

  useEffect(() => {
    heading.current?.focus();
  }, []);

  return (
    <main className="login-screen">
      <section
        className="login-card device-unlock-card"
        aria-labelledby="locked-app-title"
      >
        <h1 id="locked-app-title" ref={heading} tabIndex={-1}>
          Unlock Knowledge Base Assistant
        </h1>
        <p>Use your fingerprint, face, or device passcode to continue.</p>
        {props.error === undefined ? null : (
          <p className="error-banner" role="alert">
            {props.error}
          </p>
        )}
        <button
          type="button"
          className="primary-button"
          disabled={props.busy}
          onClick={props.onUnlock}
        >
          Unlock
        </button>
        <p className="device-unlock-status" role="status">
          {props.busy ? 'Follow the prompt on your device.' : ''}
        </p>
        <div className="device-unlock-recovery">
          <button
            type="button"
            className="device-unlock-secondary"
            aria-describedby="device-unlock-reset"
            disabled={props.busy}
            onClick={props.onSignIn}
          >
            Sign in again
          </button>
          <p id="device-unlock-reset">A fresh sign-in turns off the lock for this app.</p>
        </div>
      </section>
    </main>
  );
}
