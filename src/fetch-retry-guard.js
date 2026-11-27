import { FETCH_WRAPPER_MARKER, GENERATE_PATH } from './constants.js';
import { computeRetryDelayMs, createAbortError, isAbortError, sleepAbortable } from './backoff.js';
import {
    classifyError,
    describePayloadSource,
    detectSyntheticNonStreamError,
    detectSyntheticStreamErrorChunk,
    extractErrorText,
    getApiErrorLabels,
    isDirectGoogleApiUrl,
    isTargetPayload,
    shouldBlockErrorFloor,
} from './matcher.js';

function resolveRequestUrl(input, origin) {
    const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url;
    if (!raw) return null;
    try {
        return new URL(raw, origin || 'http://tt-gemini-retry.invalid');
    } catch {
        return null;
    }
}

function getRequestMethod(input, init) {
    return String(init?.method ?? input?.method ?? 'GET').toUpperCase();
}

function getAbortSignal(input, init) {
    return init?.signal ?? input?.signal ?? null;
}

function isSameOriginGenerateRequest(url, method, input, origin) {
    if (!url || method !== 'POST' || url.pathname !== GENERATE_PATH) return false;
    if (!origin) {
        const raw = typeof input === 'string' || input instanceof URL ? String(input) : input?.url ?? '';
        return !/^[a-z][a-z\d+.-]*:/i.test(raw);
    }
    try {
        return url.origin === new URL(origin).origin;
    } catch {
        return false;
    }
}

async function readBodyString(input, init) {
    if (init && Object.prototype.hasOwnProperty.call(init, 'body')) {
        if (typeof init.body === 'string') return init.body;
        if (init.body === null || init.body === undefined) return null;
        return null;
    }
    if (typeof input?.clone === 'function') {
        try {
            return await input.clone().text();
        } catch {
            return null;
        }
    }
    return null;
}

function preserveResponseMeta(target, source) {
    for (const key of ['url', 'redirected', 'type']) {
        if (source[key] === undefined) continue;
        try {
            Object.defineProperty(target, key, { configurable: true, value: source[key] });
        } catch {
            // Ignore read-only host properties.
        }
    }
    return target;
}

function createBlockedHttpErrorResponse(synthetic, classification, sourceLabel) {
    const status = (classification?.status >= 400 && classification.status <= 599)
        ? classification.status
        : (synthetic?.status >= 400 && synthetic.status <= 599 ? synthetic.status : 503);
    const message = synthetic?.cleanMessage || classification?.message || `Upstream request failed (${status})`;
    const statusText = status === 429 ? 'Too Many Requests' : status === 503 ? 'Service Unavailable' : 'Upstream Error';

    return new Response(
        JSON.stringify({
            error: {
                message,
                code: status,
                source: sourceLabel,
                blocked_error_floor: true,
            },
        }),
        {
            status,
            statusText,
            headers: {
                'Content-Type': 'application/json; charset=utf-8',
                'X-TT-Gemini-Retry-Error-Floor-Blocked': '1',
            },
        },
    );
}

function parseSseEventData(eventBlock) {
    const dataLines = eventBlock
        .split(/\r?\n/)
        .filter(line => line.startsWith('data:'))
        .map(line => line.slice(5).replace(/^ /, ''));
    if (dataLines.length === 0) return null;
    return dataLines.join('\n').trim();
}

function createPassthroughResponse(upstreamResponse, bufferedChunks, reader, signal) {
    let chunkIndex = 0;
    const stream = new ReadableStream({
        async pull(controller) {
            if (signal?.aborted) {
                try { await reader?.cancel(signal.reason); } catch { /* ignore */ }
                controller.error(createAbortError());
                return;
            }
            if (chunkIndex < bufferedChunks.length) {
                controller.enqueue(bufferedChunks[chunkIndex++]);
                return;
            }
            if (!reader) {
                controller.close();
                return;
            }
            try {
                const { done, value } = await reader.read();
                if (done) {
                    controller.close();
                    return;
                }
                controller.enqueue(value);
            } catch (error) {
                controller.error(error);
            }
        },
        async cancel(reason) {
            if (reader) {
                try { await reader.cancel(reason); } catch { /* ignore */ }
            }
        },
    });

    return preserveResponseMeta(
        new Response(stream, {
            status: upstreamResponse.status,
            statusText: upstreamResponse.statusText,
            headers: upstreamResponse.headers,
        }),
        upstreamResponse,
    );
}

async function readWithSignal(reader, signal) {
    if (!signal) return reader.read();
    if (signal.aborted) {
        try { await reader.cancel(signal.reason); } catch { /* ignore */ }
        throw createAbortError();
    }

    let onAbort = null;
    try {
        return await Promise.race([
            reader.read(),
            new Promise((_, reject) => {
                onAbort = () => {
                    void reader.cancel(signal.reason).catch(() => {});
                    reject(createAbortError());
                };
                signal.addEventListener('abort', onAbort, { once: true });
            }),
        ]);
    } finally {
        if (onAbort) signal.removeEventListener('abort', onAbort);
    }
}

/**
 * Peek the leading SSE frame(s) of a streaming response WITHOUT delaying normal replies.
 * - Normal chunk 1 -> returns immediately (`kind: 'passthrough'`) with raw bytes intact.
 * - Synthetic TauriTavern `[API Error]` chunk 1 -> confirms stream ends with `[DONE]`/EOF
 *   and returns `kind: 'synthetic_error'`.
 */
async function peekLeadingSseOutcome(response, signal, apiErrorLabels) {
    if (!response.body) {
        return { kind: 'passthrough', bufferedChunks: [], reader: null };
    }

    const reader = response.body.getReader();
    const decoder = new TextDecoder();
    const bufferedChunks = [];
    let textBuffer = '';
    let candidateSynthetic = null;

    const inspectEventBlock = (block) => {
        const data = parseSseEventData(block);
        if (data === null || data === '') return 'continue';
        if (data === '[DONE]') {
            return candidateSynthetic ? 'confirmed_synthetic' : 'passthrough';
        }

        let parsed;
        try {
            parsed = JSON.parse(data);
        } catch {
            return 'passthrough';
        }

        if (candidateSynthetic) {
            // A second real data event followed the suspected error chunk -> treat as normal stream.
            return 'passthrough';
        }

        const detected = detectSyntheticStreamErrorChunk(parsed, apiErrorLabels);
        if (detected.isSyntheticError) {
            candidateSynthetic = detected;
            return 'continue';
        }

        return 'passthrough';
    };

    try {
        for (;;) {
            const { done, value } = await readWithSignal(reader, signal);
            if (done) {
                textBuffer += decoder.decode();
                if (textBuffer.trim()) {
                    const verdict = inspectEventBlock(textBuffer);
                    if (verdict === 'confirmed_synthetic') {
                        return { kind: 'synthetic_error', synthetic: candidateSynthetic, bufferedChunks };
                    }
                    if (verdict === 'passthrough') {
                        return { kind: 'passthrough', bufferedChunks, reader: null };
                    }
                }
                if (candidateSynthetic) {
                    return { kind: 'synthetic_error', synthetic: candidateSynthetic, bufferedChunks };
                }
                return { kind: 'passthrough', bufferedChunks, reader: null };
            }

            if (value && value.byteLength > 0) {
                bufferedChunks.push(value);
                textBuffer += decoder.decode(value, { stream: true });
            }

            const parts = textBuffer.split(/\r?\n\r?\n/);
            textBuffer = parts.pop() ?? '';

            for (const block of parts) {
                const verdict = inspectEventBlock(block);
                if (verdict === 'confirmed_synthetic') {
                    try { await reader.cancel(); } catch { /* ignore */ }
                    return { kind: 'synthetic_error', synthetic: candidateSynthetic, bufferedChunks };
                }
                if (verdict === 'passthrough') {
                    return { kind: 'passthrough', bufferedChunks, reader };
                }
            }
        }
    } catch (error) {
        try { await reader.cancel(error); } catch { /* ignore */ }
        throw error;
    }
}

function buildRetryRequestArgs(input, init, bodyText) {
    if (typeof input === 'string' || input instanceof URL) {
        return {
            fetchInput: input,
            fetchInit: bodyText !== null && init ? { ...init, body: bodyText } : init,
        };
    }
    // `Request` instances have single-use bodies; rebuild from URL + buffered body for safe replay.
    const headers = new Headers(input.headers);
    if (init?.headers) {
        new Headers(init.headers).forEach((value, key) => headers.set(key, value));
    }
    const nextInit = {
        method: init?.method ?? input.method,
        headers,
        signal: init?.signal ?? input.signal,
        credentials: init?.credentials ?? input.credentials,
        mode: init?.mode ?? input.mode,
        cache: init?.cache ?? input.cache,
        redirect: init?.redirect ?? input.redirect,
        referrer: init?.referrer ?? input.referrer,
        body: bodyText ?? init?.body,
    };
    return { fetchInput: input.url, fetchInit: nextInit };
}

/**
 * Install the `window.fetch` layer (runs at `loading_order: 10`, strictly inside
 * `ST-Vertex-PayGo` (`50`), `JS-Slash-Runner` (`100`), and `shujuku` (`200`)).
 *
 * Responsibilities:
 * 1. Terminal Error-Floor Guard: intercepts TauriTavern's synthetic HTTP 200 `[API Error]`
 *    responses (streaming & non-streaming) and converts them into real HTTP error responses
 *    so TT does not save fake error bubbles or emit `MESSAGE_RECEIVED` (preventing database
 *    plugins like `shujuku` from running table-fill on error messages).
 * 2. Automatic Full-Retry Fallback: when the native Tauri `invoke` layer is unavailable
 *    (Web Host, SillyTavern Web, or future frozen Tauri), retries 503/429 right here.
 * 3. Direct Google API Retry: retries direct external requests to `generativelanguage.googleapis.com`
 *    / `aiplatform.googleapis.com` (e.g. `shujuku` direct mode with `sendViaTavern: false`).
 */
export function installFetchRetryAndGuard({
    target = globalThis,
    getSettings,
    isInvokeLayerActive = () => false,
    getTranslate = () => target.SillyTavern?.getContext?.()?.translate,
    notifier,
    tracker,
    origin = target.location?.origin,
    randomFn = Math.random,
} = {}) {
    if (typeof target.fetch !== 'function') {
        return { active: false, destroy() {} };
    }

    if (target.fetch?.[FETCH_WRAPPER_MARKER]) {
        return {
            active: true,
            destroy: target.fetch[FETCH_WRAPPER_MARKER].destroy,
        };
    }

    const originalFetch = target.fetch;
    let destroyed = false;

    async function handleGenerateEndpoint(thisArg, input, init, bodyText, payload) {
        const signal = getAbortSignal(input, init);
        const sourceLabel = describePayloadSource(payload);
        const model = String(payload?.model ?? '');
        const wantsStream = Boolean(payload?.stream);
        const { fetchInput, fetchInit } = buildRetryRequestArgs(input, init, bodyText);

        let attempt = 0;

        for (;;) {
            if (signal?.aborted) throw createAbortError();

            const liveSettings = getSettings();
            const allowFetchRetry = liveSettings?.enabled && !isInvokeLayerActive();
            const maxRetries = allowFetchRetry ? (liveSettings.maxRetries ?? 0) : 0;
            const apiErrorLabels = getApiErrorLabels(getTranslate?.());

            let response;
            try {
                response = await originalFetch.call(thisArg, fetchInput, fetchInit);
            } catch (error) {
                if (signal?.aborted || isAbortError(error)) {
                    notifier?.clearProgressToast();
                    throw error;
                }
                const classification = classifyError({ error }, liveSettings);
                if (allowFetchRetry && classification.retryable && attempt < maxRetries) {
                    attempt += 1;
                    const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                    tracker?.recordRetry({ source: sourceLabel, model, attempt, maxRetries, status: classification.status, delayMs, layer: 'fetch' });
                    notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                    await sleepAbortable(delayMs, { signal });
                    continue;
                }
                if (allowFetchRetry && attempt > 0) {
                    tracker?.recordExhausted({ source: sourceLabel, model, attempts: attempt, status: classification.status, message: classification.message, layer: 'fetch' });
                    notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status });
                }
                throw error;
            }

            if (!response.ok) {
                const errText = await response.text();
                let parsedErr = null;
                try { parsedErr = JSON.parse(errText); } catch { /* plain text */ }
                const errMessage = extractErrorText(parsedErr) || errText || response.statusText;
                const classification = classifyError({ status: response.status, message: errMessage }, liveSettings);

                if (allowFetchRetry && classification.retryable && attempt < maxRetries) {
                    attempt += 1;
                    const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                    tracker?.recordRetry({ source: sourceLabel, model, attempt, maxRetries, status: classification.status, delayMs, layer: 'fetch' });
                    notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                    await sleepAbortable(delayMs, { signal });
                    continue;
                }
                if (allowFetchRetry && attempt > 0) {
                    tracker?.recordExhausted({ source: sourceLabel, model, attempts: attempt, status: classification.status, message: errMessage, layer: 'fetch' });
                    notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status, willShowHostError: true });
                }
                return preserveResponseMeta(
                    new Response(errText, {
                        status: response.status,
                        statusText: response.statusText,
                        headers: response.headers,
                    }),
                    response,
                );
            }

            const contentType = String(response.headers.get('content-type') ?? '').toLowerCase();
            const isEventStream = wantsStream || contentType.includes('text/event-stream');

            if (isEventStream) {
                const peek = await peekLeadingSseOutcome(response, signal, apiErrorLabels);
                if (peek.kind === 'passthrough') {
                    if (allowFetchRetry && attempt > 0) {
                        tracker?.recordRecovered({ source: sourceLabel, model, attempts: attempt, layer: 'fetch' });
                        notifier?.showRecovered({ source: sourceLabel, attempts: attempt });
                    }
                    return createPassthroughResponse(response, peek.bufferedChunks, peek.reader, signal);
                }

                // Confirmed synthetic TauriTavern error stream.
                const { synthetic } = peek;
                const classification = classifyError(
                    { status: synthetic.status, message: synthetic.cleanMessage },
                    liveSettings,
                );

                if (allowFetchRetry && classification.retryable && attempt < maxRetries) {
                    attempt += 1;
                    const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                    tracker?.recordRetry({ source: sourceLabel, model, attempt, maxRetries, status: classification.status, delayMs, layer: 'fetch' });
                    notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                    await sleepAbortable(delayMs, { signal });
                    continue;
                }

                const blockFloor = shouldBlockErrorFloor(classification, liveSettings);
                if (allowFetchRetry && attempt > 0) {
                    tracker?.recordExhausted({ source: sourceLabel, model, attempts: attempt, status: classification.status, message: synthetic.cleanMessage, layer: 'fetch' });
                    notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status, willShowHostError: blockFloor });
                }

                if (blockFloor) {
                    tracker?.recordBlockedErrorFloor({
                        source: sourceLabel,
                        model,
                        status: classification.status || synthetic.status || 503,
                        message: synthetic.cleanMessage,
                    });
                    notifier?.logDebug('Blocked synthetic error stream floor to prevent false DB fill:', synthetic.cleanMessage);
                    return createBlockedHttpErrorResponse(synthetic, classification, sourceLabel);
                }

                return createPassthroughResponse(response, peek.bufferedChunks, null, signal);
            }

            // Non-streaming HTTP 200 response
            const rawText = await response.text();
            let parsed = null;
            try { parsed = JSON.parse(rawText); } catch { /* non-JSON */ }
            const synthetic = detectSyntheticNonStreamError(parsed, apiErrorLabels);

            if (!synthetic.isSyntheticError) {
                if (allowFetchRetry && attempt > 0) {
                    tracker?.recordRecovered({ source: sourceLabel, model, attempts: attempt, layer: 'fetch' });
                    notifier?.showRecovered({ source: sourceLabel, attempts: attempt });
                }
                return preserveResponseMeta(
                    new Response(rawText, {
                        status: response.status,
                        statusText: response.statusText,
                        headers: response.headers,
                    }),
                    response,
                );
            }

            const classification = classifyError(
                { status: synthetic.status, message: synthetic.cleanMessage },
                liveSettings,
            );

            if (allowFetchRetry && classification.retryable && attempt < maxRetries) {
                attempt += 1;
                const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                tracker?.recordRetry({ source: sourceLabel, model, attempt, maxRetries, status: classification.status, delayMs, layer: 'fetch' });
                notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                await sleepAbortable(delayMs, { signal });
                continue;
            }

            const blockFloor = shouldBlockErrorFloor(classification, liveSettings);
            if (allowFetchRetry && attempt > 0) {
                tracker?.recordExhausted({ source: sourceLabel, model, attempts: attempt, status: classification.status, message: synthetic.cleanMessage, layer: 'fetch' });
                notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status, willShowHostError: blockFloor });
            }

            if (blockFloor) {
                tracker?.recordBlockedErrorFloor({
                    source: sourceLabel,
                    model,
                    status: classification.status || synthetic.status || 503,
                    message: synthetic.cleanMessage,
                });
                notifier?.logDebug('Blocked synthetic non-stream error floor to prevent false DB fill:', synthetic.cleanMessage);
                return createBlockedHttpErrorResponse(synthetic, classification, sourceLabel);
            }

            return preserveResponseMeta(
                new Response(rawText, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                }),
                response,
            );
        }
    }

    async function handleDirectGoogleRequest(thisArg, input, init, url) {
        const signal = getAbortSignal(input, init);
        const bodyText = await readBodyString(input, init);
        const { fetchInput, fetchInit } = buildRetryRequestArgs(input, init, bodyText);
        const sourceLabel = url.hostname.includes('aiplatform') ? 'Vertex Direct' : 'AI Studio Direct';

        let attempt = 0;

        for (;;) {
            if (signal?.aborted) throw createAbortError();
            const liveSettings = getSettings();
            const maxRetries = liveSettings?.enabled ? (liveSettings.maxRetries ?? 0) : 0;

            let response;
            try {
                response = await originalFetch.call(thisArg, fetchInput, fetchInit);
            } catch (error) {
                if (signal?.aborted || isAbortError(error)) {
                    notifier?.clearProgressToast();
                    throw error;
                }
                const classification = classifyError({ error }, liveSettings);
                if (classification.retryable && attempt < maxRetries) {
                    attempt += 1;
                    const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                    tracker?.recordRetry({ source: sourceLabel, model: '', attempt, maxRetries, status: classification.status, delayMs, layer: 'direct-fetch' });
                    notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                    await sleepAbortable(delayMs, { signal });
                    continue;
                }
                if (attempt > 0) {
                    tracker?.recordExhausted({ source: sourceLabel, model: '', attempts: attempt, status: classification.status, message: classification.message, layer: 'direct-fetch' });
                    notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status });
                }
                throw error;
            }

            if (response.ok) {
                if (attempt > 0) {
                    tracker?.recordRecovered({ source: sourceLabel, model: '', attempts: attempt, layer: 'direct-fetch' });
                    notifier?.showRecovered({ source: sourceLabel, attempts: attempt });
                }
                return response;
            }

            const errText = await response.text();
            let parsedErr = null;
            try { parsedErr = JSON.parse(errText); } catch { /* non-JSON */ }
            const errMessage = extractErrorText(parsedErr) || errText || response.statusText;
            const classification = classifyError({ status: response.status, message: errMessage }, liveSettings);

            if (classification.retryable && attempt < maxRetries) {
                attempt += 1;
                const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                tracker?.recordRetry({ source: sourceLabel, model: '', attempt, maxRetries, status: classification.status, delayMs, layer: 'direct-fetch' });
                notifier?.showRetrying({ source: sourceLabel, attempt, maxRetries, status: classification.status, delayMs });
                await sleepAbortable(delayMs, { signal });
                continue;
            }

            if (attempt > 0) {
                tracker?.recordExhausted({ source: sourceLabel, model: '', attempts: attempt, status: classification.status, message: errMessage, layer: 'direct-fetch' });
                notifier?.showExhausted({ source: sourceLabel, attempts: attempt, status: classification.status, willShowHostError: true });
            }

            return preserveResponseMeta(
                new Response(errText, {
                    status: response.status,
                    statusText: response.statusText,
                    headers: response.headers,
                }),
                response,
            );
        }
    }

    const wrappedFetch = async function ttGeminiAutoRetryFetch(input, init) {
        if (destroyed) {
            return originalFetch.call(this, input, init);
        }

        const settings = getSettings();
        if (!settings?.enabled) {
            return originalFetch.call(this, input, init);
        }

        const method = getRequestMethod(input, init);
        if (method !== 'POST') {
            return originalFetch.call(this, input, init);
        }

        const resolvedOrigin = origin ?? target.location?.origin;
        const url = resolveRequestUrl(input, resolvedOrigin);

        if (isSameOriginGenerateRequest(url, method, input, resolvedOrigin)) {
            const bodyText = await readBodyString(input, init);
            if (typeof bodyText !== 'string' || !bodyText.trim()) {
                return originalFetch.call(this, input, init);
            }
            let payload;
            try {
                payload = JSON.parse(bodyText);
            } catch {
                return originalFetch.call(this, input, init);
            }
            if (!isTargetPayload(payload, settings)) {
                return originalFetch.call(this, input, init);
            }
            return handleGenerateEndpoint(this, input, init, bodyText, payload);
        }

        if (url && isDirectGoogleApiUrl(url, settings)) {
            return handleDirectGoogleRequest(this, input, init, url);
        }

        return originalFetch.call(this, input, init);
    };

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        if (target.fetch === wrappedFetch) {
            target.fetch = originalFetch;
        }
    }

    Object.defineProperty(wrappedFetch, FETCH_WRAPPER_MARKER, {
        value: { original: originalFetch, destroy },
        enumerable: false,
    });

    target.fetch = wrappedFetch;

    return {
        active: true,
        destroy,
    };
}
