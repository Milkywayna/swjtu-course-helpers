# OCS Desktop（OCS 网课助手桌面端）自定义用户脚本集成指南

> **调研基准版本（直接核验自官方源码）**：
> - `ocsjs/ocs-desktop`：`v3.14.1`（`packages/app`、`packages/common`、`packages/web`）
> - `ocsjs/ocsjs`：`@ocsjs/scripts v5.0.0`（`packages/scripts`）
> - 锁定内置扩展（`packages/app/resources/extensions/extensions.lock.json`）：
>   - **ScriptCat 脚本猫** `v1.5.1`（GPL-3.0）
>   - **Tampermonkey 油猴** `v5.5.1`（GPL-3.0）
> - 目标站点：`https://yhxt.swjtu.edu.cn/study/teaching-classroom`（扬华学堂）

---

## 1. OCS Desktop 如何加载与运行第三方自定义脚本

### 1.1 运行架构：无自研脚本引擎，托管给内置 ScriptCat / Tampermonkey

OCS Desktop 本身**不提供**专有的 GM 运行时或内置脚本执行引擎；它基于 Electron + Playwright（`playwright-core` `chromium.launchPersistentContext`）管理独立的浏览器分身（profile），并在构建期将 **ScriptCat 1.5.1** 与 **Tampermonkey 5.5.1** 两款 MV3 扩展打包进 `asar`（可在软件左侧「应用中心」切换/管理），运行时通过 `--load-extension` / `--disable-extensions-except` 侧载到受管浏览器中。

每次启动浏览器分身时，OCS Desktop 按固定阶段自动执行内置系统流程（`packages/app/src/scripts/system/index.ts`）：

| 阶段 | 程序 | 顺序 | 实际行为 |
| --- | --- | --- | --- |
| `launch`（关键路径） | `system:extension-dev-mode` | 10 | 自动打开 `chrome://extensions/` 并开启「开发者模式」（MV3 侧载必需） |
| `launch`（关键路径） | `system:userscript-permission` | 20 | 穿透 Shadow DOM 为全部侧载扩展开启「允许用户脚本 / Allow User Scripts」（`chrome.userScripts` 权限开关；未开启时扩展不拦截 `.user.js` 导航） |
| `launch`（关键路径） | `system:extension-verify` | — | 检测扩展 Service Worker 是否正常启动 |
| `post`（后台） | `system:userscript-installer` | 10 | 读取软件「用户脚本」列表构造安装 URL，在新标签页触发扩展拦截安装并自动点击确认按钮（ScriptCat `/src/install.html` `[data-testid="install-primary"]`；Tampermonkey `/ask.html` 或 `/install.html` `.ask_action_buttons input[type="button"]`），将已安装脚本名写入 `<userDataDir>/.ocs-scripts-managed.json` |
| `post`（后台） | `system:extension-homepage` | — | 自动关闭扩展首次弹出的欢迎/更新页 |
| `post`（后台） | `system:userscript-sync` | 30 | 以 OCS 桌面端「用户脚本」列表为权威源，按**精确 `@name` 匹配**同步启停状态，并删除「存在于 `.ocs-scripts-managed.json` 但已从桌面端列表移除」的脚本；**用户在浏览器扩展里手动安装的脚本不在该清单内，不会被自动删除** |

### 1.2 支持的三种导入方式对比

| 方式 | 入口 | 本地文件自动重载 | 适用场景 |
| --- | --- | --- | --- |
| **A. OCS 桌面端「用户脚本 → + 添加本地脚本」（推荐）** | 桌面端左侧「用户脚本」页 | **是**：`filterScriptsNeedingInstall()` 对 `isLocalScript` **每次启动都会强制重新安装**（忽略版本号比较），改完本地 `.user.js` 后重启对应浏览器分身即可生效 | 开发调试与长期管理，多浏览器分身统一分发 |
| **B. OCS 桌面端「用户脚本 → + 添加网络脚本」** | 桌面端左侧「用户脚本」页（`http(s)://...user.js`） | 否（按 `@version` 或「强制安装脚本」开关触发；优先检查 `.meta.js`，404/403 时回退拉取完整 `.user.js`） | 脚本已托管在 GitHub / Gitee / 自建 HTTP 服务时 |
| **C. 受管浏览器内 ScriptCat / Tampermonkey 面板手动导入** | 浏览器右上角扩展图标 → 管理面板 / 仪表盘 | 否（需手动保存或更新） | 单分身快速试跑，或不希望被 OCS `userscript-sync` 按 `@name` 管理的场景 |

**本地脚本代理机制（方式 A 底层细节）**：
- 扩展无法直接拦截 `file://` URL，因此桌面端启动时会通过内置本地 HTTP 服务（默认端口 `15319`）代理本地文件：
  ```text
  http://localhost:15319/api/local-userscript/<encodedFilename>.user.js?path=<encodedLocalPath>
  ```
- 路径段末尾必须带 `.user.js`（ScriptCat 1.5+ / Tampermonkey 5.5+ 仅拦截路径以 `.user.js` 结尾的导航）。
- `isAllowedUserscriptPath()`（`packages/app/src/utils/server.security.ts`）校验白名单：仅放行扩展名严格为 `.user.js` 且已通过「添加本地脚本」注册的路径（Linux 区分大小写，Windows/macOS 忽略大小写）。

---

## 2. `==UserScript==` 元数据头部与解析要求（关键坑点）

### 2.1 OCS Desktop 自身解析器正则约束（必须遵守）

`packages/web/src/utils/user-scripts.ts` 与 `script-version.ts` 使用以下正则解析脚本头部：

```js
// 1. 头部块匹配
const metadata = text.match(/\/\/\s+==UserScript==([\s\S]+)\/\/\s+==\/UserScript==/)?.[1] || '';
// 2. 单行字段匹配
const lines = metadata.match(/\/\/\s+@(.+?)\s+(.*?)(?:\n|$)/g) || [];
// 3. 键值切分
const words = line.match(/[\S]+/g) || [];
const key = (words[1] || '').replace('@', '');
const value = words.slice(2).join(' ');
```

由此产生的**硬性要求**：
1. **文件后缀必须是 `.user.js`**（文件选择对话框过滤器 `extensions: ['user.js']`，服务端白名单要求 `endsWith('.user.js')`）。
2. **`//` 与 `==UserScript==` / `==/UserScript==` / `@key` 之间必须至少有一个空格**（`\/\/\s+`）。写成 `//==UserScript==` 或 `//@name` 会直接报错：`脚本格式不正确，请选择能够解析的用户脚本。`。
3. **`@key` 与值之间必须至少有一个空格**，且编码建议为 **UTF-8（无 BOM）**，换行使用 LF 或 CRLF 均可。
4. **桌面端实际提取的字段**：`@name`、`@version`、`@description`、`@author`、`@license`（其中 `@name` 最为关键）。
5. **`@name` 必须唯一且首尾无多余空白**：
   - `system:userscript-sync` 在 ScriptCat（`a[href*="/script/editor/"]`）和 Tampermonkey（`.script_name`）中均用 `(textContent || '').trim() === scriptName` 精确匹配脚本。
   - 若与官方脚本或其它脚本重名，桌面端会弹出冲突警告，且启停状态同步与删除操作会互相干扰。
   - 若本地修改了脚本功能，**仍建议递增 `@version`**（尽管 `isLocalScript` 每次启动都会重装，但版本号便于用户在扩展安装确认页核对）。

### 2.2 推荐的用户脚本头部模板

```js
// ==UserScript==
// @name         西南交通大学扬华学堂自动连播助手
// @namespace    https://yhxt.swjtu.edu.cn/
// @version      1.0.0
// @description  用于 OCS Desktop / ScriptCat / Tampermonkey 的扬华学堂教学课堂视频自动播放与连播辅助脚本
// @author       local
// @license      MIT
// @match        https://yhxt.swjtu.edu.cn/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @grant        unsafeWindow
// ==/UserScript==
```

各字段兼容性说明：

| 字段 | 建议与原因 |
| --- | --- |
| `@match` | 推荐 `https://yhxt.swjtu.edu.cn/*`（**不要只写精确的 `/study/teaching-classroom`**），否则从登录页或课程列表通过 SPA 路由跳入课堂页时脚本不会注入；脚本内部再判断 `location.pathname` 是否进入课堂页。 |
| `@run-at` | 常规 DOM 监控/控制面板用 `document-idle`（或 `document-end`）；仅当必须在页面脚本执行前 hook `visibilitychange` / `document.hidden` 等 API 时才改为 `document-start`（且 UI 挂载需等待 `document.body` 就绪）。 |
| `@noframes` | **先以 `docs/site-analysis.md` 核验视频播放器是否位于 `<iframe>` 内为准**：若不在 iframe 内，可加 `@noframes` 防止重复注入；若视频在 iframe 内，**不要加 `@noframes`**，改为在脚本内用 `if (window.top === window.self)` 限制浮动控制面板仅在顶层窗口渲染。即便不使用 iframe，顶层窗口守卫也建议保留。 |
| `GM_getValue` / `GM_setValue` | ScriptCat 1.5.1 与 Tampermonkey 5.5.1 均原生支持，用于持久化面板折叠状态、拖拽位置、倍速、静音、自动连播等配置。 |
| `GM_addStyle` | 两者均支持，但若控制面板使用 **Shadow DOM** 隔离样式，需把 `<style>` 直接写入 ShadowRoot（`GM_addStyle` 只能写入主文档 light DOM，无法作用于 Shadow DOM 内部）。 |
| `GM_registerMenuCommand` | 两者均支持，建议提供「显示/隐藏控制面板」「重置面板位置」「切换自动连播」菜单项，防止面板被拖出可视区后无法找回。 |
| `GM_notification` | 两者均支持（依赖浏览器通知权限），可用于测验/验证码/需要人工介入时辅助提醒；但**不可作为唯一提醒通道**，必须配合页内显著提示条或标题闪烁。 |
| `unsafeWindow` | 仅在需要访问宿主页面 JS 对象或拦截宿主 `history.pushState` / 媒体逻辑时使用；纯 DOM 操作尽量避免强依赖 `unsafeWindow`。注意：只要声明了任一非 `none` 的 `@grant`，脚本就运行在扩展沙箱中，直接改写 `window.history.pushState` **不会**影响宿主页面 SPA 路由。 |

---

## 3. OCS Desktop Playwright / Chromium 运行环境特性与避坑

以下全部核验自 `packages/app/src/worker/index.ts` 与 `packages/common/src/constants.ts`：

### 3.1 浏览器内核与启动参数

- **Windows 浏览器主版本上限**：`SUPPORTED_BROWSER_MAX_MAJOR = 137`。超过 137 版本的 Chrome/Edge 会被 worker 拦截（无法通过 `--load-extension` 自动加载脚本管理器），需使用 OCS Desktop 提供的内置浏览器。
- **默认启动配置**：
  - `headless: false`、`viewport: null`（真实窗口尺寸，无固定视口裁剪）
  - `locale: 'zh-CN'`（默认值）
  - `ignoreHTTPSErrors: true`、`acceptDownloads: true`
  - `ignoreDefaultArgs: ['--disable-extensions', '--enable-automation']`
  - `args`: `--window-position=0,0`、`--no-first-run`、`--no-default-browser-check`、`--allow-file-access-from-files`、`--load-extension=...`、`--disable-extensions-except=...`（Linux 下额外加 `--no-sandbox`、`--disable-setuid-sandbox` 与 ozone 平台参数）
- **反检测注入**：worker 通过 `addInitScript` 注入了 `Object.defineProperty(navigator, "webdriver", { get: () => false })`。

### 3.2 自动播放（Autoplay）与静音策略（重要）

| 设置项 | 默认状态 | 对视频脚本的影响 |
| --- | --- | --- |
| Playwright 默认 `--mute-audio` | **保留启用**（未在 `ignoreDefaultArgs` 中移除） | 浏览器进程级音频默认静音，但这**不等于**满足 DOM `video.muted = true` 的 autoplay 策略校验。 |
| `增强模式（实验性）`（`browser_enhancement`） | **默认关闭** | 关闭时**不会**传入 `--autoplay-policy=no-user-gesture-required`，因此非静音 `video.play()` 在无用户手势时仍会被 Chromium 拒绝（抛 `NotAllowedError`）。**脚本必须主动将 `<video>` 设为 `video.muted = true`（或提供“静音自动播放”默认开关），并在 `play()` reject 时降级重试与提示用户点击页面。** |
| 开启「增强模式」后 | 用户手动开启（最多并发 4 个浏览器） | 额外注入 `--disable-background-timer-throttling`、`--disable-renderer-backgrounding`、`--disable-backgrounding-occluded-windows`、`--disable-ipc-flooding-protection`、`--autoplay-policy=no-user-gesture-required`，并在顶层窗口创建 1Hz / `gain=0` 的静音 `AudioContext` 保活，防止后台标签页定时器降频至 1s/次与冻结。 |

> **脚本设计建议**：
> - 不要依赖用户一定开启「增强模式」：默认静音播放以保证所有环境下 `video.play()` 成功；对轮询/心跳检测做好对后台节流（`>= 1s` 抖动）的容忍度，切忌依赖高频 `setInterval(100ms)` 推进核心状态机（优先监听 `<video>` 的 `ended` / `pause` / `timeupdate` / `error` 事件 + `>= 1000ms` 兜底巡检）。

### 3.3 原生弹窗（`alert` / `confirm` / `prompt`）会被自动吞掉

`handlePageDialogs()`（`worker/index.ts` L1701）逻辑如下：
- **默认（设置中的「原生弹窗」`enable_dialog` 关闭）**：Playwright 监听 `page.on('dialog')` 并立即执行 `dialog.accept(dialog.defaultValue())`。
- **后果**：脚本**绝不能**调用 `window.alert()` / `confirm()` / `prompt()` 来通知用户（如遇到测验、验证码、播放异常暂停），它们会被瞬间自动确认且用户看不到！
- **正确做法**：全部提醒统一使用**页内自定义 DOM 横幅/提示气泡**（可配 `document.title` 闪烁和可选的 `GM_notification`）。

### 3.4 多标签页、下载、`window.open` 与 SPA 路由

- **关闭所有标签页会自动退出浏览器**：`watchNoPagesAutoClose` 每 100ms 检查 `browser.pages().length === 0`，避免脚本主动调用 `window.close()` 关掉最后一个页面。
- **新窗口 / `window.open`**：OCS 会监听 `browser.on('page')` 更新侧边预览列表；若站内打开新标签页播放视频，`@match https://yhxt.swjtu.edu.cn/*` 可确保新页同样注入脚本。注意：浏览器弹出拦截可能阻止非用户手势触发的 `window.open()`，尽量在当前页点击目录项切课，而不是靠 `window.open`。
- **SPA 路由监听**：在存在 `@grant` 沙箱时，`window.history.pushState` 与宿主页面不共享；建议组合使用 `window.addEventListener('popstate', ...)`、`window.addEventListener('hashchange', ...)` 与轻量 `setInterval(() => checkUrlChange(), 800)` 检测路由变化，确保从首页/章节列表切换到 `teaching-classroom` 或同页切课都能正确重绑监听器。
- **下载拦截**：`handlePageDownload` 显式放过 `.user.js` 结尾的 URL（交给脚本管理器接管）；普通 HTTP(S) 下载会被取消并转发到系统默认浏览器（除非关闭「文件下载优化」）。

### 3.5 ScriptCat 1.5.1 与 Tampermonkey 5.5.1 行为差异提醒

| 差异点 | ScriptCat 1.5.1 | Tampermonkey 5.5.1 | 编写建议 |
| --- | --- | --- | --- |
| 安装页路径 | 同标签页 `declarativeNetRequest` 重定向到 `/src/install.html` | 弹出 `/ask.html`（旧版 `/install.html`） | 安装 URL 路径必须以 `.user.js` 结尾 |
| 本地脚本直接打开 `file://` | 受 Chrome 扩展「允许访问文件网址」限制 | 同左 | 优先走 OCS 桌面端「添加本地脚本」（走 localhost HTTP 代理）或手动粘贴源码 |
| 后台同步匹配选择器 | `a[href*="/script/editor/"]` | `tr.script .script_name` | 均以 `.trim()` 后的精确 `@name` 匹配 |
| CSP 与样式注入 | `GM_addStyle` 正常可用 | `GM_addStyle` 正常可用 | 对控制面板使用 `attachShadow({ mode: 'open' })` + 内联 `<style>`，彻底免疫宿主站点 CSS 与 CSP 干扰 |
| 首次打开管理页 | 有「欢迎使用脚本猫」导览弹窗（OCS 会自动写 `localStorage.firstUse='false'` 跳过） | 默认打开 `options.html#nav=dashboard` | 无影响 |

---

## 4. 是否使用 OCS 全局 API 与 UI/z-index 防冲突规范

### 4.1 结论：必须编写完全自包含的脚本，不要依赖 `window.OCS`

核验 `ocsjs/ocsjs`（`packages/scripts/src/index.ts`、`packages/scripts/src/projects/`）：
- OCS 官方内置支持的站点工程仅有：`ZHSProject`（智慧树）、`CXProject`（超星）、`IcveMoocProject`（智慧职教 MOOC）、`ZJYProject`（职教云）、`ICourseProject`（中国大学 MOOC）、`YKTProject`（雨课堂）、`CommonProject`、`BackgroundProject`，**不包含 `yhxt.swjtu.edu.cn`（西南交大扬华学堂）**。
- `window.OCS` 是 `@ocsjs/scripts` 的 UMD 导出（主要用于文档站预览其 `Gui` 工具），**不会**作为公共跨脚本 API 保证注入到任意第三方用户脚本沙箱中。
- 因此，本脚本应设计为 **100% 独立自包含的用户脚本**，自带轻量、可拖拽、可折叠的控制面板与本地配置存储，可在 **OCS Desktop（ScriptCat / Tampermonkey）及普通桌面浏览器**中零依赖独立运行。

### 4.2 OCS 官方脚本内置面板的 DOM 与 `z-index`（实测自 `packages/scripts/assets/css/style.css`）

若用户在同一浏览器分身中**同时启用**了 OCS 官方脚本和本自定义脚本，需避开以下元素名、类名、位置与层级：

| OCS 元素 / 选择器 | 默认位置 | `z-index` |
| --- | --- | --- |
| `container-element`（主悬浮窗） | `position: fixed; top: 10%; left: 10%; min-width: 300px;` | `99999` |
| `.edge-drop-zone`（边缘吸附热区） | `position: fixed; top: 0; bottom: 0; width: 100px;` | `99998` |
| `message-element.message-viewport-top`（顶部气泡） | `position: fixed; top: 12px; left: 50%;` | `99999` |
| `.dropdown-content`（下拉面板） | — | `999` |
| `.modal-wrapper`（弹窗遮罩） | `position: fixed; top: 0; left: 0; width: 100%; height: 100%;` | `9999999` |
| `modal-element`（弹窗本体） | `position: absolute; top: 50%; left: 50%;` | `99999999999`（Chromium 实际钳制到 `2147483647`） |
| `.tooltip-container`（全局 tooltip） | — | `99999999999999`（Chromium 实际钳制到 `2147483647`） |

**OCS 使用的自定义标签与通用类名（务必避开）**：
- 标签：`container-element`、`header-element`、`modal-element`、`message-element`
- 类名：`.base-style-button`、`.base-style-button-secondary`、`.base-style-switch`、`.dropdown-content`、`.modal-wrapper`、`.tooltip-container`、`.edge-drop-zone`、`.notes`、`.secondary`

### 4.3 推荐防冲突面板规范

1. **宿主容器 + Shadow DOM 隔离**：挂载唯一节点 `<div id="swjtu-yhxt-helper-root">`，使用 `attachShadow({ mode: 'open' })`，所有 HTML、CSS 全部封装在 ShadowRoot 内，禁止向主文档写入未加前缀的全局样式或通用类名。
2. **默认停靠位置错开**：OCS 主面板默认在左上角（`top: 10%; left: 10%`），本脚本面板默认停靠在**右侧**（如 `top: 88px; right: 20px;` 或右下角 `bottom: 24px; right: 20px;`），并支持拖拽 + 视口边界钳制 + `GM_setValue` 记忆位置。
3. **`z-index` 层级建议**：
   - 常驻悬浮面板推荐 `z-index: 999999`：高于 OCS 主面板（`99999`）与常见视频播放器/导航栏，同时低于 OCS 全局弹窗遮罩（`9999999`）及 modal/tooltip，避免遮挡 OCS 关键操作弹窗。
   - 若实测 `yhxt.swjtu.edu.cn` 站内存在高于 `999999` 的遮罩，可提升至 `z-index: 2147483000`（仍留出顶层空间给浏览器/极端弹窗），并提供一键折叠为小圆标/胶囊条的能力。
4. **全屏适配**：监听 `fullscreenchange` 事件，视频全屏时自动隐藏或降低面板存在感，避免挡住播放器原生控件。
5. **非侵入交互**：仅在用户开启自动播放/点击操作时作用于视频与课程目录元素，不修改宿主页面的 `Object.prototype`、全局 CSS 变量或 OCS 注入的任何节点。

---

## 5. 本地 `.user.js` 安装与更新步骤（中文操作指南）

> ⚠️ **前提提示**：请务必在 **OCS 桌面端软件及其拉起的受管浏览器分身** 中操作，不要在系统日常浏览器里导入。若软件提示浏览器版本过高（Windows 超过 137），请在 OCS 桌面端「设置 → 浏览器路径」中切换为**软件内置浏览器**。

### 方式一：通过 OCS 桌面端「用户脚本」添加（推荐）

适用于长期使用与本地开发调试（修改本地 `.user.js` 文件后，每次重启浏览器分身都会自动同步最新代码）。

1. **确认文件名与路径**：确保脚本文件后缀严格为 **`.user.js`**（例如 `swjtu-yhxt-helper.user.js`），保存在固定目录，**不要随意移动或删除**（否则启动时会提示本地脚本不存在）。
2. **添加本地脚本**：
   - 打开 **OCS 桌面端**，点击左侧导航栏的 **「用户脚本」**。
   - 点击页面左上角的 **「+ 添加本地脚本」** 按钮。
   - 在弹出的文件选择器中选中你的 `.user.js` 文件，点击 **「添加脚本」**。
   - 添加成功后，脚本会出现在列表中并显示 **「本地脚本」** 标签，且右侧开关默认处于**开启**状态。
   - *（若提示「脚本格式不正确，请选择能够解析的用户脚本」，请检查文件是否为 UTF-8 编码，以及头部 `// ==UserScript==`、`// @name ...`、`// ==/UserScript==` 的 `//` 后是否保留了至少一个空格。）*
3. **启动浏览器分身并自动安装**：
   - 回到 OCS 桌面端左侧 **「浏览器」** 列表，**启动**（或**重启**）你要用来挂课的浏览器分身。
   - 软件会自动完成以下动作，期间无需手动干预（如弹出扩展安装页，等待几秒自动点击完成即可）：
     - 自动开启扩展「开发者模式」与「允许用户脚本」开关；
     - 通过本地服务（`localhost:15319`）将脚本推送至 **ScriptCat / Tampermonkey** 完成安装/更新；
     - 按脚本 `@name` 同步启停状态。
4. **验证生效**：
   - 在该受管浏览器中打开 `https://yhxt.swjtu.edu.cn/study/teaching-classroom` 并登录进入课程。
   - 页面右侧应出现脚本的悬浮控制面板；也可点击浏览器右上角 **ScriptCat / Tampermonkey** 图标确认脚本已启用且正在当前页面运行。
5. **后续更新与停用/卸载**：
   - **更新代码**：直接覆盖保存原路径的 `.user.js` 文件 → **重启浏览器分身**，OCS 会自动重新安装最新版本。
   - **停用**：在 OCS 桌面端「用户脚本」页关闭该脚本开关 → 重启浏览器分身（会自动同步停用）。
   - **卸载**：在 OCS 桌面端「用户脚本」页删除该脚本 → 重启浏览器分身（`userscript-sync` 会从扩展中自动移出该脚本）。

---

### 方式二：直接在受管浏览器内置扩展中手动安装

适用于临时测试单个浏览器分身，或不希望脚本被 OCS 桌面端启动流程反复重装/同步的场景。

#### A. 使用 ScriptCat（脚本猫，OCS 内置并推荐）

1. 在 OCS 桌面端启动目标浏览器分身。
2. 点击浏览器右上角扩展栏中的 **ScriptCat（脚本猫）** 图标（若被折叠，先点拼图图标展开并固定），点击进入 **管理面板**（路径为 `src/options.html`）。
3. 点击左侧或右上角的 **「新建脚本」**（`+` 号按钮）。
4. 用记事本 / VS Code 打开本地 `.user.js` 文件，**全选并复制全部源码**（UTF-8）。
5. 清空 ScriptCat 编辑器中的默认模板，**粘贴**完整源码。
6. 按 **`Ctrl + S`**（macOS 为 `Cmd + S`）或点击编辑器 **保存** 按钮。
7. 在脚本列表中确认该脚本的**启用开关**处于打开状态，刷新 `https://yhxt.swjtu.edu.cn/study/teaching-classroom` 页面即可生效。

> *提示*：直接拖拽 `.user.js` 到浏览器窗口有时会因 Chrome 扩展未开启「允许访问文件网址」而仅显示源码文本；使用上述「新建脚本 → 粘贴 → 保存」最稳定。若需要与桌面端管理统一，仍建议使用**方式一**。

#### B. 使用 Tampermonkey（油猴，如已在「应用中心」切换）

1. 在 OCS 桌面端启动目标浏览器分身。
2. 点击浏览器右上角 **Tampermonkey（油猴）** 图标 → **「管理面板」**（仪表盘 `options.html#nav=dashboard`）。
3. **方法 1（推荐，导入文件）**：切换到顶部 **「实用工具」** 标签页 → 在「导入 / 从文件导入」中点击 **「选择文件」** → 选中本地 `.user.js` 文件 → 在弹出的安装确认页点击 **「安装」**。
4. **方法 2（粘贴源码）**：点击顶部最左侧的 **`+`（添加新脚本）** 标签页 → 清空默认模板并粘贴 `.user.js` 全部源码 → 按 **`Ctrl + S`** 保存（或菜单「文件 → 保存」）。
5. 回到 **「已安装脚本」** 标签页确认脚本已启用，刷新扬华学堂课堂页即可生效。

> *防冲突提示*：不要同时在 OCS 桌面端「用户脚本」列表和扩展面板里保留两份 `@name` 相同的脚本；若改用方式二手动管理，请确保桌面端列表中不存在同名脚本。

---

## 6. 常见问题排查

| 现象 | 原因 | 解决方法 |
| --- | --- | --- |
| 添加本地脚本提示「脚本格式不正确」 | `//==UserScript==` 或 `//@name` 缺少空格，或文件后缀不是 `.user.js` | 检查头部格式（`//` 后必须有空格），确保文件名以 `.user.js` 结尾且为 UTF-8 编码 |
| 启动浏览器后脚本未自动安装 | 浏览器主版本 > 137、扩展「允许用户脚本」未开启，或扩展 SW 启动超时 | 在「设置 → 浏览器路径」切换为内置浏览器；检查扩展管理页对应扩展的「允许用户脚本」开关；重启浏览器重试，或改用方式二粘贴安装 |
| 进入页面后视频不自动播放 | 未开启「增强模式」且 `<video>` 未静音 | 在脚本控制面板开启「静音播放」（脚本默认也应设为 `video.muted = true`）；或先在页面任意空白处点击一次激活手势；也可按需在设置中开启「增强模式（实验性）」 |
| 后台挂课定时器明显变慢/暂停 | 默认关闭「增强模式」，Chromium 节流后台标签页 | 保持课程标签页可见，或在 OCS 桌面端「设置」开启「增强模式（实验性）」（注意最多并发 4 个浏览器） |
| 找不到提醒弹窗（如测验/验证码提醒） | 脚本用了原生 `alert`/`confirm`，被 Playwright 自动 accept 吞掉 | 脚本必须使用页内自定义 DOM 横幅/面板提醒，不要使用浏览器原生弹窗 |
| 改了 `.user.js` 源码后页面没变化 | 方式一需重启浏览器分身才会重新同步本地脚本；或未刷新课程页 | 重启对应浏览器分身（方式一），或在扩展编辑器按 `Ctrl + S` 后刷新网页（方式二） |
