# TT Gemini Auto-Retry（TauriTavern 503 / 429 自动重试 + 防数据库误填表）

专为 **TauriTavern（TT 酒馆）** 打造的 Google AI Studio / Vertex AI 自动重试前端扩展，完全兼容 **ST-Vertex-PayGo**、**JS-Slash-Runner（酒馆助手）** 与 **龙血玄黄·数据库（shujuku）**。

## 核心解决的问题

1. **解决 TT 酒馆普通聊天模式 503 / 429 无法自动重试**
   - TauriTavern 原生普通聊天生成没有重试逻辑，且会把 503/429 包装成 `HTTP 200` 的 `[API 错误]` 文本帧，导致普通酒馆的 `fetch-retry` 类插件完全失效。
   - 本插件直接挂钩 Tauri 原生 `window.__TAURI__.core.invoke`（支持流式与非流式，首字未出前遇到 503/429 自动关闭坏流并无缝重建新流，无需改写 `seq`），并在不可用时自动降级到 `window.fetch` 兜底引擎。
2. **彻底解决 503 后数据库（龙血玄黄 `shujuku`）依然拿报错消息去填表**
   - 原因：TT 酒馆把 503 伪装成 `HTTP 200` 正常 AI 回复写入楼层并派发 `MESSAGE_RECEIVED`，数据库监听到新 AI 楼层后便会调用模型去填表。
   - 方案：
     - **重试成功时**：中间的 503 完全被拦截在底层，上层只看到最终成功的正文，数据库只在真正出正文后填表。
     - **重试耗尽或遇到其他 API 错误时**：默认开启「拦截错误楼层」，将 TT 合成的 `HTTP 200 [API 错误]` 回复转回真实的 HTTP 错误响应（如 `503` / `429`），酒馆弹出红色错误提示而不写入假楼层、不派发 `MESSAGE_RECEIVED`，彻底阻止数据库误填表。
3. **全链路兼容已装插件**
   - **`ST-Vertex-PayGo`**：本插件 `loading_order: 10`（低于 PayGo 的 `50`），且主引擎位于 Tauri `invoke` 层，天然位于 PayGo 之下；完整保留 `service_tier: "flex"` 等附加参数，单楼费用统计与用量账本完全准确。
   - **`JS-Slash-Runner`（酒馆助手）**：助手触发的 `generate` / `generateRaw` 请求自动享有 503/429 重试。
   - **龙血玄黄·数据库（`shujuku`）**：无论是主 API、酒馆连接预设、酒馆转发，还是关闭酒馆转发后的**直连 Google API**，填表请求本身也全部自动享有 503/429 重试。

## 默认配置

- **生效渠道**：`Google AI Studio (makersuite)` + `Google Vertex AI (vertexai)` + `自定义 Gemini 反代` + `直连 Google API`
- **触发错误**：`503`（含 `overloaded` / `high demand` / `UNAVAILABLE`）+ `429`（含 `RESOURCE_EXHAUSTED` / `rate limit`）
- **重试策略**：最多 **10 次**，**0ms 瞬间重试**（面板内可随时切回退避间隔或自定义毫秒数）
- **错误楼层防护**：默认开启「拦截所有 API 错误楼层」

## 安装方法（TauriTavern 桌面端 / 手机端通用）

### 方式一：通过 GitHub 地址一键安装（手机端推荐）

1. 打开 TauriTavern，进入 **扩展程序（🧩） → 安装扩展程序**。
2. 粘贴仓库地址并点击安装：
   ```text
   https://github.com/nineday12345/TT-Gemini-AutoRetry
   ```
3. 安装完成后重启或刷新 TauriTavern，在 **扩展设置** 中展开 **TT Gemini 自动重试（503/429）**，确认顶部状态徽章显示：
   > `运行模式：Tauri 原生 Invoke 引擎 + 错误楼层守卫`

### 方式二：本地文件夹手动安装

将本目录整个复制到 TauriTavern 数据目录下的第三方扩展目录中（任选其一）：

```text
# 全局扩展目录（推荐）
<TauriTavern 数据目录>/extensions/third-party/tt-gemini-auto-retry/

# 或当前用户目录
<TauriTavern 数据目录>/default-user/extensions/tt-gemini-auto-retry/
```
（可在 TauriTavern 设置中查看数据目录路径；确保 `manifest.json` 和 `index.js` 直接位于 `tt-gemini-auto-retry` 文件夹内。）

## 运行测试

```bash
npm test
```
