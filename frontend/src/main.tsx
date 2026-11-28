import { StrictMode } from 'react';
import { createRoot } from 'react-dom/client';

import { App } from './App';
import { completeCallback, continueDeviceUnlockRecovery } from './auth/auth';
import { loadConfig } from './config';
import { registerServiceWorker } from './pwa';
import './styles.css';

async function start(): Promise<void> {
  let authError: string | undefined;
  if (window.location.pathname === '/callback') {
    try {
      await completeCallback(loadConfig());
    } catch (cause) {
      authError =
        cause instanceof Error ? cause.message : 'Authentication failed';
    } finally {
      window.history.replaceState({}, '', '/');
    }
  } else {
    try {
      await continueDeviceUnlockRecovery(loadConfig());
    } catch (cause) {
      authError = cause instanceof Error ? cause.message : 'Could not restart sign-in';
    }
  }
  const root = document.getElementById('root');
  if (root === null) throw new Error('Missing application root');
  createRoot(root).render(
    <StrictMode>
      <App {...(authError === undefined ? {} : { authError })} />
    </StrictMode>,
  );
}

void start();
registerServiceWorker();
