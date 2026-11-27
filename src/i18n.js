const BUNDLED_STRINGS = Object.freeze({
    'zh-cn': {
        'tt_gemini_retry.title': 'TT Gemini 自动重试（503/429）',
        'tt_gemini_retry.subtitle': '专为 TauriTavern 的 Google AI Studio / Vertex AI 设计，兼容 ST-Vertex-PayGo、酒馆助手与龙血玄黄数据库。',
        'tt_gemini_retry.mode.invoke': '运行模式：Tauri 原生 Invoke 引擎 + 错误楼层守卫',
        'tt_gemini_retry.mode.fetch': '运行模式：Fetch 兜底引擎 + 错误楼层守卫',
        'tt_gemini_retry.enabled': '启用自动重试与错误楼层防护',
        'tt_gemini_retry.group.sources': '生效渠道',
        'tt_gemini_retry.source.makersuite': 'Google AI Studio (makersuite)',
        'tt_gemini_retry.source.vertexai': 'Google Vertex AI (vertexai)',
        'tt_gemini_retry.source.custom_gemini': '自定义 / OpenCode 的 Gemini 格式反代',
        'tt_gemini_retry.source.direct_google': '直连 Google API（如数据库关闭酒馆转发时的直连）',
        'tt_gemini_retry.group.triggers': '触发重试的错误类型',
        'tt_gemini_retry.trigger.503': '503（模型过载 / 高负载 / UNAVAILABLE）',
        'tt_gemini_retry.trigger.429': '429（请求频率限制 / RESOURCE_EXHAUSTED）',
        'tt_gemini_retry.trigger.5xx': '其他服务端临时错误（500 / 502 / 504 / 408）',
        'tt_gemini_retry.trigger.network': '网络超时 / 连接中断',
        'tt_gemini_retry.group.strategy': '重试策略',
        'tt_gemini_retry.preset.instant10': '预设：瞬间重试 10 次',
        'tt_gemini_retry.preset.backoff5': '预设：退避重试 5 次（2s 起）',
        'tt_gemini_retry.max_retries': '最大重试次数（0~50）',
        'tt_gemini_retry.base_delay_ms': '基础间隔（毫秒，0 = 瞬间重试）',
        'tt_gemini_retry.backoff_multiplier': '指数退避倍率（1 = 固定间隔）',
        'tt_gemini_retry.max_delay_ms': '最大退避上限（毫秒）',
        'tt_gemini_retry.jitter_ms': '随机抖动（毫秒，0 = 关闭）',
        'tt_gemini_retry.group.floor_guard': '防数据库误填表（拦截错误楼层）',
        'tt_gemini_retry.block_floor_label': '遇到 TT 合成的 [API 错误] 回复时',
        'tt_gemini_retry.block_floor.all': '拦截所有 API 错误楼层，改为真实报错弹窗（推荐，彻底防止龙血玄黄等数据库误填表）',
        'tt_gemini_retry.block_floor.retryable': '仅在 503/429 等可重试错误耗尽后拦截错误楼层',
        'tt_gemini_retry.block_floor.off': '关闭（保留 TT 原生把 [API 错误] 写进聊天楼层的行为）',
        'tt_gemini_retry.block_floor_hint': 'TT 酒馆原生会把 503 伪装成 HTTP 200 的 [API 错误] 文本写入聊天楼层，导致数据库收到 MESSAGE_RECEIVED 后拿报错文本去填表。开启此项可彻底阻断误填表。',
        'tt_gemini_retry.group.feedback': '提示与调试',
        'tt_gemini_retry.show_toast': '显示单条覆盖式重试提示（不刷屏）',
        'tt_gemini_retry.debug_log': '在控制台输出详细调试日志',
        'tt_gemini_retry.group.stats': '本次会话统计与最近记录',
        'tt_gemini_retry.stat.recovered': '成功挽回',
        'tt_gemini_retry.stat.retries': '累计重试',
        'tt_gemini_retry.stat.exhausted': '耗尽失败',
        'tt_gemini_retry.stat.blocked': '已防误填表',
        'tt_gemini_retry.btn.clear_stats': '清空记录',
        'tt_gemini_retry.btn.reset': '恢复默认',
        'tt_gemini_retry.events.empty': '暂无重试或拦截记录。',
        'tt_gemini_retry.event.retry': '[{time}] {source} 遇到 {status}，第 {attempt}/{maxRetries} 次重试（{delay}）',
        'tt_gemini_retry.event.recovered': '[{time}] {source} 第 {attempts} 次重试成功恢复',
        'tt_gemini_retry.event.exhausted': '[{time}] {source} 重试 {attempts} 次后仍失败（{status}）',
        'tt_gemini_retry.event.blocked_floor': '[{time}] 已拦截 {source} 的错误楼层（{status}），防止数据库误填表',
        'tt_gemini_retry.toast.instant': '瞬间重试',
        'tt_gemini_retry.toast.wait_seconds': '等待 {seconds}s',
        'tt_gemini_retry.toast.retrying': '{source} 返回 {status}，第 {attempt}/{maxRetries} 次重试（{delay}）…',
        'tt_gemini_retry.toast.recovered': '{source} 在第 {attempts} 次重试后成功恢复',
        'tt_gemini_retry.toast.exhausted': '{source} 连续重试 {attempts} 次仍返回 {status}，已停止重试',
    },
    'zh-tw': {
        'tt_gemini_retry.title': 'TT Gemini 自動重試（503/429）',
        'tt_gemini_retry.subtitle': '專為 TauriTavern 的 Google AI Studio / Vertex AI 設計，相容 ST-Vertex-PayGo、酒館助手與龍血玄黃資料庫。',
        'tt_gemini_retry.mode.invoke': '運行模式：Tauri 原生 Invoke 引擎 + 錯誤樓層守衛',
        'tt_gemini_retry.mode.fetch': '運行模式：Fetch 備援引擎 + 錯誤樓層守衛',
        'tt_gemini_retry.enabled': '啟用自動重試與錯誤樓層防護',
        'tt_gemini_retry.group.sources': '生效管道',
        'tt_gemini_retry.source.makersuite': 'Google AI Studio (makersuite)',
        'tt_gemini_retry.source.vertexai': 'Google Vertex AI (vertexai)',
        'tt_gemini_retry.source.custom_gemini': '自訂 / OpenCode 的 Gemini 格式反代',
        'tt_gemini_retry.source.direct_google': '直連 Google API（如資料庫關閉酒館轉發時的直連）',
        'tt_gemini_retry.group.triggers': '觸發重試的錯誤類型',
        'tt_gemini_retry.trigger.503': '503（模型過載 / 高負載 / UNAVAILABLE）',
        'tt_gemini_retry.trigger.429': '429（請求頻率限制 / RESOURCE_EXHAUSTED）',
        'tt_gemini_retry.trigger.5xx': '其他伺服器端臨時錯誤（500 / 502 / 504 / 408）',
        'tt_gemini_retry.trigger.network': '網路逾時 / 連線中斷',
        'tt_gemini_retry.group.strategy': '重試策略',
        'tt_gemini_retry.preset.instant10': '預設：瞬間重試 10 次',
        'tt_gemini_retry.preset.backoff5': '預設：退避重試 5 次（2s 起）',
        'tt_gemini_retry.max_retries': '最大重試次數（0~50）',
        'tt_gemini_retry.base_delay_ms': '基礎間隔（毫秒，0 = 瞬間重試）',
        'tt_gemini_retry.backoff_multiplier': '指數退避倍率（1 = 固定間隔）',
        'tt_gemini_retry.max_delay_ms': '最大退避上限（毫秒）',
        'tt_gemini_retry.jitter_ms': '隨機抖動（毫秒，0 = 關閉）',
        'tt_gemini_retry.group.floor_guard': '防資料庫誤填表（攔截錯誤樓層）',
        'tt_gemini_retry.block_floor_label': '遇到 TT 合成的 [API 錯誤] 回覆時',
        'tt_gemini_retry.block_floor.all': '攔截所有 API 錯誤樓層，改為真實報錯彈窗（推薦，徹底防止資料庫誤填表）',
        'tt_gemini_retry.block_floor.retryable': '僅在 503/429 等可重試錯誤耗盡後攔截錯誤樓層',
        'tt_gemini_retry.block_floor.off': '關閉（保留 TT 原生將 [API 錯誤] 寫進聊天樓層的行為）',
        'tt_gemini_retry.block_floor_hint': 'TT 酒館原生會把 503 偽裝成 HTTP 200 的 [API 錯誤] 文字寫入聊天樓層，導致資料庫收到 MESSAGE_RECEIVED 後拿報錯文字去填表。開啟此項可徹底阻斷誤填表。',
        'tt_gemini_retry.group.feedback': '提示與除錯',
        'tt_gemini_retry.show_toast': '顯示單條覆蓋式重試提示（不洗版）',
        'tt_gemini_retry.debug_log': '在主控台輸出詳細除錯日誌',
        'tt_gemini_retry.group.stats': '本次工作階段統計與最近紀錄',
        'tt_gemini_retry.stat.recovered': '成功挽回',
        'tt_gemini_retry.stat.retries': '累計重試',
        'tt_gemini_retry.stat.exhausted': '耗盡失敗',
        'tt_gemini_retry.stat.blocked': '已防誤填表',
        'tt_gemini_retry.btn.clear_stats': '清空紀錄',
        'tt_gemini_retry.btn.reset': '恢復預設',
        'tt_gemini_retry.events.empty': '尚無重試或攔截紀錄。',
        'tt_gemini_retry.event.retry': '[{time}] {source} 遇到 {status}，第 {attempt}/{maxRetries} 次重試（{delay}）',
        'tt_gemini_retry.event.recovered': '[{time}] {source} 第 {attempts} 次重試成功恢復',
        'tt_gemini_retry.event.exhausted': '[{time}] {source} 重試 {attempts} 次後仍失敗（{status}）',
        'tt_gemini_retry.event.blocked_floor': '[{time}] 已攔截 {source} 的錯誤樓層（{status}），防止資料庫誤填表',
        'tt_gemini_retry.toast.instant': '瞬間重試',
        'tt_gemini_retry.toast.wait_seconds': '等待 {seconds}s',
        'tt_gemini_retry.toast.retrying': '{source} 返回 {status}，第 {attempt}/{maxRetries} 次重試（{delay}）…',
        'tt_gemini_retry.toast.recovered': '{source} 在第 {attempts} 次重試後成功恢復',
        'tt_gemini_retry.toast.exhausted': '{source} 連續重試 {attempts} 次仍返回 {status}，已停止重試',
    },
    en: {
        'tt_gemini_retry.title': 'TT Gemini Auto-Retry (503/429)',
        'tt_gemini_retry.subtitle': 'Built for Google AI Studio & Vertex AI on TauriTavern. Compatible with ST-Vertex-PayGo, JS-Slash-Runner, and database extensions.',
        'tt_gemini_retry.mode.invoke': 'Engine: Tauri Native Invoke + Error-Floor Guard',
        'tt_gemini_retry.mode.fetch': 'Engine: Fetch Fallback + Error-Floor Guard',
        'tt_gemini_retry.enabled': 'Enable auto-retry and error-floor guard',
        'tt_gemini_retry.group.sources': 'Target Providers',
        'tt_gemini_retry.source.makersuite': 'Google AI Studio (makersuite)',
        'tt_gemini_retry.source.vertexai': 'Google Vertex AI (vertexai)',
        'tt_gemini_retry.source.custom_gemini': 'Custom / OpenCode Gemini proxy',
        'tt_gemini_retry.source.direct_google': 'Direct Google API URLs (e.g. database direct mode)',
        'tt_gemini_retry.group.triggers': 'Retryable Errors',
        'tt_gemini_retry.trigger.503': '503 (Overloaded / High Demand / UNAVAILABLE)',
        'tt_gemini_retry.trigger.429': '429 (Rate Limited / RESOURCE_EXHAUSTED)',
        'tt_gemini_retry.trigger.5xx': 'Other transient 5xx / 408 (500 / 502 / 504)',
        'tt_gemini_retry.trigger.network': 'Network timeout / connection reset',
        'tt_gemini_retry.group.strategy': 'Retry Strategy',
        'tt_gemini_retry.preset.instant10': 'Preset: Instant 10x',
        'tt_gemini_retry.preset.backoff5': 'Preset: Backoff 5x (2s)',
        'tt_gemini_retry.max_retries': 'Max retries (0–50)',
        'tt_gemini_retry.base_delay_ms': 'Base delay (ms, 0 = instant retry)',
        'tt_gemini_retry.backoff_multiplier': 'Backoff multiplier (1 = fixed)',
        'tt_gemini_retry.max_delay_ms': 'Max delay cap (ms)',
        'tt_gemini_retry.jitter_ms': 'Random jitter (ms, 0 = off)',
        'tt_gemini_retry.group.floor_guard': 'Database False Table-Fill Guard',
        'tt_gemini_retry.block_floor_label': 'When TT synthesizes an [API Error] message',
        'tt_gemini_retry.block_floor.all': 'Block all synthetic error floors and show a real API error toast (Recommended)',
        'tt_gemini_retry.block_floor.retryable': 'Only block after 503/429 retryable errors are exhausted',
        'tt_gemini_retry.block_floor.off': 'Off (keep TT default [API Error] chat bubble)',
        'tt_gemini_retry.block_floor_hint': 'TauriTavern converts 503 failures into HTTP 200 [API Error] chat replies, which fires MESSAGE_RECEIVED and tricks database plugins into filling tables from error text.',
        'tt_gemini_retry.group.feedback': 'Notifications & Debug',
        'tt_gemini_retry.show_toast': 'Show single replaceable retry progress toast',
        'tt_gemini_retry.debug_log': 'Verbose console debug logging',
        'tt_gemini_retry.group.stats': 'Session Stats & Recent Activity',
        'tt_gemini_retry.stat.recovered': 'Recovered',
        'tt_gemini_retry.stat.retries': 'Retries',
        'tt_gemini_retry.stat.exhausted': 'Exhausted',
        'tt_gemini_retry.stat.blocked': 'Floors Blocked',
        'tt_gemini_retry.btn.clear_stats': 'Clear',
        'tt_gemini_retry.btn.reset': 'Reset Defaults',
        'tt_gemini_retry.events.empty': 'No retry or guard events recorded yet.',
        'tt_gemini_retry.event.retry': '[{time}] {source} got {status}, retry {attempt}/{maxRetries} ({delay})',
        'tt_gemini_retry.event.recovered': '[{time}] {source} recovered after {attempts} retry attempt(s)',
        'tt_gemini_retry.event.exhausted': '[{time}] {source} failed after {attempts} retries ({status})',
        'tt_gemini_retry.event.blocked_floor': '[{time}] Blocked {source} error floor ({status}) to prevent false DB fill',
        'tt_gemini_retry.toast.instant': 'instant',
        'tt_gemini_retry.toast.wait_seconds': 'wait {seconds}s',
        'tt_gemini_retry.toast.retrying': '{source} returned {status}, retry {attempt}/{maxRetries} ({delay})...',
        'tt_gemini_retry.toast.recovered': '{source} succeeded on retry #{attempts}',
        'tt_gemini_retry.toast.exhausted': '{source} still returned {status} after {attempts} retries',
    },
});

function detectLocale(target = globalThis) {
    const candidates = [
        target.localStorage?.getItem?.('language'),
        target.document?.documentElement?.lang,
        target.navigator?.language,
    ];
    for (const raw of candidates) {
        const value = String(raw ?? '').trim().toLowerCase();
        if (!value) continue;
        if (value.startsWith('zh-tw') || value.startsWith('zh-hk') || value.startsWith('zh-hant')) return 'zh-tw';
        if (value.startsWith('zh')) return 'zh-cn';
        if (value.startsWith('en')) return 'en';
    }
    return 'zh-cn';
}

function interpolate(template, params) {
    if (!params || typeof params !== 'object') return template;
    return String(template).replace(/\{(\w+)\}/g, (match, key) =>
        Object.prototype.hasOwnProperty.call(params, key) ? String(params[key]) : match);
}

export function createLocalizer({ target = globalThis, translate = null } = {}) {
    return function localize(key, params = null) {
        const locale = detectLocale(target);
        const dict = BUNDLED_STRINGS[locale] ?? BUNDLED_STRINGS['zh-cn'];
        const fallback = dict[key] ?? BUNDLED_STRINGS['zh-cn'][key] ?? BUNDLED_STRINGS.en[key] ?? key;

        let resolved = fallback;
        if (typeof translate === 'function') {
            try {
                const translated = translate(fallback, key);
                if (typeof translated === 'string' && translated.trim()) {
                    resolved = translated;
                }
            } catch {
                // Fall back to bundled string.
            }
        }
        return interpolate(resolved, params);
    };
}
