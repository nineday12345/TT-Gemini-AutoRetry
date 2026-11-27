import { EXTENSION_DISPLAY_NAME } from './constants.js';

export function createRetryNotifier({
    target = globalThis,
    getSettings = () => ({ showToast: true, debugLog: false }),
    localize = (fallback) => fallback,
} = {}) {
    let activeProgressToast = null;

    function clearProgressToast() {
        if (!activeProgressToast) return;
        try {
            if (typeof target.toastr?.clear === 'function') {
                target.toastr.clear(activeProgressToast, { force: true });
            } else if (typeof activeProgressToast.remove === 'function') {
                activeProgressToast.remove();
            }
        } catch {
            // Ignore toastr cleanup failures.
        }
        activeProgressToast = null;
    }

    function logDebug(...args) {
        if (getSettings()?.debugLog) {
            console.log(`[${EXTENSION_DISPLAY_NAME}]`, ...args);
        }
    }

    function showRetrying({ source, attempt, maxRetries, status, delayMs }) {
        const statusLabel = status ? String(status) : 'Error';
        const delayLabel = delayMs > 0
            ? localize('tt_gemini_retry.toast.wait_seconds', { seconds: (delayMs / 1000).toFixed(delayMs >= 1000 ? 1 : 2) })
            : localize('tt_gemini_retry.toast.instant');
        const message = localize('tt_gemini_retry.toast.retrying', {
            source: source || 'Gemini',
            status: statusLabel,
            attempt,
            maxRetries,
            delay: delayLabel,
        });

        logDebug(message);

        if (!getSettings()?.showToast) return;
        const toastr = target.toastr;
        if (!toastr || typeof toastr.info !== 'function') return;

        clearProgressToast();
        try {
            activeProgressToast = toastr.info(message, EXTENSION_DISPLAY_NAME, {
                timeOut: Math.max(3500, delayMs + 2500),
                extendedTimeOut: 1000,
                tapToDismiss: true,
                progressBar: delayMs > 0,
            });
        } catch {
            activeProgressToast = null;
        }
    }

    function showRecovered({ source, attempts }) {
        clearProgressToast();
        const message = localize('tt_gemini_retry.toast.recovered', {
            source: source || 'Gemini',
            attempts,
        });
        logDebug(message);

        if (!getSettings()?.showToast) return;
        const toastr = target.toastr;
        if (!toastr || typeof toastr.success !== 'function') return;

        try {
            toastr.success(message, EXTENSION_DISPLAY_NAME, {
                timeOut: 2500,
                extendedTimeOut: 1000,
                preventDuplicates: true,
            });
        } catch {
            // Ignore toast errors.
        }
    }

    function showExhausted({ source, attempts, status, willShowHostError = false }) {
        clearProgressToast();
        const message = localize('tt_gemini_retry.toast.exhausted', {
            source: source || 'Gemini',
            attempts,
            status: status || 'Error',
        });
        logDebug(message);

        if (!getSettings()?.showToast || willShowHostError) return;
        const toastr = target.toastr;
        if (!toastr || typeof toastr.error !== 'function') return;

        try {
            toastr.error(message, EXTENSION_DISPLAY_NAME, {
                timeOut: 6000,
                preventDuplicates: true,
            });
        } catch {
            // Ignore toast errors.
        }
    }

    return {
        showRetrying,
        showRecovered,
        showExhausted,
        clearProgressToast,
        logDebug,
    };
}
