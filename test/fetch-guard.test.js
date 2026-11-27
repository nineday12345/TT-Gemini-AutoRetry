import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS, GENERATE_PATH } from '../src/constants.js';
import { createRetryTracker } from '../src/tracker.js';
import { installFetchRetryAndGuard } from '../src/fetch-retry-guard.js';

function createSseResponse(frames) {
    const encoder = new TextEncoder();
    const stream = new ReadableStream({
        start(controller) {
            for (const frame of frames) {
                controller.enqueue(encoder.encode(`data: ${frame}\n\n`));
            }
            controller.close();
        },
    });
    return new Response(stream, {
        status: 200,
        headers: { 'Content-Type': 'text/event-stream; charset=utf-8' },
    });
}

function createNoopNotifier() {
    return {
        showRetrying: () => {},
        showRecovered: () => {},
        showExhausted: () => {},
        clearProgressToast: () => {},
        logDebug: () => {},
    };
}

test('Error-floor guard converts exhausted TT synthetic HTTP 200 SSE [API 错误] into real HTTP 503 so shujuku never false-triggers table fill', async () => {
    const errorChunk = JSON.stringify({
        candidates: [{
            index: 0,
            content: {
                parts: [{ text: '[API 错误]\nGoogle Gemini endpoint failed with status 503: The model is overloaded.' }],
            },
        }],
    });

    const target = {
        location: { origin: 'http://tauri.localhost' },
        fetch: async () => createSseResponse([errorChunk, '[DONE]']),
    };

    const tracker = createRetryTracker();
    const guard = installFetchRetryAndGuard({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        isInvokeLayerActive: () => true, // Invoke layer already exhausted retries
        notifier: createNoopNotifier(),
        tracker,
    });

    const response = await target.fetch(GENERATE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_completion_source: 'makersuite',
            model: 'gemini-2.5-pro',
            stream: true,
        }),
    });

    // Must become real HTTP 503 JSON so TT openai.js throws before creating chat floor or emitting MESSAGE_RECEIVED.
    assert.equal(response.ok, false);
    assert.equal(response.status, 503);
    const body = await response.json();
    assert.match(body.error.message, /status 503/);
    assert.equal(body.error.blocked_error_floor, true);
    assert.equal(tracker.getSnapshot().blockedErrorFloors, 1);

    guard.destroy();
});

test('Error-floor guard converts TT non-streaming synthetic HTTP 200 tauritavern-error payload into real HTTP 429', async () => {
    const target = {
        location: { origin: 'http://tauri.localhost' },
        fetch: async () => new Response(JSON.stringify({
            id: 'tauritavern-error-12345',
            object: 'chat.completion',
            choices: [{
                index: 0,
                message: {
                    role: 'assistant',
                    content: '[API 错误]\nGoogle Vertex AI endpoint failed with status 429: RESOURCE_EXHAUSTED',
                },
            }],
        }), { status: 200, headers: { 'Content-Type': 'application/json' } }),
    };

    const tracker = createRetryTracker();
    const guard = installFetchRetryAndGuard({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        isInvokeLayerActive: () => true,
        notifier: createNoopNotifier(),
        tracker,
    });

    const response = await target.fetch(GENERATE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_completion_source: 'vertexai',
            model: 'gemini-2.5-pro',
            stream: false,
        }),
    });

    assert.equal(response.ok, false);
    assert.equal(response.status, 429);
    const body = await response.json();
    assert.match(body.error.message, /429/);
    assert.equal(tracker.getSnapshot().blockedErrorFloors, 1);

    guard.destroy();
});

test('Normal Gemini SSE streams pass through byte-for-byte with usageMetadata intact for ST-Vertex-PayGo', async () => {
    const chunk1 = JSON.stringify({
        candidates: [{ index: 0, content: { role: 'model', parts: [{ text: '你好，世界！' }] } }],
    });
    const chunk2 = JSON.stringify({
        candidates: [{ index: 0, finishReason: 'STOP', content: { role: 'model', parts: [{ text: '继续。' }] } }],
        usageMetadata: { promptTokenCount: 500, candidatesTokenCount: 42, trafficType: 'ON_DEMAND_FLEX' },
    });

    const target = {
        location: { origin: 'http://tauri.localhost' },
        fetch: async () => createSseResponse([chunk1, chunk2, '[DONE]']),
    };

    const guard = installFetchRetryAndGuard({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        isInvokeLayerActive: () => true,
        notifier: createNoopNotifier(),
        tracker: createRetryTracker(),
    });

    const response = await target.fetch(GENERATE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_completion_source: 'makersuite',
            model: 'gemini-2.5-pro',
            stream: true,
        }),
    });

    assert.equal(response.ok, true);
    const fullText = await response.text();
    assert.ok(fullText.includes('你好，世界！'));
    assert.ok(fullText.includes('ON_DEMAND_FLEX'));
    assert.ok(fullText.includes('data: [DONE]'));

    guard.destroy();
});

test('Fetch fallback engine retries synthetic HTTP 200 SSE 503 when Tauri invoke is unavailable', async () => {
    let calls = 0;
    const errorChunk = JSON.stringify({
        candidates: [{ index: 0, content: { parts: [{ text: '[API Error]\nGoogle Gemini endpoint failed with status 503: overloaded' }] } }],
    });
    const okChunk = JSON.stringify({
        candidates: [{ index: 0, content: { role: 'model', parts: [{ text: 'Fallback 重试成功' }] } }],
        usageMetadata: { promptTokenCount: 10, candidatesTokenCount: 5 },
    });

    const target = {
        location: { origin: 'http://tauri.localhost' },
        fetch: async () => {
            calls += 1;
            if (calls <= 2) return createSseResponse([errorChunk, '[DONE]']);
            return createSseResponse([okChunk, '[DONE]']);
        },
    };

    const tracker = createRetryTracker();
    const guard = installFetchRetryAndGuard({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        isInvokeLayerActive: () => false, // Fallback mode active!
        notifier: createNoopNotifier(),
        tracker,
    });

    const response = await target.fetch(GENERATE_PATH, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            chat_completion_source: 'makersuite',
            model: 'gemini-2.5-pro',
            stream: true,
        }),
    });

    assert.equal(calls, 3);
    assert.equal(response.ok, true);
    const text = await response.text();
    assert.ok(text.includes('Fallback 重试成功'));
    assert.equal(tracker.getSnapshot().totalRetries, 2);
    assert.equal(tracker.getSnapshot().recoveredCount, 1);

    guard.destroy();
});

test('Direct Google API fetch (e.g. shujuku sendViaTavern=false) retries HTTP 503 & 429 automatically', async () => {
    let calls = 0;
    const target = {
        location: { origin: 'http://tauri.localhost' },
        fetch: async (url, init) => {
            calls += 1;
            assert.equal(init.body, '{"contents":[]}');
            if (calls === 1) {
                return new Response(JSON.stringify({ error: { code: 503, status: 'UNAVAILABLE', message: 'overloaded' } }), { status: 503 });
            }
            if (calls === 2) {
                return new Response(JSON.stringify({ error: { code: 429, status: 'RESOURCE_EXHAUSTED', message: 'rate limit' } }), { status: 429 });
            }
            return new Response(JSON.stringify({ candidates: [{ content: { parts: [{ text: 'table ok' }] } }] }), { status: 200 });
        },
    };

    const tracker = createRetryTracker();
    const guard = installFetchRetryAndGuard({
        target,
        getSettings: () => DEFAULT_SETTINGS,
        isInvokeLayerActive: () => true,
        notifier: createNoopNotifier(),
        tracker,
    });

    const res = await target.fetch('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: '{"contents":[]}',
    });

    assert.equal(calls, 3);
    assert.equal(res.status, 200);
    const data = await res.json();
    assert.equal(data.candidates[0].content.parts[0].text, 'table ok');
    assert.equal(tracker.getSnapshot().recoveredCount, 1);

    guard.destroy();
});
