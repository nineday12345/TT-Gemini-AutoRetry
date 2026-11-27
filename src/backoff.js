export function createAbortError(message = 'The operation was aborted.') {
    if (typeof DOMException === 'function') {
        return new DOMException(message, 'AbortError');
    }
    const error = new Error(message);
    error.name = 'AbortError';
    return error;
}

export function isAbortError(error) {
    if (!error) return false;
    if (error.name === 'AbortError') return true;
    const msg = typeof error === 'string' ? error : String(error.message ?? '');
    return /(?:aborted|cancelled by user|generation cancelled)/i.test(msg);
}

/**
 * Compute retry delay in milliseconds.
 * `attempt` is 1-based (1 = delay before the 1st retry).
 */
export function computeRetryDelayMs(attempt, settings, randomFn = Math.random) {
    const baseDelayMs = Math.max(0, Number(settings?.baseDelayMs) || 0);
    const jitterMs = Math.max(0, Number(settings?.jitterMs) || 0);

    if (baseDelayMs === 0 && jitterMs === 0) {
        return 0;
    }

    const multiplier = Math.max(1, Number(settings?.backoffMultiplier) || 1);
    const maxDelayMs = Math.max(baseDelayMs, Number(settings?.maxDelayMs) || 15000);
    const exponent = Math.max(0, (Number(attempt) || 1) - 1);
    const scaled = baseDelayMs > 0
        ? Math.min(maxDelayMs, Math.round(baseDelayMs * Math.pow(multiplier, exponent)))
        : 0;
    const jitter = jitterMs > 0 ? Math.floor(Math.max(0, Math.min(1, randomFn())) * (jitterMs + 1)) : 0;

    return scaled + jitter;
}

/**
 * Abortable sleep that supports both AbortSignal and manual cancellation hooks.
 * Even when `ms === 0`, yields one timer tick so the UI can paint progress toasts
 * and process user Stop clicks immediately.
 */
export function sleepAbortable(ms, { signal = null, registerCancel = null } = {}) {
    if (signal?.aborted) {
        return Promise.reject(createAbortError());
    }

    const waitMs = Math.max(0, Math.trunc(Number(ms) || 0));

    return new Promise((resolve, reject) => {
        let settled = false;
        let timerId = null;

        const cleanup = () => {
            if (timerId !== null) {
                clearTimeout(timerId);
                timerId = null;
            }
            if (signal) {
                signal.removeEventListener('abort', onAbort);
            }
            if (typeof registerCancel === 'function') {
                registerCancel(null);
            }
        };

        const onAbort = () => {
            if (settled) return;
            settled = true;
            cleanup();
            reject(createAbortError());
        };

        if (signal) {
            signal.addEventListener('abort', onAbort, { once: true });
        }

        if (typeof registerCancel === 'function') {
            registerCancel(onAbort);
        }

        timerId = setTimeout(() => {
            if (settled) return;
            settled = true;
            cleanup();
            resolve();
        }, waitMs);
    });
}
