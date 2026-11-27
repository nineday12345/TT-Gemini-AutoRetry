const MAX_RECENT_EVENTS = 25;

export function createRetryTracker() {
    const listeners = new Set();
    const state = {
        totalRetries: 0,
        recoveredCount: 0,
        exhaustedCount: 0,
        blockedErrorFloors: 0,
        recentEvents: [],
    };

    function notify() {
        const snapshot = getSnapshot();
        for (const listener of listeners) {
            try {
                listener(snapshot);
            } catch {
                // Keep observers isolated.
            }
        }
    }

    function pushEvent(event) {
        state.recentEvents.unshift({
            timestamp: Date.now(),
            ...event,
        });
        if (state.recentEvents.length > MAX_RECENT_EVENTS) {
            state.recentEvents.length = MAX_RECENT_EVENTS;
        }
        notify();
    }

    function recordRetry({ source, model, attempt, maxRetries, status, delayMs, layer }) {
        state.totalRetries += 1;
        pushEvent({
            kind: 'retry',
            source: source || 'Gemini',
            model: model || '',
            attempt,
            maxRetries,
            status: status || 0,
            delayMs: delayMs || 0,
            layer: layer || 'invoke',
        });
    }

    function recordRecovered({ source, model, attempts, layer }) {
        state.recoveredCount += 1;
        pushEvent({
            kind: 'recovered',
            source: source || 'Gemini',
            model: model || '',
            attempts,
            layer: layer || 'invoke',
        });
    }

    function recordExhausted({ source, model, attempts, status, message, layer }) {
        state.exhaustedCount += 1;
        pushEvent({
            kind: 'exhausted',
            source: source || 'Gemini',
            model: model || '',
            attempts,
            status: status || 0,
            message: String(message || '').slice(0, 160),
            layer: layer || 'invoke',
        });
    }

    function recordBlockedErrorFloor({ source, model, status, message }) {
        state.blockedErrorFloors += 1;
        pushEvent({
            kind: 'blocked_floor',
            source: source || 'Gemini',
            model: model || '',
            status: status || 0,
            message: String(message || '').slice(0, 160),
        });
    }

    function clear() {
        state.totalRetries = 0;
        state.recoveredCount = 0;
        state.exhaustedCount = 0;
        state.blockedErrorFloors = 0;
        state.recentEvents = [];
        notify();
    }

    function getSnapshot() {
        return {
            totalRetries: state.totalRetries,
            recoveredCount: state.recoveredCount,
            exhaustedCount: state.exhaustedCount,
            blockedErrorFloors: state.blockedErrorFloors,
            recentEvents: state.recentEvents.map(item => ({ ...item })),
        };
    }

    function subscribe(listener) {
        listeners.add(listener);
        return () => listeners.delete(listener);
    }

    return {
        recordRetry,
        recordRecovered,
        recordExhausted,
        recordBlockedErrorFloor,
        clear,
        getSnapshot,
        subscribe,
    };
}
