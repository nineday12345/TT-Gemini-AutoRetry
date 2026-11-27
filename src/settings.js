import {
    BLOCK_ERROR_FLOOR_MODES,
    DEFAULT_SETTINGS,
    EXTENSION_ID,
    LOCAL_STORAGE_KEY,
} from './constants.js';

function clampNumber(value, min, max, fallback) {
    const num = Number(value);
    if (!Number.isFinite(num)) return fallback;
    return Math.min(max, Math.max(min, num));
}

function clampInt(value, min, max, fallback) {
    return Math.trunc(clampNumber(value, min, max, fallback));
}

const VALID_BLOCK_MODES = new Set(Object.values(BLOCK_ERROR_FLOOR_MODES));

export function normalizeSettings(raw) {
    const input = raw && typeof raw === 'object' ? raw : {};
    const sources = input.sources && typeof input.sources === 'object' ? input.sources : {};
    const retryOn = input.retryOn && typeof input.retryOn === 'object' ? input.retryOn : {};

    const baseDelayMs = clampInt(input.baseDelayMs, 0, 120000, DEFAULT_SETTINGS.baseDelayMs);
    const maxDelayMs = clampInt(
        input.maxDelayMs,
        Math.max(baseDelayMs, 0),
        300000,
        Math.max(baseDelayMs, DEFAULT_SETTINGS.maxDelayMs),
    );

    const blockErrorFloorMode = VALID_BLOCK_MODES.has(input.blockErrorFloorMode)
        ? input.blockErrorFloorMode
        : DEFAULT_SETTINGS.blockErrorFloorMode;

    return {
        enabled: input.enabled !== undefined ? Boolean(input.enabled) : DEFAULT_SETTINGS.enabled,
        sources: {
            makersuite: sources.makersuite !== undefined ? Boolean(sources.makersuite) : DEFAULT_SETTINGS.sources.makersuite,
            vertexai: sources.vertexai !== undefined ? Boolean(sources.vertexai) : DEFAULT_SETTINGS.sources.vertexai,
            customGemini: sources.customGemini !== undefined ? Boolean(sources.customGemini) : DEFAULT_SETTINGS.sources.customGemini,
            directGoogleUrl: sources.directGoogleUrl !== undefined ? Boolean(sources.directGoogleUrl) : DEFAULT_SETTINGS.sources.directGoogleUrl,
        },
        retryOn: {
            status503: retryOn.status503 !== undefined ? Boolean(retryOn.status503) : DEFAULT_SETTINGS.retryOn.status503,
            status429: retryOn.status429 !== undefined ? Boolean(retryOn.status429) : DEFAULT_SETTINGS.retryOn.status429,
            status5xx: retryOn.status5xx !== undefined ? Boolean(retryOn.status5xx) : DEFAULT_SETTINGS.retryOn.status5xx,
            networkError: retryOn.networkError !== undefined ? Boolean(retryOn.networkError) : DEFAULT_SETTINGS.retryOn.networkError,
        },
        maxRetries: clampInt(input.maxRetries, 0, 50, DEFAULT_SETTINGS.maxRetries),
        baseDelayMs,
        backoffMultiplier: clampNumber(input.backoffMultiplier, 1, 5, DEFAULT_SETTINGS.backoffMultiplier),
        maxDelayMs,
        jitterMs: clampInt(input.jitterMs, 0, 10000, DEFAULT_SETTINGS.jitterMs),
        blockErrorFloorMode,
        showToast: input.showToast !== undefined ? Boolean(input.showToast) : DEFAULT_SETTINGS.showToast,
        debugLog: input.debugLog !== undefined ? Boolean(input.debugLog) : DEFAULT_SETTINGS.debugLog,
    };
}

function readLocalFallback(storage) {
    try {
        const raw = storage?.getItem?.(LOCAL_STORAGE_KEY);
        if (!raw) return null;
        return JSON.parse(raw);
    } catch {
        return null;
    }
}

function writeLocalFallback(storage, settings) {
    try {
        storage?.setItem?.(LOCAL_STORAGE_KEY, JSON.stringify(settings));
    } catch {
        // Storage may be unavailable in restricted contexts.
    }
}

export function createSettingsManager({
    getContext = () => globalThis.SillyTavern?.getContext?.(),
    storage = globalThis.localStorage,
} = {}) {
    const listeners = new Set();
    let current = normalizeSettings(readLocalFallback(storage));
    let boundToHost = false;

    function getHostStore() {
        try {
            const context = getContext?.();
            if (context && typeof context === 'object' && context.extensionSettings && typeof context.extensionSettings === 'object') {
                return { context, store: context.extensionSettings };
            }
        } catch {
            // Host context not ready yet.
        }
        return null;
    }

    function syncFromHost() {
        const host = getHostStore();
        if (!host) return current;
        if (!boundToHost) {
            boundToHost = true;
            const existing = host.store[EXTENSION_ID];
            if (existing && typeof existing === 'object') {
                current = normalizeSettings(existing);
            }
            host.store[EXTENSION_ID] = structuredClone(current);
            writeLocalFallback(storage, current);
        } else if (host.store[EXTENSION_ID] && typeof host.store[EXTENSION_ID] === 'object') {
            current = normalizeSettings(host.store[EXTENSION_ID]);
        }
        return current;
    }

    function getSettings() {
        if (!boundToHost) syncFromHost();
        return current;
    }

    function updateSettings(mutatorOrPatch) {
        const base = structuredClone(getSettings());
        const nextRaw = typeof mutatorOrPatch === 'function'
            ? mutatorOrPatch(base) ?? base
            : { ...base, ...mutatorOrPatch };
        current = normalizeSettings(nextRaw);

        const host = getHostStore();
        if (host) {
            boundToHost = true;
            host.store[EXTENSION_ID] = structuredClone(current);
            try {
                host.context.saveSettingsDebounced?.();
            } catch {
                // Ignore host save failure.
            }
        }
        writeLocalFallback(storage, current);

        for (const listener of listeners) {
            try {
                listener(current);
            } catch {
                // Keep UI listeners isolated.
            }
        }
        return current;
    }

    function resetSettings() {
        return updateSettings(structuredClone(DEFAULT_SETTINGS));
    }

    function subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    return {
        getSettings,
        updateSettings,
        resetSettings,
        syncFromHost,
        subscribe,
    };
}
