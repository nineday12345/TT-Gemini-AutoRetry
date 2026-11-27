import { BLOCK_ERROR_FLOOR_MODES, PRESET_PROFILES } from './constants.js';

const ROOT_ID = 'tt-gemini-auto-retry-settings';
const CONTENT_ID = 'tt-gemini-auto-retry-content';

function make(doc, tag, attrs = {}, text = '') {
    const el = doc.createElement(tag);
    for (const [k, v] of Object.entries(attrs)) {
        if (k === 'class') el.className = v;
        else el.setAttribute(k, String(v));
    }
    if (text) el.textContent = text;
    return el;
}

function formatClock(timestamp) {
    try {
        const d = new Date(timestamp);
        const pad = n => String(n).padStart(2, '0');
        return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
    } catch {
        return '--:--:--';
    }
}

export function createSettingsUi({
    documentRef = globalThis.document,
    settingsManager,
    tracker,
    localize,
    getEngineMode = () => 'invoke',
} = {}) {
    const host = documentRef.getElementById('extensions_settings2')
        ?? documentRef.getElementById('extensions_settings');
    if (!host) {
        return { destroy() {} };
    }

    const existing = documentRef.getElementById(ROOT_ID);
    if (existing) existing.remove();

    const disposers = [];
    const listen = (node, event, handler) => {
        node.addEventListener(event, handler);
        disposers.push(() => node.removeEventListener(event, handler));
    };

    const root = make(documentRef, 'div', {
        id: ROOT_ID,
        class: 'inline-drawer tt-gar-shell',
    });

    const header = make(documentRef, 'div', {
        class: 'inline-drawer-toggle inline-drawer-header tt-gar-header',
        role: 'button',
        tabindex: '0',
        'aria-expanded': 'false',
        'aria-controls': CONTENT_ID,
    });
    const title = make(documentRef, 'b', { class: 'tt-gar-title' }, localize('tt_gemini_retry.title'));
    const icon = make(documentRef, 'div', {
        class: 'inline-drawer-icon fa-solid fa-circle-chevron-down down',
        'aria-hidden': 'true',
    });
    header.append(title, icon);

    const content = make(documentRef, 'div', {
        id: CONTENT_ID,
        class: 'inline-drawer-content tt-gar-content',
    });
    content.hidden = true;

    let open = false;
    const setOpen = (nextOpen) => {
        open = Boolean(nextOpen);
        header.setAttribute('aria-expanded', String(open));
        icon.className = `inline-drawer-icon fa-solid ${open ? 'fa-circle-chevron-up up' : 'fa-circle-chevron-down down'}`;
        content.hidden = !open;
    };

    listen(header, 'click', (event) => {
        event?.stopPropagation?.();
        setOpen(!open);
    });
    listen(header, 'keydown', (event) => {
        if (event?.key !== 'Enter' && event?.key !== ' ') return;
        event.preventDefault?.();
        setOpen(!open);
    });

    // Header intro & active engine badge
    const intro = make(documentRef, 'small', { class: 'tt-gar-hint' }, localize('tt_gemini_retry.subtitle'));
    const modeBadge = make(documentRef, 'div', { class: 'tt-gar-badge' });

    const makeCheckbox = (id, labelKey, onChange) => {
        const label = make(documentRef, 'label', { class: 'checkbox_label tt-gar-check', for: id });
        const input = make(documentRef, 'input', { type: 'checkbox', id });
        const span = make(documentRef, 'span', {}, localize(labelKey));
        label.append(input, span);
        listen(input, 'change', () => onChange(input.checked));
        return { label, input };
    };

    const makeNumberField = (id, labelKey, attrs, onChange) => {
        const wrap = make(documentRef, 'div', { class: 'tt-gar-field' });
        const label = make(documentRef, 'label', { for: id }, localize(labelKey));
        const input = make(documentRef, 'input', { type: 'number', id, class: 'text_pole', ...attrs });
        wrap.append(label, input);
        listen(input, 'change', () => onChange(Number(input.value)));
        return { wrap, input };
    };

    // Master toggle
    const enabledCheck = makeCheckbox('tt-gar-enabled', 'tt_gemini_retry.enabled', checked => {
        settingsManager.updateSettings(s => { s.enabled = checked; });
    });

    // Sources group
    const sourcesGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    sourcesGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.sources')));
    const srcMakersuite = makeCheckbox('tt-gar-src-makersuite', 'tt_gemini_retry.source.makersuite', checked => {
        settingsManager.updateSettings(s => { s.sources.makersuite = checked; });
    });
    const srcVertex = makeCheckbox('tt-gar-src-vertexai', 'tt_gemini_retry.source.vertexai', checked => {
        settingsManager.updateSettings(s => { s.sources.vertexai = checked; });
    });
    const srcCustomGemini = makeCheckbox('tt-gar-src-custom-gemini', 'tt_gemini_retry.source.custom_gemini', checked => {
        settingsManager.updateSettings(s => { s.sources.customGemini = checked; });
    });
    const srcDirectGoogle = makeCheckbox('tt-gar-src-direct-google', 'tt_gemini_retry.source.direct_google', checked => {
        settingsManager.updateSettings(s => { s.sources.directGoogleUrl = checked; });
    });
    sourcesGroup.append(srcMakersuite.label, srcVertex.label, srcCustomGemini.label, srcDirectGoogle.label);

    // Triggers group
    const triggersGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    triggersGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.triggers')));
    const trig503 = makeCheckbox('tt-gar-trig-503', 'tt_gemini_retry.trigger.503', checked => {
        settingsManager.updateSettings(s => { s.retryOn.status503 = checked; });
    });
    const trig429 = makeCheckbox('tt-gar-trig-429', 'tt_gemini_retry.trigger.429', checked => {
        settingsManager.updateSettings(s => { s.retryOn.status429 = checked; });
    });
    const trig5xx = makeCheckbox('tt-gar-trig-5xx', 'tt_gemini_retry.trigger.5xx', checked => {
        settingsManager.updateSettings(s => { s.retryOn.status5xx = checked; });
    });
    const trigNetwork = makeCheckbox('tt-gar-trig-network', 'tt_gemini_retry.trigger.network', checked => {
        settingsManager.updateSettings(s => { s.retryOn.networkError = checked; });
    });
    triggersGroup.append(trig503.label, trig429.label, trig5xx.label, trigNetwork.label);

    // Strategy group
    const strategyGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    strategyGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.strategy')));

    const presetRow = make(documentRef, 'div', { class: 'tt-gar-btn-row' });
    const instantPresetBtn = make(documentRef, 'button', { type: 'button', class: 'menu_button tt-gar-btn' }, localize('tt_gemini_retry.preset.instant10'));
    const backoffPresetBtn = make(documentRef, 'button', { type: 'button', class: 'menu_button tt-gar-btn' }, localize('tt_gemini_retry.preset.backoff5'));
    listen(instantPresetBtn, 'click', () => settingsManager.updateSettings(s => Object.assign(s, PRESET_PROFILES.instant10)));
    listen(backoffPresetBtn, 'click', () => settingsManager.updateSettings(s => Object.assign(s, PRESET_PROFILES.backoff5)));
    presetRow.append(instantPresetBtn, backoffPresetBtn);

    const grid = make(documentRef, 'div', { class: 'tt-gar-grid' });
    const maxRetriesField = makeNumberField('tt-gar-max-retries', 'tt_gemini_retry.max_retries', { min: 0, max: 50, step: 1 }, val => {
        settingsManager.updateSettings(s => { s.maxRetries = val; });
    });
    const baseDelayField = makeNumberField('tt-gar-base-delay', 'tt_gemini_retry.base_delay_ms', { min: 0, max: 120000, step: 100 }, val => {
        settingsManager.updateSettings(s => { s.baseDelayMs = val; });
    });
    const multiplierField = makeNumberField('tt-gar-multiplier', 'tt_gemini_retry.backoff_multiplier', { min: 1, max: 5, step: 0.1 }, val => {
        settingsManager.updateSettings(s => { s.backoffMultiplier = val; });
    });
    const maxDelayField = makeNumberField('tt-gar-max-delay', 'tt_gemini_retry.max_delay_ms', { min: 0, max: 300000, step: 500 }, val => {
        settingsManager.updateSettings(s => { s.maxDelayMs = val; });
    });
    const jitterField = makeNumberField('tt-gar-jitter', 'tt_gemini_retry.jitter_ms', { min: 0, max: 10000, step: 50 }, val => {
        settingsManager.updateSettings(s => { s.jitterMs = val; });
    });
    grid.append(maxRetriesField.wrap, baseDelayField.wrap, multiplierField.wrap, maxDelayField.wrap, jitterField.wrap);
    strategyGroup.append(presetRow, grid);

    // Error floor guard group (prevents shujuku false table-filling)
    const guardGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    guardGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.floor_guard')));
    const blockLabel = make(documentRef, 'label', { for: 'tt-gar-block-floor' }, localize('tt_gemini_retry.block_floor_label'));
    const blockSelect = make(documentRef, 'select', { id: 'tt-gar-block-floor', class: 'text_pole' });
    for (const [modeKey, value] of [
        ['all', BLOCK_ERROR_FLOOR_MODES.ALL],
        ['retryable', BLOCK_ERROR_FLOOR_MODES.RETRYABLE],
        ['off', BLOCK_ERROR_FLOOR_MODES.OFF],
    ]) {
        blockSelect.append(make(documentRef, 'option', { value }, localize(`tt_gemini_retry.block_floor.${modeKey}`)));
    }
    listen(blockSelect, 'change', () => {
        settingsManager.updateSettings(s => { s.blockErrorFloorMode = blockSelect.value; });
    });
    const guardHint = make(documentRef, 'small', { class: 'tt-gar-hint' }, localize('tt_gemini_retry.block_floor_hint'));
    guardGroup.append(blockLabel, blockSelect, guardHint);

    // Feedback group
    const feedbackGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    feedbackGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.feedback')));
    const showToastCheck = makeCheckbox('tt-gar-show-toast', 'tt_gemini_retry.show_toast', checked => {
        settingsManager.updateSettings(s => { s.showToast = checked; });
    });
    const debugLogCheck = makeCheckbox('tt-gar-debug-log', 'tt_gemini_retry.debug_log', checked => {
        settingsManager.updateSettings(s => { s.debugLog = checked; });
    });
    feedbackGroup.append(showToastCheck.label, debugLogCheck.label);

    // Stats & recent events group
    const statsGroup = make(documentRef, 'div', { class: 'tt-gar-group' });
    statsGroup.append(make(documentRef, 'h4', { class: 'tt-gar-group-title' }, localize('tt_gemini_retry.group.stats')));
    const statsGrid = make(documentRef, 'div', { class: 'tt-gar-stats' });

    const makeStatCard = (labelKey) => {
        const card = make(documentRef, 'div', { class: 'tt-gar-stat-card' });
        const value = make(documentRef, 'strong', { class: 'tt-gar-stat-val' }, '0');
        const label = make(documentRef, 'span', { class: 'tt-gar-stat-label' }, localize(labelKey));
        card.append(value, label);
        return { card, value };
    };

    const statRecovered = makeStatCard('tt_gemini_retry.stat.recovered');
    const statRetries = makeStatCard('tt_gemini_retry.stat.retries');
    const statExhausted = makeStatCard('tt_gemini_retry.stat.exhausted');
    const statBlocked = makeStatCard('tt_gemini_retry.stat.blocked');
    statsGrid.append(statRecovered.card, statRetries.card, statExhausted.card, statBlocked.card);

    const eventsList = make(documentRef, 'div', { class: 'tt-gar-events' });

    const actionRow = make(documentRef, 'div', { class: 'tt-gar-btn-row' });
    const clearBtn = make(documentRef, 'button', { type: 'button', class: 'menu_button tt-gar-btn' }, localize('tt_gemini_retry.btn.clear_stats'));
    const resetBtn = make(documentRef, 'button', { type: 'button', class: 'menu_button tt-gar-btn' }, localize('tt_gemini_retry.btn.reset'));
    listen(clearBtn, 'click', () => tracker?.clear());
    listen(resetBtn, 'click', () => settingsManager.resetSettings());
    actionRow.append(clearBtn, resetBtn);

    statsGroup.append(statsGrid, eventsList, actionRow);

    content.append(intro, modeBadge, enabledCheck.label, sourcesGroup, triggersGroup, strategyGroup, guardGroup, feedbackGroup, statsGroup);
    root.append(header, content);
    host.append(root);

    function renderSettings(settings) {
        const engineMode = getEngineMode();
        modeBadge.textContent = localize(engineMode === 'invoke' ? 'tt_gemini_retry.mode.invoke' : 'tt_gemini_retry.mode.fetch');
        modeBadge.dataset.mode = engineMode;

        enabledCheck.input.checked = Boolean(settings.enabled);
        srcMakersuite.input.checked = Boolean(settings.sources.makersuite);
        srcVertex.input.checked = Boolean(settings.sources.vertexai);
        srcCustomGemini.input.checked = Boolean(settings.sources.customGemini);
        srcDirectGoogle.input.checked = Boolean(settings.sources.directGoogleUrl);

        trig503.input.checked = Boolean(settings.retryOn.status503);
        trig429.input.checked = Boolean(settings.retryOn.status429);
        trig5xx.input.checked = Boolean(settings.retryOn.status5xx);
        trigNetwork.input.checked = Boolean(settings.retryOn.networkError);

        maxRetriesField.input.value = String(settings.maxRetries);
        baseDelayField.input.value = String(settings.baseDelayMs);
        multiplierField.input.value = String(settings.backoffMultiplier);
        maxDelayField.input.value = String(settings.maxDelayMs);
        jitterField.input.value = String(settings.jitterMs);

        blockSelect.value = settings.blockErrorFloorMode;
        showToastCheck.input.checked = Boolean(settings.showToast);
        debugLogCheck.input.checked = Boolean(settings.debugLog);
    }

    function formatEventLine(event) {
        const time = formatClock(event.timestamp);
        if (event.kind === 'retry') {
            const delay = event.delayMs > 0
                ? localize('tt_gemini_retry.toast.wait_seconds', { seconds: (event.delayMs / 1000).toFixed(event.delayMs >= 1000 ? 1 : 2) })
                : localize('tt_gemini_retry.toast.instant');
            return localize('tt_gemini_retry.event.retry', {
                time,
                source: event.source,
                status: event.status || 'Error',
                attempt: event.attempt,
                maxRetries: event.maxRetries,
                delay,
            });
        }
        if (event.kind === 'recovered') {
            return localize('tt_gemini_retry.event.recovered', {
                time,
                source: event.source,
                attempts: event.attempts,
            });
        }
        if (event.kind === 'exhausted') {
            return localize('tt_gemini_retry.event.exhausted', {
                time,
                source: event.source,
                attempts: event.attempts,
                status: event.status || 'Error',
            });
        }
        return localize('tt_gemini_retry.event.blocked_floor', {
            time,
            source: event.source,
            status: event.status || 'Error',
        });
    }

    function renderStats(snapshot) {
        statRecovered.value.textContent = String(snapshot.recoveredCount);
        statRetries.value.textContent = String(snapshot.totalRetries);
        statExhausted.value.textContent = String(snapshot.exhaustedCount);
        statBlocked.value.textContent = String(snapshot.blockedErrorFloors);

        eventsList.replaceChildren();
        if (!snapshot.recentEvents.length) {
            eventsList.append(make(documentRef, 'div', { class: 'tt-gar-event tt-gar-event--empty' }, localize('tt_gemini_retry.events.empty')));
            return;
        }
        for (const event of snapshot.recentEvents.slice(0, 12)) {
            eventsList.append(make(documentRef, 'div', {
                class: `tt-gar-event tt-gar-event--${event.kind}`,
            }, formatEventLine(event)));
        }
    }

    renderSettings(settingsManager.getSettings());
    if (tracker) renderStats(tracker.getSnapshot());

    const unsubSettings = settingsManager.subscribe(renderSettings);
    const unsubTracker = tracker ? tracker.subscribe(renderStats) : () => {};

    return {
        render: () => {
            renderSettings(settingsManager.getSettings());
            if (tracker) renderStats(tracker.getSnapshot());
        },
        destroy() {
            unsubSettings();
            unsubTracker();
            for (const dispose of disposers.splice(0)) dispose();
            root.remove();
        },
    };
}
