import assert from 'node:assert/strict';
import test from 'node:test';

import { init } from '../index.js';
import { GENERATE_PATH } from '../src/constants.js';

/**
 * Simulates the real TauriTavern stack:
 *   SillyTavern / JS-Slash-Runner
 *     -> ST-Vertex-PayGo (loading_order 50, outer fetch wrapper + cost/usage observer)
 *     -> TT Gemini Auto-Retry fetch guard (loading_order 10)
 *     -> TauriTavern ai-routes.js (turns invoke stream errors into HTTP 200 [API 错误] SSE)
 *     -> TT Gemini Auto-Retry invoke layer (window.__TAURI__.core.invoke)
 *     -> Rust backend (makersuite.rs / vertexai.rs)
 * plus a `shujuku`-like MESSAGE_RECEIVED auto-fill observer.
 */
function createSimulatedTauriTavernHost({ failTimes, errorStatus = 503 }) {
    const rustStreams = new Map();
    let rustAttempts = 0;
    const toasts = [];
    let shujukuAutoFillCalls = 0;
    const payGoUsageLedger = [];

    const host = {
        location: { origin: 'http://tauri.localhost' },
        localStorage: {
            _map: new Map(),
            getItem(k) { return this._map.get(k) ?? null; },
            setItem(k, v) { this._map.set(k, String(v)); },
        },
        toastr: {
            info(msg) { toasts.push({ kind: 'info', msg }); return { remove() {} }; },
            success(msg) { toasts.push({ kind: 'success', msg }); return { remove() {} }; },
            error(msg) { toasts.push({ kind: 'error', msg }); return { remove() {} }; },
            clear() {},
        },
        SillyTavern: {
            getContext() {
                return {
                    extensionSettings: {},
                    saveSettingsDebounced() {},
                    translate(fallback) { return fallback === 'API Error' ? 'API 错误' : fallback; },
                };
            },
        },
        __TAURI__: {
            core: {
                async invoke(command, args) {
                    if (command === 'start_chat_completion_stream') {
                        rustAttempts += 1;
                        rustStreams.set(args.streamId, { attempt: rustAttempts, dto: args.dto });
                        return null;
                    }
                    if (command === 'close_chat_completion_stream') {
                        rustStreams.delete(args.streamId);
                        return null;
                    }
                    if (command === 'read_chat_completion_stream') {
                        const meta = rustStreams.get(args.streamId);
                        assert.ok(meta, `Missing Rust stream ${args.streamId}`);
                        if (meta.attempt <= failTimes) {
                            const msg = errorStatus === 429
                                ? 'Google Gemini endpoint failed with status 429: RESOURCE_EXHAUSTED'
                                : 'Google Gemini endpoint failed with status 503: The model is overloaded.';
                            return { status: 'error', events: [{ seq: 1, type: 'error', message: msg }] };
                        }
                        return {
                            status: 'done',
                            events: [
                                {
                                    seq: 1,
                                    type: 'chunk',
                                    data: JSON.stringify({
                                        candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '故事继续展开。' }] } }],
                                        usageMetadata: { promptTokenCount: 1200, candidatesTokenCount: 80, trafficType: 'ON_DEMAND_FLEX' },
                                    }),
                                },
                                { seq: 2, type: 'done' },
                            ],
                        };
                    }
                    throw new Error(`Unexpected invoke: ${command}`);
                },
            },
        },
    };

    // TauriTavern bootstrap.js + ai-routes.js fetch bridge
    let nextStreamNum = 0;
    host.fetch = async function tauriRoutedFetch(url, initOpts) {
        assert.equal(url, GENERATE_PATH);
        const payload = JSON.parse(initOpts.body);
        const streamId = `tt-stream-${++nextStreamNum}`;
        const encoder = new TextEncoder();

        const readable = new ReadableStream({
            async start(controller) {
                await host.__TAURI__.core.invoke('start_chat_completion_stream', {
                    streamId,
                    stream_id: streamId,
                    dto: payload,
                    locale: 'zh-cn',
                });
                const readRes = await host.__TAURI__.core.invoke('read_chat_completion_stream', {
                    streamId,
                    stream_id: streamId,
                    afterSeq: 0,
                    after_seq: 0,
                });
                for (const ev of readRes.events) {
                    if (ev.type === 'chunk') {
                        controller.enqueue(encoder.encode(`data: ${ev.data}\n\n`));
                    } else if (ev.type === 'error') {
                        const synthetic = {
                            candidates: [{ index: 0, content: { parts: [{ text: `[API 错误]\n${ev.message}` }] } }],
                        };
                        controller.enqueue(encoder.encode(`data: ${JSON.stringify(synthetic)}\n\n`));
                    }
                }
                controller.enqueue(encoder.encode('data: [DONE]\n\n'));
                controller.close();
                await host.__TAURI__.core.invoke('close_chat_completion_stream', { streamId, stream_id: streamId });
            },
        });

        return new Response(readable, {
            status: 200,
            headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
        });
    };

    // 1. Activate our plugin at loading_order 10 (BEFORE ST-Vertex-PayGo at 50)
    const handle = init(host);

    // 2. Install ST-Vertex-PayGo outer fetch wrapper (loading_order 50)
    const innerFetchAfterOurPlugin = host.fetch;
    host.fetch = async function simulatedPayGoFetch(url, initOpts) {
        const body = JSON.parse(initOpts.body);
        body.custom_include_body = 'service_tier: flex';
        const res = await innerFetchAfterOurPlugin.call(this, url, { ...initOpts, body: JSON.stringify(body) });
        if (!res.ok) {
            payGoUsageLedger.push({ status: 'failed', errorCode: `UPSTREAM_HTTP_${res.status}` });
            return res;
        }
        const clone = res.clone();
        const text = await clone.text();
        const hasFlexUsage = text.includes('ON_DEMAND_FLEX');
        payGoUsageLedger.push({ status: hasFlexUsage ? 'complete' : 'incomplete' });
        return res;
    };

    // 3. Simulate SillyTavern openai.js + script.js + shujuku MESSAGE_RECEIVED
    async function sendChatMessage() {
        const res = await host.fetch(GENERATE_PATH, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({
                chat_completion_source: 'makersuite',
                model: 'gemini-2.5-pro',
                stream: true,
            }),
        });
        if (!res.ok) {
            // openai.js throws before creating chat floor -> NO MESSAGE_RECEIVED -> shujuku does NOT fire!
            const errBody = await res.json();
            return { ok: false, status: res.status, error: errBody.error.message };
        }
        const sseText = await res.text();
        // Normal HTTP 200 completion writes chat floor and emits MESSAGE_RECEIVED -> wakes up shujuku!
        shujukuAutoFillCalls += 1;
        return { ok: true, sseText };
    }

    return {
        host,
        handle,
        sendChatMessage,
        getRustAttempts: () => rustAttempts,
        getShujukuAutoFillCalls: () => shujukuAutoFillCalls,
        getPayGoUsageLedger: () => payGoUsageLedger,
        getToasts: () => toasts,
    };
}

test('E2E: 4 consecutive 503s recover transparently -> ST-Vertex-PayGo records 1 exact Flex entry and shujuku fills once on real story', async () => {
    const env = createSimulatedTauriTavernHost({ failTimes: 4, errorStatus: 503 });
    try {
        assert.equal(env.handle.getMode(), 'invoke');
        const outcome = await env.sendChatMessage();

        assert.equal(outcome.ok, true);
        assert.ok(outcome.sseText.includes('故事继续展开。'));
        assert.equal(env.getRustAttempts(), 5);
        // ST-Vertex-PayGo saw ONE clean successful response with Flex usageMetadata!
        assert.deepEqual(env.getPayGoUsageLedger(), [{ status: 'complete' }]);
        // shujuku only ran ONCE, on the real recovered story!
        assert.equal(env.getShujukuAutoFillCalls(), 1);
        assert.equal(env.handle.getStats().totalRetries, 4);
        assert.equal(env.handle.getStats().recoveredCount, 1);
        assert.equal(env.handle.getStats().blockedErrorFloors, 0);
    } finally {
        env.handle.destroy();
    }
});

test('E2E: 11 consecutive 503s exhaust all 10 retries -> error floor blocked, ST-Vertex-PayGo logs clean HTTP 503 failure, shujuku NEVER fills tables!', async () => {
    const env = createSimulatedTauriTavernHost({ failTimes: 99, errorStatus: 503 });
    try {
        const outcome = await env.sendChatMessage();

        assert.equal(outcome.ok, false);
        assert.equal(outcome.status, 503);
        assert.match(outcome.error, /status 503/);
        // 1 initial attempt + 10 retries = 11 Rust calls
        assert.equal(env.getRustAttempts(), 11);
        // ST-Vertex-PayGo cleanly sees HTTP 503 (no bogus incomplete cost badge)
        assert.deepEqual(env.getPayGoUsageLedger(), [{ status: 'failed', errorCode: 'UPSTREAM_HTTP_503' }]);
        // CRITICAL: shujuku was NEVER triggered on the 503 error!
        assert.equal(env.getShujukuAutoFillCalls(), 0);
        assert.equal(env.handle.getStats().totalRetries, 10);
        assert.equal(env.handle.getStats().exhaustedCount, 1);
        assert.equal(env.handle.getStats().blockedErrorFloors, 1);
    } finally {
        env.handle.destroy();
    }
});
