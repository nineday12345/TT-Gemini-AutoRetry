export const EXTENSION_ID = 'tt_gemini_auto_retry';
export const EXTENSION_DISPLAY_NAME = 'TT Gemini Auto-Retry';
export const GENERATE_PATH = '/api/backends/chat-completions/generate';
export const LOCAL_STORAGE_KEY = 'tt_gemini_auto_retry_settings_v1';

export const INVOKE_WRAPPER_MARKER = Symbol.for('tt.geminiAutoRetry.invokeWrapper');
export const FETCH_WRAPPER_MARKER = Symbol.for('tt.geminiAutoRetry.fetchWrapper');

export const BLOCK_ERROR_FLOOR_MODES = Object.freeze({
    ALL: 'all',
    RETRYABLE: 'retryable',
    OFF: 'off',
});

export const DEFAULT_SETTINGS = Object.freeze({
    enabled: true,
    sources: Object.freeze({
        makersuite: true,
        vertexai: true,
        customGemini: true,
        directGoogleUrl: true,
    }),
    retryOn: Object.freeze({
        status503: true,
        status429: true,
        status5xx: false,
        networkError: false,
    }),
    maxRetries: 10,
    baseDelayMs: 0,
    backoffMultiplier: 1,
    maxDelayMs: 15000,
    jitterMs: 0,
    blockErrorFloorMode: BLOCK_ERROR_FLOOR_MODES.ALL,
    showToast: true,
    debugLog: false,
});

export const PRESET_PROFILES = Object.freeze({
    instant10: Object.freeze({
        maxRetries: 10,
        baseDelayMs: 0,
        backoffMultiplier: 1,
        maxDelayMs: 15000,
        jitterMs: 0,
    }),
    backoff5: Object.freeze({
        maxRetries: 5,
        baseDelayMs: 2000,
        backoffMultiplier: 1.5,
        maxDelayMs: 15000,
        jitterMs: 300,
    }),
});

export const KNOWN_API_ERROR_LABELS = Object.freeze([
    '[API Error]',
    '[API 错误]',
    '[API 錯誤]',
    '[Ошибка API]',
]);
