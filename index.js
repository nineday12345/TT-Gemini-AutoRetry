import { EXTENSION_DISPLAY_NAME } from './src/constants.js';
import { createLocalizer } from './src/i18n.js';
import { createSettingsManager } from './src/settings.js';
import { createRetryTracker } from './src/tracker.js';
import { createRetryNotifier } from './src/notifier.js';
import { installTauriInvokeRetry } from './src/tauri-invoke-retry.js';
import { installFetchRetryAndGuard } from './src/fetch-retry-guard.js';
import { createSettingsUi } from './src/ui.js';

let initialized = false;
let runtimeHandle = null;

function waitForSettingsContainer(documentRef = globalThis.document, timeoutMs = 15_000) {
    if (!documentRef || typeof documentRef.getElementById !== 'function') {
        return Promise.resolve(false);
    }
    const findContainer = () => documentRef.getElementById('extensions_settings2')
        ?? documentRef.getElementById('extensions_settings');
    if (findContainer()) return Promise.resolve(true);

    return new Promise((resolve) => {
        if (!documentRef?.documentElement || typeof MutationObserver !== 'function') {
            resolve(false);
            return;
        }
        let finished = false;
        const finish = (found) => {
            if (finished) return;
            finished = true;
            clearTimeout(timer);
            observer.disconnect();
            resolve(found);
        };
        const observer = new MutationObserver(() => {
            if (findContainer()) finish(true);
        });
        const timer = setTimeout(() => finish(Boolean(findContainer())), timeoutMs);
        observer.observe(documentRef.documentElement, { childList: true, subtree: true });
    });
}

function getTranslateFn(target = globalThis) {
    try {
        const fn = target.SillyTavern?.getContext?.()?.translate;
        return typeof fn === 'function' ? fn : null;
    } catch {
        return null;
    }
}

/**
 * Extension entry point called by TauriTavern's `hooks.activate`.
 * Installs both the Tauri `invoke` interceptor and the `window.fetch` guard
 * synchronously BEFORE any `await`, so it always wraps strictly underneath
 * later extensions (`ST-Vertex-PayGo` at 50, `JS-Slash-Runner` at 100, `shujuku` at 200).
 */
export function init(target = globalThis) {
    if (initialized) return runtimeHandle;
    initialized = true;

    const settingsManager = createSettingsManager({
        getContext: () => target.SillyTavern?.getContext?.(),
        storage: target.localStorage,
    });
    const localize = createLocalizer({
        target,
        translate: (fallback, key) => getTranslateFn(target)?.(fallback, key) ?? fallback,
    });
    const tracker = createRetryTracker();
    const notifier = createRetryNotifier({
        target,
        getSettings: () => settingsManager.getSettings(),
        localize,
    });

    // 1. Primary layer: Tauri native invoke interception (synchronous).
    let invokeLayer = installTauriInvokeRetry({
        target,
        getSettings: () => settingsManager.getSettings(),
        notifier,
        tracker,
    });

    // 2. Fetch layer: always installed synchronously at loading_order 10 for:
    //    - Blocking TauriTavern synthetic HTTP 200 [API Error] floors (prevents DB false table-fills)
    //    - Automatic fallback retry if Tauri invoke isn't writable or running on Web ST
    //    - Direct external Google API retries (e.g. database direct API mode)
    const fetchLayer = installFetchRetryAndGuard({
        target,
        getSettings: () => settingsManager.getSettings(),
        isInvokeLayerActive: () => invokeLayer.active,
        getTranslate: () => getTranslateFn(target),
        notifier,
        tracker,
        origin: target.location?.origin,
    });

    let ui = null;
    let destroyed = false;

    const destroy = () => {
        if (destroyed) return;
        destroyed = true;
        ui?.destroy?.();
        ui = null;
        fetchLayer?.destroy?.();
        invokeLayer?.destroy?.();
        notifier.clearProgressToast();
        if (target.__TT_GEMINI_AUTO_RETRY__ === runtimeHandle) {
            delete target.__TT_GEMINI_AUTO_RETRY__;
        }
        initialized = false;
        runtimeHandle = null;
    };

    runtimeHandle = {
        getMode: () => (invokeLayer.active ? 'invoke' : 'fetch'),
        getSettings: () => settingsManager.getSettings(),
        updateSettings: (patch) => settingsManager.updateSettings(patch),
        getStats: () => tracker.getSnapshot(),
        destroy,
    };

    target.__TT_GEMINI_AUTO_RETRY__ = runtimeHandle;

    console.info(
        `[${EXTENSION_DISPLAY_NAME}] Installed (${invokeLayer.active ? 'Tauri invoke + error-floor guard' : 'fetch fallback + error-floor guard'}).`,
    );

    // 3. Deferred host sync & UI mount (non-blocking so loading_order stays deterministic).
    void (async () => {
        try {
            if (target.__TAURITAVERN__?.ready) {
                await target.__TAURITAVERN__.ready;
            }
            if (destroyed) return;

            // If __TAURI__.core became available after module evaluation, attach invoke layer now.
            if (!invokeLayer.active) {
                invokeLayer = installTauriInvokeRetry({
                    target,
                    getSettings: () => settingsManager.getSettings(),
                    notifier,
                    tracker,
                });
            }

            settingsManager.syncFromHost();
            const hasContainer = await waitForSettingsContainer(target.document);
            if (destroyed || !hasContainer) return;

            settingsManager.syncFromHost();
            ui = createSettingsUi({
                documentRef: target.document,
                settingsManager,
                tracker,
                localize,
                getEngineMode: () => (invokeLayer.active ? 'invoke' : 'fetch'),
            });
        } catch (error) {
            console.error(`[${EXTENSION_DISPLAY_NAME}] Failed to mount settings UI:`, error);
        }
    })();

    return runtimeHandle;
}

// Auto-bootstrap when loaded in standard SillyTavern hosts that do not call `hooks.activate`.
if (typeof globalThis.document !== 'undefined') {
    const scheduleAutoInit = () => {
        if (!initialized) {
            init(globalThis);
        }
    };
    if (globalThis.document.readyState === 'loading') {
        globalThis.document.addEventListener('DOMContentLoaded', scheduleAutoInit, { once: true });
    } else {
        queueMicrotask(scheduleAutoInit);
    }
}
