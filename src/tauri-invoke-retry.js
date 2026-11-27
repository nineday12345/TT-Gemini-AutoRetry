import { INVOKE_WRAPPER_MARKER } from './constants.js';
import { computeRetryDelayMs, createAbortError, isAbortError, sleepAbortable } from './backoff.js';
import {
    buildRetryId,
    classifyError,
    describePayloadSource,
    isTargetPayload,
    shouldBlockErrorFloor,
} from './matcher.js';

const STREAM_SESSION_SWEEP_MS = 60_000;

function isPlainObject(value) {
    return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function getIdArg(args, camelKey, snakeKey) {
    if (!isPlainObject(args)) return '';
    const value = args[camelKey] ?? args[snakeKey];
    return typeof value === 'string' ? value.trim() : '';
}

function withIdArg(args, camelKey, snakeKey, nextId) {
    const out = isPlainObject(args) ? { ...args } : {};
    out[camelKey] = nextId;
    if (Object.prototype.hasOwnProperty.call(out, snakeKey)) {
        out[snakeKey] = nextId;
    }
    return out;
}

function canWrapTauriCoreInvoke(core) {
    if (!core || typeof core !== 'object' || typeof core.invoke !== 'function') {
        return false;
    }
    let owner = core;
    while (owner) {
        const descriptor = Object.getOwnPropertyDescriptor(owner, 'invoke');
        if (descriptor) {
            if (descriptor.writable) return true;
            if (descriptor.configurable && typeof descriptor.set === 'function') return true;
            return false;
        }
        owner = Object.getPrototypeOf(owner);
    }
    return Object.isExtensible(core);
}

/**
 * Install the primary TauriTavern native invoke retry interceptor on
 * `window.__TAURI__.core.invoke`.
 *
 * Why this layer is ideal on TauriTavern:
 * - Intercepts raw Rust backend errors BEFORE `ai-routes.js` turns 503/429 into
 *   HTTP 200 synthetic `[API Error]` assistant messages or triggers OS failure
 *   notifications.
 * - Retries streaming requests only when `emittedRealChunk === false` (`afterSeq === 0`),
 *   so the replacement Rust stream starts cleanly at `seq = 1` with zero sequence rewriting.
 * - Sits strictly underneath `ST-Vertex-PayGo`, `JS-Slash-Runner`, and `shujuku`,
 *   preserving Flex tier / PayGo parameters and single-message cost accounting.
 */
export function installTauriInvokeRetry({
    target = globalThis,
    getSettings,
    notifier,
    tracker,
    randomFn = Math.random,
} = {}) {
    const core = target.__TAURI__?.core;
    if (!canWrapTauriCoreInvoke(core)) {
        return {
            active: false,
            destroy() {},
        };
    }

    if (core.invoke?.[INVOKE_WRAPPER_MARKER]) {
        return {
            active: true,
            destroy: core.invoke[INVOKE_WRAPPER_MARKER].destroy,
        };
    }

    const originalInvoke = core.invoke.bind(core);
    const rawOriginalInvoke = core.invoke;
    let destroyed = false;

    /** @type {Map<string, { cancelled: boolean, currentRequestId: string, cancelWait: (() => void) | null }>} */
    const activeGenerations = new Map();

    /**
     * @type {Map<string, {
     *   virtualId: string,
     *   realStreamId: string,
     *   startArgs: Record<string, any>,
     *   dto: Record<string, any>,
     *   sourceLabel: string,
     *   model: string,
     *   attempt: number,
     *   emittedRealChunk: boolean,
     *   reportedRecovery: boolean,
     *   closed: boolean,
     *   cancelWait: (() => void) | null,
     *   sweepTimer: ReturnType<typeof setTimeout> | null,
     * }>}
     */
    const activeStreams = new Map();

    function scheduleStreamSweep(virtualId, state) {
        if (state.sweepTimer !== null) clearTimeout(state.sweepTimer);
        state.sweepTimer = setTimeout(() => {
            if (activeStreams.get(virtualId) === state) {
                activeStreams.delete(virtualId);
            }
        }, STREAM_SESSION_SWEEP_MS);
    }

    function clearStreamEntry(virtualId, state) {
        if (state?.sweepTimer !== null && state?.sweepTimer !== undefined) {
            clearTimeout(state.sweepTimer);
            state.sweepTimer = null;
        }
        if (!state || activeStreams.get(virtualId) === state) {
            activeStreams.delete(virtualId);
        }
    }

    async function closeBackendStreamQuietly(realStreamId) {
        try {
            await originalInvoke('close_chat_completion_stream', {
                streamId: realStreamId,
                stream_id: realStreamId,
            });
        } catch {
            // Best-effort cleanup of failed Rust stream session.
        }
    }

    async function handleGenerateChatCompletion(args, rest) {
        const settings = getSettings();
        const dto = args?.dto;
        const virtualRequestId = getIdArg(args, 'requestId', 'request_id');
        if (!settings?.enabled || !virtualRequestId || !isTargetPayload(dto, settings)) {
            return originalInvoke('generate_chat_completion', args, ...rest);
        }

        const sourceLabel = describePayloadSource(dto);
        const model = String(dto?.model ?? '');
        const entry = {
            cancelled: false,
            currentRequestId: virtualRequestId,
            cancelWait: null,
        };
        activeGenerations.set(virtualRequestId, entry);

        let attempt = 0;
        try {
            for (;;) {
                if (entry.cancelled) throw createAbortError('Generation cancelled by user');

                const currentRequestId = attempt === 0
                    ? virtualRequestId
                    : buildRetryId(virtualRequestId, attempt);
                entry.currentRequestId = currentRequestId;

                try {
                    const result = await originalInvoke(
                        'generate_chat_completion',
                        withIdArg(args, 'requestId', 'request_id', currentRequestId),
                        ...rest,
                    );
                    if (attempt > 0) {
                        tracker?.recordRecovered({ source: sourceLabel, model, attempts: attempt, layer: 'invoke' });
                        notifier?.showRecovered({ source: sourceLabel, attempts: attempt });
                    }
                    return result;
                } catch (error) {
                    if (entry.cancelled || isAbortError(error)) {
                        notifier?.clearProgressToast();
                        throw error;
                    }

                    const liveSettings = getSettings();
                    const classification = classifyError({ error }, liveSettings);
                    const maxRetries = liveSettings?.enabled ? (liveSettings.maxRetries ?? 0) : 0;

                    if (!classification.retryable || attempt >= maxRetries) {
                        if (attempt > 0) {
                            tracker?.recordExhausted({
                                source: sourceLabel,
                                model,
                                attempts: attempt,
                                status: classification.status,
                                message: classification.message,
                                layer: 'invoke',
                            });
                            notifier?.showExhausted({
                                source: sourceLabel,
                                attempts: attempt,
                                status: classification.status,
                                willShowHostError: shouldBlockErrorFloor(classification, liveSettings),
                            });
                        }
                        throw error;
                    }

                    attempt += 1;
                    const delayMs = computeRetryDelayMs(attempt, liveSettings, randomFn);
                    tracker?.recordRetry({
                        source: sourceLabel,
                        model,
                        attempt,
                        maxRetries,
                        status: classification.status,
                        delayMs,
                        layer: 'invoke',
                    });
                    notifier?.showRetrying({
                        source: sourceLabel,
                        attempt,
                        maxRetries,
                        status: classification.status,
                        delayMs,
                    });

                    try {
                        await sleepAbortable(delayMs, {
                            registerCancel: fn => { entry.cancelWait = fn; },
                        });
                    } catch (sleepError) {
                        notifier?.clearProgressToast();
                        throw sleepError;
                    }
                }
            }
        } finally {
            activeGenerations.delete(virtualRequestId);
        }
    }

    async function handleCancelGeneration(args, rest) {
        const virtualRequestId = getIdArg(args, 'requestId', 'request_id');
        const entry = activeGenerations.get(virtualRequestId);
        if (!entry) {
            return originalInvoke('cancel_chat_completion_generation', args, ...rest);
        }
        entry.cancelled = true;
        entry.cancelWait?.();
        entry.cancelWait = null;
        notifier?.clearProgressToast();
        return originalInvoke(
            'cancel_chat_completion_generation',
            withIdArg(args, 'requestId', 'request_id', entry.currentRequestId),
            ...rest,
        );
    }

    async function handleStartStream(args, rest) {
        const settings = getSettings();
        const dto = args?.dto;
        const virtualId = getIdArg(args, 'streamId', 'stream_id');
        if (!settings?.enabled || !virtualId || !isTargetPayload(dto, settings)) {
            return originalInvoke('start_chat_completion_stream', args, ...rest);
        }

        const state = {
            virtualId,
            realStreamId: virtualId,
            startArgs: isPlainObject(args) ? { ...args } : {},
            dto,
            sourceLabel: describePayloadSource(dto),
            model: String(dto?.model ?? ''),
            attempt: 0,
            emittedRealChunk: false,
            reportedRecovery: false,
            closed: false,
            cancelWait: null,
            sweepTimer: null,
        };
        activeStreams.set(virtualId, state);

        try {
            const result = await originalInvoke('start_chat_completion_stream', args, ...rest);
            if (state.closed) {
                await closeBackendStreamQuietly(state.realStreamId);
                clearStreamEntry(virtualId, state);
            }
            return result;
        } catch (error) {
            clearStreamEntry(virtualId, state);
            throw error;
        }
    }

    async function handleReadStream(args, rest) {
        const virtualId = getIdArg(args, 'streamId', 'stream_id');
        const state = activeStreams.get(virtualId);
        if (!state) {
            return originalInvoke('read_chat_completion_stream', args, ...rest);
        }

        const afterSeq = Number(args?.afterSeq ?? args?.after_seq ?? 0) || 0;

        for (;;) {
            if (state.closed) {
                return { status: 'cancelled', events: [] };
            }

            const result = await originalInvoke(
                'read_chat_completion_stream',
                withIdArg(args, 'streamId', 'stream_id', state.realStreamId),
                ...rest,
            );

            if (state.closed) {
                return { status: 'cancelled', events: [] };
            }

            const events = Array.isArray(result?.events) ? result.events : [];
            const hasChunk = events.some(event => event?.type === 'chunk');
            if (hasChunk) {
                state.emittedRealChunk = true;
                if (state.attempt > 0 && !state.reportedRecovery) {
                    state.reportedRecovery = true;
                    tracker?.recordRecovered({
                        source: state.sourceLabel,
                        model: state.model,
                        attempts: state.attempt,
                        layer: 'invoke',
                    });
                    notifier?.showRecovered({
                        source: state.sourceLabel,
                        attempts: state.attempt,
                    });
                }
                if (events.some(event => event?.type === 'done')) {
                    scheduleStreamSweep(virtualId, state);
                }
                return result;
            }

            const errorEvent = events.find(event => event?.type === 'error');
            if (!errorEvent || state.emittedRealChunk || afterSeq !== 0) {
                if (events.some(event => event?.type === 'done' || event?.type === 'error')) {
                    scheduleStreamSweep(virtualId, state);
                }
                return result;
            }

            const liveSettings = getSettings();
            const classification = classifyError(
                { message: errorEvent.message, error: errorEvent },
                liveSettings,
            );
            const maxRetries = liveSettings?.enabled ? (liveSettings.maxRetries ?? 0) : 0;

            if (!classification.retryable || state.attempt >= maxRetries) {
                if (state.attempt > 0) {
                    tracker?.recordExhausted({
                        source: state.sourceLabel,
                        model: state.model,
                        attempts: state.attempt,
                        status: classification.status,
                        message: classification.message,
                        layer: 'invoke',
                    });
                    notifier?.showExhausted({
                        source: state.sourceLabel,
                        attempts: state.attempt,
                        status: classification.status,
                        willShowHostError: shouldBlockErrorFloor(classification, liveSettings),
                    });
                }
                scheduleStreamSweep(virtualId, state);
                return result;
            }

            // Retry before any real chunk was emitted (`afterSeq === 0`).
            // Closing the dead backend session and opening a fresh stream ensures
            // sequence numbers naturally start at 1 on the successful attempt.
            await closeBackendStreamQuietly(state.realStreamId);

            let restartSucceeded = false;
            while (!restartSucceeded) {
                if (state.closed) {
                    return { status: 'cancelled', events: [] };
                }

                state.attempt += 1;
                const delayMs = computeRetryDelayMs(state.attempt, liveSettings, randomFn);
                tracker?.recordRetry({
                    source: state.sourceLabel,
                    model: state.model,
                    attempt: state.attempt,
                    maxRetries,
                    status: classification.status,
                    delayMs,
                    layer: 'invoke',
                });
                notifier?.showRetrying({
                    source: state.sourceLabel,
                    attempt: state.attempt,
                    maxRetries,
                    status: classification.status,
                    delayMs,
                });

                try {
                    await sleepAbortable(delayMs, {
                        registerCancel: fn => { state.cancelWait = fn; },
                    });
                } catch {
                    notifier?.clearProgressToast();
                    return { status: 'cancelled', events: [] };
                }

                if (state.closed) {
                    return { status: 'cancelled', events: [] };
                }

                const nextRealId = buildRetryId(virtualId, state.attempt);
                state.realStreamId = nextRealId;

                try {
                    await originalInvoke(
                        'start_chat_completion_stream',
                        withIdArg(state.startArgs, 'streamId', 'stream_id', nextRealId),
                    );
                    restartSucceeded = true;
                } catch (startError) {
                    if (state.closed || isAbortError(startError)) {
                        notifier?.clearProgressToast();
                        return { status: 'cancelled', events: [] };
                    }
                    const startClass = classifyError({ error: startError }, getSettings());
                    if (!startClass.retryable || state.attempt >= maxRetries) {
                        if (state.attempt > 0) {
                            tracker?.recordExhausted({
                                source: state.sourceLabel,
                                model: state.model,
                                attempts: state.attempt,
                                status: startClass.status,
                                message: startClass.message,
                                layer: 'invoke',
                            });
                            notifier?.showExhausted({
                                source: state.sourceLabel,
                                attempts: state.attempt,
                                status: startClass.status,
                                willShowHostError: shouldBlockErrorFloor(startClass, getSettings()),
                            });
                        }
                        scheduleStreamSweep(virtualId, state);
                        throw startError;
                    }
                }
            }
        }
    }

    async function handleCloseStream(args, rest) {
        const virtualId = getIdArg(args, 'streamId', 'stream_id');
        const state = activeStreams.get(virtualId);
        if (!state) {
            return originalInvoke('close_chat_completion_stream', args, ...rest);
        }
        const realStreamId = state.realStreamId;
        state.closed = true;
        state.cancelWait?.();
        state.cancelWait = null;
        clearStreamEntry(virtualId, state);
        notifier?.clearProgressToast();
        return originalInvoke(
            'close_chat_completion_stream',
            withIdArg(args, 'streamId', 'stream_id', realStreamId),
            ...rest,
        );
    }

    const wrappedInvoke = function ttGeminiAutoRetryInvoke(command, args, ...rest) {
        if (destroyed) {
            return originalInvoke(command, args, ...rest);
        }

        switch (command) {
            case 'generate_chat_completion':
                return handleGenerateChatCompletion(args, rest);
            case 'cancel_chat_completion_generation':
                return handleCancelGeneration(args, rest);
            case 'start_chat_completion_stream':
                return handleStartStream(args, rest);
            case 'read_chat_completion_stream':
                return handleReadStream(args, rest);
            case 'close_chat_completion_stream':
                return handleCloseStream(args, rest);
            default:
                return originalInvoke(command, args, ...rest);
        }
    };

    function destroy() {
        if (destroyed) return;
        destroyed = true;
        for (const entry of activeGenerations.values()) {
            entry.cancelled = true;
            entry.cancelWait?.();
        }
        activeGenerations.clear();
        for (const [id, state] of activeStreams.entries()) {
            state.closed = true;
            state.cancelWait?.();
            clearStreamEntry(id, state);
        }
        if (core.invoke === wrappedInvoke) {
            try {
                core.invoke = rawOriginalInvoke;
            } catch {
                // Ignore if made non-writable later.
            }
        }
    }

    Object.defineProperty(wrappedInvoke, INVOKE_WRAPPER_MARKER, {
        value: { original: rawOriginalInvoke, destroy },
        enumerable: false,
    });

    try {
        core.invoke = wrappedInvoke;
    } catch {
        return {
            active: false,
            destroy() {},
        };
    }

    return {
        active: true,
        destroy,
    };
}
