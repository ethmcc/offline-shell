export function supportsOffline(): boolean {
  try {
    return globalThis.isSecureContext === true && globalThis.navigator?.serviceWorker != null;
  } catch {
    return false;
  }
}

type FailureReason = 'unsupported' | 'registration' | 'installation' | 'timeout' |
  'protocol' | 'missing' | 'storage';

export type Status = { version?: string; updateWaiting: boolean } & (
  | { ready: true; version: string }
  | { ready: false; reason: FailureReason }
);

type Verification = { ready: true; version: string } |
  { ready: false; reason: FailureReason; version?: string };

function readReply(data: unknown): Verification {
  if (typeof data === 'object' && data !== null) {
    const { type, protocol, version, status } = data as Record<string, unknown>;
    if (type === 'offline-shell/verify' && protocol === 1 &&
        typeof version === 'string' && version.length === 64 && !/[^a-f0-9]/.test(version)) {
      if (status === 'complete') return { ready: true, version };
      if (status === 'missing') return { ready: false, reason: 'missing', version };
      if (status === 'storage-error') return { ready: false, reason: 'storage', version };
    }
  }
  return { ready: false, reason: 'protocol' };
}

// A state change invalidates the attempt, even if the old worker never replies.
async function checkWorker(worker: ServiceWorker, timeout: Promise<null>) {
  let channel: MessageChannel | undefined;
  const listeners = new AbortController();
  try {
    const attempt = new Promise<Verification | undefined>(resolve => {
      worker.addEventListener('statechange', () => resolve(undefined), { signal: listeners.signal });
      if (worker.state !== 'activated') return;

      channel = new MessageChannel();
      channel.port1.onmessage = event => resolve(readReply(event.data));
      channel.port1.onmessageerror = () => resolve({ ready: false, reason: 'protocol' });
      worker.postMessage({ type: 'offline-shell/verify', protocol: 1 }, [channel.port2]);
    });
    return await Promise.race([attempt, timeout]);
  } catch {
    return { ready: false, reason: 'protocol' } as const;
  } finally {
    listeners.abort();
    channel?.port1.close();
    channel?.port2.close();
  }
}

export async function registerOffline({
  workerUrl,
  timeoutMs = 10000,
}: { workerUrl: string | URL; timeoutMs?: number }): Promise<Status> {
  if (!supportsOffline() || typeof globalThis.MessageChannel !== 'function') {
    return { ready: false, reason: 'unsupported', updateWaiting: false };
  }

  let registration: ServiceWorkerRegistration | null = null;
  const status = (result: Verification): Status =>
    ({ ...result, updateWaiting: Boolean(registration?.waiting) });
  let timer!: ReturnType<typeof setTimeout>;
  const timeout = new Promise<null>(resolve => {
    timer = setTimeout(() => resolve(null), timeoutMs);
  });

  try {
    const url = new URL(workerUrl, document.baseURI);
    registration = await Promise.race([navigator.serviceWorker.register(url.href), timeout]);
    if (!registration) return status({ ready: false, reason: 'timeout' });

    const scope = new URL(registration.scope);
    const page = new URL(document.URL);
    if (page.origin !== scope.origin || !page.pathname.startsWith(scope.pathname)) {
      return status({ ready: false, reason: 'registration' });
    }

    while (true) {
      const worker = [registration.active, registration.waiting, registration.installing]
        .find(candidate => candidate && candidate.state !== 'redundant');
      if (!worker) return status({ ready: false, reason: 'installation' });

      const result = await checkWorker(worker, timeout);
      if (result === null) return status({ ready: false, reason: 'timeout' });
      if (result && registration.active === worker && worker.state === 'activated') {
        return status(result);
      }
    }
  } catch {
    return status({ ready: false, reason: 'registration' });
  } finally {
    clearTimeout(timer);
  }
}
