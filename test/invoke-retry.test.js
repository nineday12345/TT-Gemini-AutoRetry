import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS } from '../src/constants.js';
import { createRetryTracker } from '../src/tracker.js';
import { installTauriInvokeRetry } from '../src/tauri-invoke-retry.js';

function createNoopNotifier() {
    const events = [];
    return {
        events,
        showRetrying: info => events.push({ kind: 'retrying', ...info }),
        showRecovered: info => events.push({ kind: 'recovered', ...info }),
        showExhausted: info => events.push({ kind: 'exhausted', ...info }),
        clearProgressToast: () => events.push({ kind: 'clear' }),
        logDebug: () => {},
    };
}

test('Tauri invoke layer retries streaming 503 & 429 up to recovery while keeping seq=1 and preserving ST-Vertex-PayGo Flex params', async () => {
    const seenStreams = new Map();
    const closedStreams = [];
    let attemptCount = 0;

    const target = {
        __TAURI__: {
            core: {
                async invoke(command, args) {
                    if (command === 'start_chat_completion_stream') {
                        attemptCount += 1;
                        seenStreams.set(args.streamId, { attempt: attemptCount, dto: args.dto });
                        return null;
                    }
                    if (command === 'close_chat_completion_stream') {
                        closedStreams.push(args.streamId);
                        return null;
                    }
                    if (command === 'read_chat_completion_stream') {
                        const meta = seenStreams.get(args.streamId);
                        assert.ok(meta, `unknown stream ${args.streamId}`);
                        assert.equal(args.afterSeq, 0);
                        // Verify ST-Vertex-PayGo's Flex payload survives every retry untouched.
                        assert.equal(meta.dto.custom_include_body, 'service_tier: flex');

                        if (meta.attempt === 1) {
                            return {
                                status: 'error',
                                events: [{ seq: 1, type: 'error', message: 'Google Gemini endpoint failed with status 503: The model is overloaded.' }],
                            };
                        }
                        if (meta.attempt === 2) {
                            return {
                                status: 'error',
                                events: [{ seq: 1, type: 'error', message: 'Google Gemini endpoint failed with status 429: RESOURCE_EXHAUSTED' }],
                            };
                        }
                        return {
                            status: 'done',
                            events: [
                                { seq: 1, type: 'chunk', data: JSON.stringify({ candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '成功恢复！' }] } }] }) },
                                { seq: 2, type: 'done' },
                            ],
                        };
                    }
                    throw new Error(`Unexpected command ${command}`);
                },
            },
        },
    };

    const tracker = createRetryTracker();
    const notifier = createNoopNotifier();
    const layer = installTauriInvokeRetry({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        notifier,
        tracker,
    });
    assert.equal(layer.active, true);

    const dto = {
        chat_completion_source: 'makersuite',
        model: 'gemini-2.5-pro',
        stream: true,
        custom_include_body: 'service_tier: flex',
    };

    await target.__TAURI__.core.invoke('start_chat_completion_stream', {
        streamId: 'stream-abc',
        stream_id: 'stream-abc',
        dto,
        locale: 'zh-cn',
    });

    const readResult = await target.__TAURI__.core.invoke('read_chat_completion_stream', {
        streamId: 'stream-abc',
        stream_id: 'stream-abc',
        afterSeq: 0,
        after_seq: 0,
    });

    assert.equal(attemptCount, 3);
    assert.equal(readResult.status, 'done');
    assert.equal(readResult.events[0].seq, 1);
    assert.equal(readResult.events[0].type, 'chunk');
    assert.equal(readResult.events[1].seq, 2);
    assert.equal(readResult.events[1].type, 'done');

    // Final close must close the final retried Rust stream ID (`stream-abc_r2`).
    await target.__TAURI__.core.invoke('close_chat_completion_stream', {
        streamId: 'stream-abc',
        stream_id: 'stream-abc',
    });
    assert.deepEqual(closedStreams, ['stream-abc', 'stream-abc_r1', 'stream-abc_r2']);

    const stats = tracker.getSnapshot();
    assert.equal(stats.totalRetries, 2);
    assert.equal(stats.recoveredCount, 1);
    assert.equal(stats.exhaustedCount, 0);

    layer.destroy();
});

test('Tauri invoke layer does NOT retry mid-stream errors after real content chunks were already delivered', async () => {
    let starts = 0;
    let reads = 0;

    const target = {
        __TAURI__: {
            core: {
                async invoke(command) {
                    if (command === 'start_chat_completion_stream') {
                        starts += 1;
                        return null;
                    }
                    if (command === 'read_chat_completion_stream') {
                        reads += 1;
                        if (reads === 1) {
                            return {
                                status: 'running',
                                events: [{ seq: 1, type: 'chunk', data: '{"candidates":[{"content":{"role":"model","parts":[{"text":"前半句"}]}}]}' }],
                            };
                        }
                        return {
                            status: 'error',
                            events: [{ seq: 2, type: 'error', message: 'Google Gemini endpoint failed with status 503: mid-stream drop' }],
                        };
                    }
                    return null;
                },
            },
        },
    };

    const layer = installTauriInvokeRetry({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        notifier: createNoopNotifier(),
        tracker: createRetryTracker(),
    });

    await target.__TAURI__.core.invoke('start_chat_completion_stream', {
        streamId: 'mid-1',
        dto: { chat_completion_source: 'vertexai', model: 'gemini-2.5-pro', stream: true },
    });

    const first = await target.__TAURI__.core.invoke('read_chat_completion_stream', { streamId: 'mid-1', afterSeq: 0 });
    assert.equal(first.events[0].type, 'chunk');

    const second = await target.__TAURI__.core.invoke('read_chat_completion_stream', { streamId: 'mid-1', afterSeq: 1 });
    assert.equal(second.events[0].type, 'error');
    assert.equal(starts, 1);

    layer.destroy();
});

test('Tauri invoke layer aborts immediately when user stops generation during retry wait', async () => {
    const closedStreams = [];
    let starts = 0;

    const target = {
        __TAURI__: {
            core: {
                async invoke(command, args) {
                    if (command === 'start_chat_completion_stream') {
                        starts += 1;
                        return null;
                    }
                    if (command === 'close_chat_completion_stream') {
                        closedStreams.push(args.streamId);
                        return null;
                    }
                    if (command === 'read_chat_completion_stream') {
                        return {
                            status: 'error',
                            events: [{ seq: 1, type: 'error', message: 'Google Gemini endpoint failed with status 503: overloaded' }],
                        };
                    }
                    return null;
                },
            },
        },
    };

    const settings = { ...DEFAULT_SETTINGS, baseDelayMs: 5000 };
    const layer = installTauriInvokeRetry({
        target,
        getSettings: () => settings,
        notifier: createNoopNotifier(),
        tracker: createRetryTracker(),
    });

    await target.__TAURI__.core.invoke('start_chat_completion_stream', {
        streamId: 'abort-stream',
        dto: { chat_completion_source: 'makersuite', model: 'gemini-2.5-pro', stream: true },
    });

    const readPromise = target.__TAURI__.core.invoke('read_chat_completion_stream', {
        streamId: 'abort-stream',
        afterSeq: 0,
    });

    await new Promise(resolve => setTimeout(resolve, 30));
    await target.__TAURI__.core.invoke('close_chat_completion_stream', { streamId: 'abort-stream' });

    const res = await readPromise;
    assert.equal(res.status, 'cancelled');
    assert.equal(starts, 1);
    assert.ok(closedStreams.includes('abort-stream'));

    layer.destroy();
});

test('Tauri invoke layer retries non-streaming generate_chat_completion up to 10 times on 503/429', async () => {
    const requestIds = [];

    const target = {
        __TAURI__: {
            core: {
                async invoke(command, args) {
                    if (command === 'generate_chat_completion') {
                        requestIds.push(args.requestId);
                        if (requestIds.length <= 10) {
                            throw { InternalServerError: 'Google Vertex AI endpoint failed with status 503: UNAVAILABLE' };
                        }
                        return { choices: [{ message: { role: 'assistant', content: '第十次重试成功' } }] };
                    }
                    return null;
                },
            },
        },
    };

    const tracker = createRetryTracker();
    const layer = installTauriInvokeRetry({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        notifier: createNoopNotifier(),
        tracker,
    });

    const result = await target.__TAURI__.core.invoke('generate_chat_completion', {
        requestId: 'gen-1',
        request_id: 'gen-1',
        dto: { chat_completion_source: 'vertexai', model: 'gemini-2.5-pro', stream: false },
    });

    assert.equal(requestIds.length, 11);
    assert.equal(requestIds[0], 'gen-1');
    assert.equal(requestIds[10], 'gen-1_r10');
    assert.equal(result.choices[0].message.content, '第十次重试成功');
    assert.equal(tracker.getSnapshot().totalRetries, 10);
    assert.equal(tracker.getSnapshot().recoveredCount, 1);

    layer.destroy();
});
