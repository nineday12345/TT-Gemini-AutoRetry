import assert from 'node:assert/strict';
import test from 'node:test';

import { DEFAULT_SETTINGS } from '../src/constants.js';
import { computeRetryDelayMs } from '../src/backoff.js';
import {
    buildRetryId,
    classifyError,
    detectSyntheticNonStreamError,
    detectSyntheticStreamErrorChunk,
    isDirectGoogleApiUrl,
    isTargetPayload,
    shouldBlockErrorFloor,
} from '../src/matcher.js';

test('default settings match requested profile: AI Studio + Vertex AI, 503 + 429, 10 instant retries, error floor guard on', () => {
    assert.equal(DEFAULT_SETTINGS.enabled, true);
    assert.equal(DEFAULT_SETTINGS.sources.makersuite, true);
    assert.equal(DEFAULT_SETTINGS.sources.vertexai, true);
    assert.equal(DEFAULT_SETTINGS.retryOn.status503, true);
    assert.equal(DEFAULT_SETTINGS.retryOn.status429, true);
    assert.equal(DEFAULT_SETTINGS.maxRetries, 10);
    assert.equal(DEFAULT_SETTINGS.baseDelayMs, 0);
    assert.equal(DEFAULT_SETTINGS.jitterMs, 0);
    assert.equal(DEFAULT_SETTINGS.blockErrorFloorMode, 'all');
    assert.equal(computeRetryDelayMs(1, DEFAULT_SETTINGS), 0);
    assert.equal(computeRetryDelayMs(10, DEFAULT_SETTINGS), 0);
});

test('isTargetPayload matches AI Studio, Vertex AI, and custom Gemini proxies while ignoring OpenAI/Claude', () => {
    assert.equal(isTargetPayload({ chat_completion_source: 'makersuite', model: 'gemini-2.5-pro' }, DEFAULT_SETTINGS), true);
    assert.equal(isTargetPayload({ chat_completion_source: 'vertexai', model: 'gemini-2.5-pro' }, DEFAULT_SETTINGS), true);
    assert.equal(isTargetPayload({ chat_completion_source: 'custom', custom_api_format: 'gemini' }, DEFAULT_SETTINGS), true);
    assert.equal(isTargetPayload({ chat_completion_source: 'custom', custom_url: 'https://generativelanguage.googleapis.com/v1beta' }, DEFAULT_SETTINGS), true);
    assert.equal(isTargetPayload({ chat_completion_source: 'opencode', opencode_api_format: 'gemini' }, DEFAULT_SETTINGS), true);

    assert.equal(isTargetPayload({ chat_completion_source: 'openai', model: 'gpt-4o' }, DEFAULT_SETTINGS), false);
    assert.equal(isTargetPayload({ chat_completion_source: 'claude', model: 'claude-sonnet-4' }, DEFAULT_SETTINGS), false);
    assert.equal(isTargetPayload({ chat_completion_source: 'custom', custom_api_format: 'openai_compat', custom_url: 'https://api.example.com/v1' }, DEFAULT_SETTINGS), false);
});

test('isDirectGoogleApiUrl detects direct Google AI Studio / Vertex endpoints (e.g. shujuku direct mode)', () => {
    assert.equal(isDirectGoogleApiUrl('https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-pro:generateContent', DEFAULT_SETTINGS), true);
    assert.equal(isDirectGoogleApiUrl('https://aiplatform.googleapis.com/v1/publishers/google/models/gemini-2.5-pro:streamGenerateContent?alt=sse', DEFAULT_SETTINGS), true);
    assert.equal(isDirectGoogleApiUrl('https://proxy.example.com/v1beta/models/gemini-2.5-pro:streamGenerateContent?alt=sse', DEFAULT_SETTINGS), true);
    assert.equal(isDirectGoogleApiUrl('https://api.openai.com/v1/chat/completions', DEFAULT_SETTINGS), false);
});

test('classifyError handles 503, 429, Tauri CommandError enums, and never retries 400/401/403 or user abort', () => {
    const r503 = classifyError({ message: 'Google Gemini endpoint failed with status 503: The model is overloaded. Please try again later.' }, DEFAULT_SETTINGS);
    assert.equal(r503.retryable, true);
    assert.equal(r503.status, 503);

    const rHighDemand = classifyError({ message: 'This model is currently experiencing high demand. Spikes in demand are usually temporary.' }, DEFAULT_SETTINGS);
    assert.equal(rHighDemand.retryable, true);
    assert.equal(rHighDemand.status, 503);

    const r429 = classifyError({ error: { TooManyRequests: 'Google Gemini endpoint failed with status 429: RESOURCE_EXHAUSTED' } }, DEFAULT_SETTINGS);
    assert.equal(r429.retryable, true);
    assert.equal(r429.status, 429);

    const rCommand503 = classifyError({ error: { InternalServerError: 'Google Vertex AI endpoint failed with status 503: UNAVAILABLE' } }, DEFAULT_SETTINGS);
    assert.equal(rCommand503.retryable, true);
    assert.equal(rCommand503.status, 503);

    const r401 = classifyError({ message: 'Google Gemini endpoint failed with status 401: API key not valid.' }, DEFAULT_SETTINGS);
    assert.equal(r401.retryable, false);
    assert.equal(r401.status, 401);

    const r400 = classifyError({ message: 'Google Gemini endpoint failed with status 400: INVALID_ARGUMENT' }, DEFAULT_SETTINGS);
    assert.equal(r400.retryable, false);

    const rAbort = classifyError({ message: 'Generation cancelled by user' }, DEFAULT_SETTINGS);
    assert.equal(rAbort.retryable, false);
    assert.equal(rAbort.reason, 'aborted');
});

test('detectSyntheticStreamErrorChunk distinguishes TauriTavern error frames from real Gemini roleplay text', () => {
    // Authentic TauriTavern synthetic error chunk (zh-cn)
    const ttCnError = {
        candidates: [{
            index: 0,
            content: {
                parts: [{ text: '[API 错误]\nGoogle Gemini endpoint failed with status 503: The model is overloaded.' }],
            },
        }],
    };
    const detectedCn = detectSyntheticStreamErrorChunk(ttCnError);
    assert.equal(detectedCn.isSyntheticError, true);
    assert.equal(detectedCn.status, 503);
    assert.match(detectedCn.cleanMessage, /status 503/);

    // Authentic TauriTavern synthetic error chunk (en)
    const ttEnError = {
        candidates: [{
            index: 0,
            content: {
                parts: [{ text: '[API Error]\nGoogle Vertex AI endpoint failed with status 429: RESOURCE_EXHAUSTED' }],
            },
        }],
    };
    const detectedEn = detectSyntheticStreamErrorChunk(ttEnError);
    assert.equal(detectedEn.isSyntheticError, true);
    assert.equal(detectedEn.status, 429);

    // Real Gemini response where character literally quotes "[API 错误]\n503" (has role & usageMetadata)
    const realGemini = {
        candidates: [{
            index: 0,
            content: {
                role: 'model',
                parts: [{ text: '[API 错误]\n503 只是剧情里的终端报错屏幕。' }],
            },
        }],
        usageMetadata: { promptTokenCount: 100, candidatesTokenCount: 12 },
    };
    assert.equal(detectSyntheticStreamErrorChunk(realGemini).isSyntheticError, false);

    // Non-stream synthetic TT error
    const nonStreamErr = {
        id: 'tauritavern-error-1732000000',
        object: 'chat.completion',
        choices: [{ index: 0, message: { role: 'assistant', content: '[API 错误]\nGoogle Gemini endpoint failed with status 503: UNAVAILABLE' } }],
    };
    const detectedNonStream = detectSyntheticNonStreamError(nonStreamErr);
    assert.equal(detectedNonStream.isSyntheticError, true);
    assert.equal(detectedNonStream.status, 503);
});

test('buildRetryId always stays within Rust validate_stream_id constraints (<=128 chars, [A-Za-z0-9_-])', () => {
    const id = buildRetryId('a'.repeat(130), 10);
    assert.ok(id.length <= 128);
    assert.match(id, /^[A-Za-z0-9_-]+$/);
    assert.ok(id.endsWith('_r10'));
});

test('shouldBlockErrorFloor respects all / retryable / off modes', () => {
    assert.equal(shouldBlockErrorFloor({ retryable: false }, { blockErrorFloorMode: 'all' }), true);
    assert.equal(shouldBlockErrorFloor({ retryable: false }, { blockErrorFloorMode: 'retryable' }), false);
    assert.equal(shouldBlockErrorFloor({ retryable: true }, { blockErrorFloorMode: 'retryable' }), true);
    assert.equal(shouldBlockErrorFloor({ retryable: true }, { blockErrorFloorMode: 'off' }), false);
});
