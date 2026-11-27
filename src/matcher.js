import { BLOCK_ERROR_FLOOR_MODES, KNOWN_API_ERROR_LABELS } from './constants.js';
import { isAbortError } from './backoff.js';

const MAKERSUITE_ALIASES = new Set(['makersuite', 'google', 'gemini']);
const VERTEX_ALIASES = new Set(['vertexai', 'vertex-ai', 'vertex ai']);
const GEMINI_CUSTOM_FORMATS = new Set(['gemini', 'gemini_interactions', 'google']);

const DIRECT_GOOGLE_HOST_RE = /(?:^|\.)(?:generativelanguage\.googleapis\.com|aiplatform\.googleapis\.com|aiplatform\.[a-z0-9-]+\.rep\.googleapis\.com)$/i;
const DIRECT_GEMINI_PATH_RE = /(?::(?:stream)?generateContent|\/v1(?:beta|beta1)?\/interactions)(?:$|\?)/i;

const NON_RETRYABLE_STATUS_SET = new Set([400, 401, 402, 403, 404, 405, 413, 415, 422]);
const NON_RETRYABLE_TEXT_RE = /\b(?:API[_ ]?KEY[_ ]?INVALID|API key not valid|PERMISSION_DENIED|UNAUTHENTICATED|INVALID_ARGUMENT|FAILED_PRECONDITION|context_overflow|content blocked|PROHIBITED_CONTENT|SAFETY)\b/i;

const STATUS_503_TEXT_RE = /\b(?:UNAVAILABLE|service unavailable|model is overloaded|currently overloaded|overloaded|high demand|temporarily unavailable|upstream returned an error event[^]*?\b503\b)\b/i;
const STATUS_429_TEXT_RE = /\b(?:RESOURCE_EXHAUSTED|too many requests|rate[- ]?limit(?:ed|s)?|quota exceeded)\b/i;
const NETWORK_ERROR_TEXT_RE = /\b(?:network\.(?:timeout|connect_failed|proxy_failed|dns_failed|tls_failed|body_interrupted|request_failed)|timed out|timeout|connection reset|connection closed|broken pipe|econnreset|etimedout|enotfound|failed to fetch|fetch failed|network error|upstream transport request failed|upstream stream read failed)\b/i;

function isRecord(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

export function normalizeSource(payload) {
    if (!isRecord(payload)) return '';
    return String(
        payload.chat_completion_source
        ?? payload.source
        ?? payload.provider
        ?? '',
    ).trim().toLowerCase();
}

export function isGeminiCustomPayload(payload) {
    if (!isRecord(payload)) return false;
    const source = normalizeSource(payload);

    if (source === 'opencode') {
        const format = String(payload.opencode_api_format ?? '').trim().toLowerCase();
        return GEMINI_CUSTOM_FORMATS.has(format);
    }

    if (source !== 'custom') return false;

    const customFormat = String(payload.custom_api_format ?? '').trim().toLowerCase();
    if (GEMINI_CUSTOM_FORMATS.has(customFormat)) return true;

    const endpoint = String(
        payload.custom_url
        ?? payload.reverse_proxy
        ?? payload.base_url
        ?? payload.endpoint_path
        ?? '',
    );
    return /generativelanguage\.googleapis\.com|aiplatform(?:\.[a-z0-9-]+\.rep)?\.googleapis\.com|(?:stream)?generateContent/i.test(endpoint);
}

export function isTargetPayload(payload, settings) {
    if (!isRecord(payload) || !settings?.sources) return false;
    const source = normalizeSource(payload);

    if (MAKERSUITE_ALIASES.has(source)) {
        return Boolean(settings.sources.makersuite);
    }
    if (VERTEX_ALIASES.has(source)) {
        return Boolean(settings.sources.vertexai);
    }
    if (isGeminiCustomPayload(payload)) {
        return Boolean(settings.sources.customGemini);
    }
    return false;
}

export function describePayloadSource(payload) {
    const source = normalizeSource(payload);
    if (MAKERSUITE_ALIASES.has(source)) return 'AI Studio';
    if (VERTEX_ALIASES.has(source)) return 'Vertex AI';
    if (isGeminiCustomPayload(payload)) return 'Gemini Custom';
    return source || 'Google Gemini';
}

export function isDirectGoogleApiUrl(url, settings) {
    if (!settings?.sources?.directGoogleUrl || !url) return false;
    let parsed;
    try {
        parsed = url instanceof URL ? url : new URL(String(url));
    } catch {
        return false;
    }
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return false;
    if (DIRECT_GOOGLE_HOST_RE.test(parsed.hostname)) return true;
    return DIRECT_GEMINI_PATH_RE.test(`${parsed.pathname}${parsed.search}`);
}

export function extractErrorText(error, depth = 0) {
    if (depth > 5 || error === null || error === undefined) return '';
    if (typeof error === 'string') return error.trim();
    if (typeof error === 'number' || typeof error === 'boolean') return String(error);

    if (error instanceof Error) {
        const own = extractErrorText(error.message, depth + 1);
        const cause = error.cause ? extractErrorText(error.cause, depth + 1) : '';
        return own || cause || String(error).trim();
    }

    if (Array.isArray(error)) {
        for (const item of error) {
            const text = extractErrorText(item, depth + 1);
            if (text) return text;
        }
        return '';
    }

    if (typeof error === 'object') {
        const keys = Object.keys(error);
        if (keys.length === 1) {
            const [variant] = keys;
            const nested = extractErrorText(error[variant], depth + 1);
            if (variant === 'TooManyRequests') {
                return nested ? `Too many requests (429): ${nested}` : 'Too many requests (429)';
            }
            if (variant === 'UpstreamFailure' && isRecord(error[variant])) {
                const code = String(error[variant].code ?? '').trim();
                const endpoint = String(error[variant].endpoint ?? '').trim();
                const parts = [code, nested, endpoint].filter(Boolean);
                if (parts.length) return parts.join(' ');
            }
            if (nested) return nested;
        }

        for (const key of ['message', 'error', 'details', 'detail', 'reason', 'cause', 'status', 'code']) {
            if (Object.prototype.hasOwnProperty.call(error, key)) {
                const nested = extractErrorText(error[key], depth + 1);
                if (nested) return nested;
            }
        }
    }

    return '';
}

export function extractStatusCode(message, fallbackStatus = 0) {
    const numericFallback = Number(fallbackStatus);
    if (Number.isInteger(numericFallback) && numericFallback >= 400 && numericFallback <= 599) {
        return numericFallback;
    }

    const text = String(message ?? '');
    if (!text) return 0;

    const explicitMatch = text.match(/\b(?:with\s+status|status|http|error|code)["']?\s*[:=]?\s*(\d{3})\b/i);
    if (explicitMatch) {
        const code = Number(explicitMatch[1]);
        if (Number.isInteger(code) && code >= 400 && code <= 599) {
            return code;
        }
    }

    const jsonCodeMatch = text.match(/"code"\s*:\s*(\d{3})\b/);
    if (jsonCodeMatch) {
        const code = Number(jsonCodeMatch[1]);
        if (Number.isInteger(code) && code >= 400 && code <= 599) {
            return code;
        }
    }

    const commonStatusMatch = text.match(/\b(503|429|502|504|500|408)\b/);
    if (commonStatusMatch) {
        return Number(commonStatusMatch[1]);
    }

    if (STATUS_503_TEXT_RE.test(text)) return 503;
    if (STATUS_429_TEXT_RE.test(text)) return 429;
    return 0;
}

export function classifyError({ status = 0, message = '', error = null } = {}, settings) {
    if (isAbortError(error) || isAbortError(message)) {
        return { retryable: false, status: 0, reason: 'aborted', message: extractErrorText(error) || String(message || '') };
    }

    const text = [String(message || '').trim(), extractErrorText(error)].filter(Boolean).join(' | ');
    const resolvedStatus = extractStatusCode(text, status);

    if (NON_RETRYABLE_STATUS_SET.has(resolvedStatus) || NON_RETRYABLE_TEXT_RE.test(text)) {
        return { retryable: false, status: resolvedStatus, reason: 'non_retryable', message: text };
    }

    const retryOn = settings?.retryOn ?? {};

    if (retryOn.status503 && (resolvedStatus === 503 || STATUS_503_TEXT_RE.test(text))) {
        return { retryable: true, status: 503, reason: '503', message: text };
    }

    if (retryOn.status429 && (resolvedStatus === 429 || STATUS_429_TEXT_RE.test(text))) {
        return { retryable: true, status: 429, reason: '429', message: text };
    }

    if (retryOn.status5xx && (resolvedStatus === 500 || resolvedStatus === 502 || resolvedStatus === 504 || resolvedStatus === 408 || resolvedStatus === 425)) {
        return { retryable: true, status: resolvedStatus, reason: String(resolvedStatus), message: text };
    }

    const isUpstreamNetworkDetails = isRecord(error?.details) && error.details.category === 'network';
    if (retryOn.networkError && (isUpstreamNetworkDetails || NETWORK_ERROR_TEXT_RE.test(text))) {
        return { retryable: true, status: resolvedStatus || 503, reason: 'network', message: text };
    }

    return { retryable: false, status: resolvedStatus, reason: 'unmatched', message: text };
}

export function getApiErrorLabels(translateFn = null) {
    const labels = new Set(KNOWN_API_ERROR_LABELS);
    if (typeof translateFn === 'function') {
        try {
            const localized = translateFn('API Error', 'API Error');
            if (typeof localized === 'string' && localized.trim()) {
                labels.add(`[${localized.trim()}]`);
            }
        } catch {
            // Ignore translator errors.
        }
    }
    return [...labels];
}

function stripApiErrorPrefix(text, apiErrorLabels) {
    const raw = String(text ?? '');
    for (const label of apiErrorLabels) {
        if (raw.startsWith(label)) {
            const rest = raw.slice(label.length).replace(/^\s+/, '');
            return { matched: true, label, cleanMessage: rest || raw };
        }
    }
    return { matched: false, label: '', cleanMessage: raw };
}

/**
 * Detect TauriTavern's synthetic HTTP 200 error completion JSON (non-streaming).
 * See TauriTavern `src/tauri/main/routes/ai-routes.js` (`buildErrorCompletionPayload`).
 */
export function detectSyntheticNonStreamError(data, apiErrorLabels = KNOWN_API_ERROR_LABELS) {
    if (!isRecord(data)) return { isSyntheticError: false };

    if (typeof data.id === 'string' && data.id.startsWith('tauritavern-error-')) {
        const rawText = String(data?.choices?.[0]?.message?.content ?? '');
        const stripped = stripApiErrorPrefix(rawText, apiErrorLabels);
        return {
            isSyntheticError: true,
            rawText,
            cleanMessage: stripped.cleanMessage || 'Chat completion request failed',
            status: extractStatusCode(stripped.cleanMessage, 0),
        };
    }

    if (isRecord(data.error) && typeof data.error.message === 'string') {
        return {
            isSyntheticError: true,
            rawText: data.error.message,
            cleanMessage: data.error.message,
            status: extractStatusCode(data.error.message, data.error.code),
        };
    }

    return { isSyntheticError: false };
}

/**
 * Detect TauriTavern's synthetic HTTP 200 SSE error chunk (streaming).
 * Strictly checks structural fingerprint from `buildErrorStreamChunk` in
 * `src/tauri/main/routes/ai-routes.js` so normal model responses can never false-positive.
 */
export function detectSyntheticStreamErrorChunk(data, apiErrorLabels = KNOWN_API_ERROR_LABELS) {
    if (!isRecord(data)) return { isSyntheticError: false };

    // Direct error JSON inside SSE (e.g. proxy or Gemini error event)
    if (isRecord(data.error)) {
        const msg = extractErrorText(data.error);
        if (msg) {
            return {
                isSyntheticError: true,
                rawText: msg,
                cleanMessage: msg,
                status: extractStatusCode(msg, data.error.code),
            };
        }
    }

    // OpenAI-style synthetic error chunk from TT
    if (typeof data.id === 'string' && data.id.startsWith('tauritavern-error-chunk-')) {
        const rawText = String(data?.choices?.[0]?.delta?.content ?? '');
        const stripped = stripApiErrorPrefix(rawText, apiErrorLabels);
        return {
            isSyntheticError: true,
            rawText,
            cleanMessage: stripped.cleanMessage || rawText,
            status: extractStatusCode(stripped.cleanMessage, 0),
        };
    }

    // Gemini-style synthetic error chunk from TT:
    // { candidates: [{ index: 0, content: { parts: [{ text: "[API 错误]\n..." }] } }] }
    // Real Gemini chunks carry `usageMetadata` / `modelVersion` / `responseId` / `content.role` / `finishReason`.
    if (Array.isArray(data.candidates) && data.candidates.length === 1) {
        const hasRealGeminiMeta = data.usageMetadata !== undefined
            || data.modelVersion !== undefined
            || data.responseId !== undefined;
        const candidate = data.candidates[0];
        const content = candidate?.content;
        const parts = content?.parts;
        const hasCandidateMeta = candidate?.finishReason !== undefined
            || (typeof content?.role === 'string' && content.role.length > 0);

        if (!hasRealGeminiMeta && !hasCandidateMeta && Array.isArray(parts) && parts.length === 1) {
            const part = parts[0];
            if (isRecord(part) && typeof part.text === 'string' && !part.thought) {
                const stripped = stripApiErrorPrefix(part.text, apiErrorLabels);
                if (stripped.matched) {
                    return {
                        isSyntheticError: true,
                        rawText: part.text,
                        cleanMessage: stripped.cleanMessage,
                        status: extractStatusCode(stripped.cleanMessage, 0),
                    };
                }
            }
        }
    }

    // Claude-style synthetic error chunk from TT (Vertex Claude):
    // { delta: { text: "[API 错误]\n..." } } (no `type` field)
    if (!data.type && isRecord(data.delta) && typeof data.delta.text === 'string') {
        const stripped = stripApiErrorPrefix(data.delta.text, apiErrorLabels);
        if (stripped.matched) {
            return {
                isSyntheticError: true,
                rawText: data.delta.text,
                cleanMessage: stripped.cleanMessage,
                status: extractStatusCode(stripped.cleanMessage, 0),
            };
        }
    }

    return { isSyntheticError: false };
}

export function shouldBlockErrorFloor(classification, settings) {
    const mode = settings?.blockErrorFloorMode ?? BLOCK_ERROR_FLOOR_MODES.ALL;
    if (mode === BLOCK_ERROR_FLOOR_MODES.OFF) return false;
    if (mode === BLOCK_ERROR_FLOOR_MODES.ALL) return true;
    if (mode === BLOCK_ERROR_FLOOR_MODES.RETRYABLE) {
        return Boolean(classification?.retryable);
    }
    return false;
}

export function buildRetryId(baseId, attempt) {
    const safeBase = String(baseId || 'req').replace(/[^A-Za-z0-9_-]/g, '_');
    const suffix = `_r${attempt}`;
    const maxPrefixLen = Math.max(1, 128 - suffix.length);
    return `${safeBase.slice(0, maxPrefixLen)}${suffix}`;
}
