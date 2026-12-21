# 扬华学堂 (`yhxt.swjtu.edu.cn`) 前端结构与播放机制分析

> 分析范围：仅基于公开可访问的 HTML 页面、公开前端 JS/CSS 静态资源包（`Last-Modified: Thu, 17 Dec 2026 11:13:04 GMT`）及公开网页检索结果。未登录、未探测私有/鉴权后端接口、未涉及任何验证/反爬绕过。
>
> 临时下载的前端资源包仅保存在会话 scratch 目录中，未污染项目仓库。

---

## 1. 平台与技术栈概览（VERIFIED）

| 项目 | 结论 | 证据 |
| --- | --- | --- |
| 平台名称 | **扬华学堂**（西南交通大学校级智慧教学平台） | 页面 title、路由 meta `"扬华学堂 · ..."`、公开网页检索 |
| 开发供应商 | **成都以专信息技术有限公司**（API 前缀 `/yethan`） | 公开中标公告（扬华学堂智慧教学平台三期建设项目 J-HWCG-2026-080）及 `VUE_APP_BASE_API: "https://yhxt.swjtu.edu.cn/yethan"` |
| 非第三方通用平台 | 并非超星 / 智慧树 / 学堂在线 / 优学院 / 蓝鸽（校内部分通识课另行协同对接学堂在线，属外部跳转） | 独立定制代码结构 + 公开资料 |
| 根门户 `/` 技术栈 | **Vue 3 + Element Plus + Tailwind CSS**（静态多页门户） | `https://yhxt.swjtu.edu.cn/` 引用 `element-plus.css`、`tailwindcss.css`、`<script type="module" src="../js/main.js">` |
| 学习端 `/study/*` 技术栈 | **Vue 2 (`2.6.12`) + Vue Router + Element UI + VXE Table + Tailwind 工具类 + Webpack 4 (`webpackJsonp`)** | `/study/teaching-classroom` 返回 `Vue Admin Template` 模板 HTML；`standalone-runtime~748942c6.js` 中含 `2.6.12`；`chunk-elementUI~793f9119`；`admin-app~748942c6.js` 中引用 `vxe-table` |
| 路由模式 | **History 模式**，`base: "/study/"` | `admin-app~748942c6.js`：`new o["a"]({base:"/study/",mode:"history",...})`；服务端对 `/study/teaching-classroom` 直接返回 HTTP 200 SPA `index.html` |
| 视频播放器（章节学习） | **Video.js**（含 VHS/HLS 支持，无 iframe、无 Shadow DOM） | `chunk-4747d79a.js` 模块 `853f` + `chunk-663564c5.js` |
| 视频播放器（直播/直播回放） | **Aliplayer**（`window.Aliplayer`，动态加载 `aliplayer-min.js`） | `chunk-3c7cfb70.js` (`student/webcourse/live/play-live.vue`) |
| 文档预览服务 | **kkFileView**（`<iframe src="https://yhxt.swjtu.edu.cn/kkfile/onlinePreview?url=...">`） | `admin-app` 中 `VUE_APP_PREVIEW_URL`；`chunk-4747d79a.js` 模块 `bcd1` (`PreviewOfficePdf`) |

### 关键发现：`/study/teaching-classroom` 不是视频播放页

这是本次逆向最重要的发现。**实际学习流程跨越 3 个路由页面**：

```text
/study/teaching-classroom                   [课程大厅/卡片列表，无视频播放器]
   │  点击课程封面或「进入课堂」 -> window.open("/study/webcourse/course-notice?lessonId=<id>")
   ▼
/study/webcourse/course-notice?lessonId=... [课程空间入口，左侧/顶部菜单切换到「课程章节」]
   │
   ▼
/study/webcourse/course-chapter?lessonId=.. [课程章节列表，展示章节树与学习状态]
   │  点击某个视频/课件资源 -> $router.push({ path: "/webcourse/viewResource", query: { type, lessonId, resId, fileId, chapterId } })
   ▼
/study/webcourse/viewResource?...           [实际视频播放 & 文档预览页！含右侧 AI 面板与左侧折叠章节抽屉]
```

因此，用户脚本的 `@match` 应覆盖 `https://yhxt.swjtu.edu.cn/study/*`（至少包含 `/study/webcourse/viewResource*`、`/study/webcourse/course-chapter*`、`/study/teaching-classroom*`），并根据当前 `location.pathname` 分发逻辑。

### 关键公开前端包清单

| 用途 | Vue 源路径 | Chunk 文件 |
| --- | --- | --- |
| SPA 入口 | `index.html` (`/study/teaching-classroom`) | `static/js/app~d0ae3f07.74a8a2cd.js`（86 KB） |
| 主应用与路由表 | `admin-app` | `static/js/admin-app~748942c6.5774330f.js`（1.14 MB） |
| 教学课堂大厅 | `./student/study/teaching-classroom/index.vue` | `chunk-bdbefece.6645f6cd.js` + `.d104980b.css` |
| 课程回放列表 | `./student/study/course-playback/index.vue` | `chunk-d8a4bb2a.e2ac8d49.js`（仅卡片列表，`replay()` 直接 `window.open(url)`） |
| 课程章节页 | `./student/webcourse/course-chapter/index.vue` | `chunk-b902ea8e.d3a735d4.js` |
| 章节逻辑组件 | `./student/webcourse/course-chapter/lesson-chapter.vue` | `chunk-6ffd7e50.538150e1.js` |
| 章节/小节渲染组件 | `ChapterList` / `SectionList` | `chunk-551eac38.d2a69c4f.js` + `.4318f781.css` |
| 学习状态辅助 | `./student/webcourse/course-chapter/resource-learning-status.js` | `chunk-2d0aacfb.43ddfebb.js` |
| **资源播放/预览页** | `/webcourse/viewResource`（模块 `6245`，组件名 `viewRecourse`） | `chunk-4747d79a.1ded1275.js`（105 KB）+ `.7d17e8c8.css` |
| Video.js 依赖包 | `video.js` + VHS | `chunk-663564c5.a88e8626.js`（714 KB） |
| 直播/直播回放页 | `./student/webcourse/live/play-live.vue` | `chunk-3c7cfb70.2edeef04.js`（Aliplayer） |
| 课程概况页 | `./student/webhome/lesson-detail.vue` | `chunk-ba8c1d38.79a8aa0d.js` |
| 在线测验作答 | `./student/webcourse/homework-test/components/index.vue` | `chunk-4f1ebcfe.8264781a.js` |

> 其他独立环境变量（VERIFIED，来自 `admin-app`）：
> - `VUE_APP_BASE_API`: `https://yhxt.swjtu.edu.cn/yethan`
> - `VUE_APP_FILE_BASE_URL`: `https://yhxt.swjtu.edu.cn`
> - `VUE_APP_PREVIEW_URL`: `https://yhxt.swjtu.edu.cn/kkfile/onlinePreview?url=`
> - `VUE_APP_PUBLICPATH`: `/study/`
> - `VUE_APP_AI_URL`: `https://yhxt.swjtu.edu.cn/zhzs`

---

## 2. 各核心页面组件层级与 DOM 选择器（VERIFIED）

> [!NOTE]
> 以下 `data-v-*` 作用域哈希仅作参考，前端重新打包后可能变化；脚本开发**务必使用语义类名**，不要硬编码 `[data-v-xxxxxxxx]`。

### 2.1 `/study/teaching-classroom`（课程大厅）

源码：`chunk-bdbefece.js` 模块 `43d1`（组件 `tch-index`，当前 `data-v-10277979`）。

- 顶部切换栏 3 个视图：`全部课堂`（`viewType=1`）、`学期授课安排`（`viewType=2`）、`课表查看`（`viewType=3`）。
- 学期下拉：`el-select`（`placeholder="请选择学期"`）。
- 课程卡片列表（`viewType=1`）：
  - 容器：`ul.h-full.grid`
  - 单张课程卡：`li.rounded-md.flex.flex-col.bg-white.border.list-item`
  - 封面容器（点击调用 `toCourseDetail(item)`）：`.course-card` -> `.course-name`
  - 进入按钮文字：`进入课堂`（内含 `<svg-icon icon-class="learn">`）
  - 班号角标：`教学 <teachClassId> 班`
  - 末尾卡片：`加入课堂`（点击跳转 `/smart-classroom`）
- **跳转行为**：`toCourseDetail(e)` 写入 `user/SET_CURRENT_COURSE` 和 `localStorage.course` 后执行 `window.open("/study/webcourse/course-notice?lessonId=" + e.lessonId)`（新标签页打开）。

### 2.2 `/study/webcourse/course-chapter`（课程章节页）

源码：`chunk-b902ea8e.js`（`8950`）-> `chunk-6ffd7e50.js`（`2c49`）-> `chunk-551eac38.js`（`ChapterList` `d678` + `SectionList` `1452`）。

```text
div.app-container
└── el-tabs (tab: "课程章节")
    └── LessonChapter
        ├── el-tag 统计: 全部(n) / 视频数(n) / 课件数(n) / 项目数(n) / 链接数(n)
        └── div.chapter-list (ChapterList, data-v-74945dcf)
            └── div.chapter-item
                ├── div.chapter-title-row
                │   ├── span.chapter-title
                │   ├── el-tag (标签/学时)
                │   ├── div.chapter-actions (展开/收起按钮)
                │   └── span.learning-summary  ("已学 n/m" 或 "--")
                ├── span.chapter-desc
                └── div.section-list (SectionList, data-v-62b826f3, 递归)
                    └── div.section-item
                        ├── div.section-header -> span.section-title
                        └── div.section-resources (展开时渲染)
                            └── div.resource-item (可点击)
                                ├── span.resource-label
                                │   ├── div.resource-icon (video/link/file/project 图标)
                                │   └── div.line-clamp-1.fs14 (资源标题 resTitle / projectTitle)
                                └── span.learning-status [.is-completed | .is-progress]
```

- **学习状态文本与类名**（VERIFIED，`chunk-2d0aacfb.js` 模块 `1336` `withLearningStatus`）：
  - 完成（`completed === true || completedFlag === "1"`）：文本 **`已完成`**，类名 `.learning-status.is-completed`（颜色 `#4dc5a8`）。
  - 视频进行中（未完成且已有记录）：文本 **`进度 XX%`**（`Math.round(progressPercent)`），类名 `.learning-status.is-progress`（颜色 `#409eff`）。
  - 未完成（无记录或非视频未完成）：文本 **`未完成`**，类名仅 `.learning-status`（颜色 `#909399`）。
  - 接口请求失败降级：文本 **`--`**。
  - 章节汇总（`summarizeChapterLearning`）：`.learning-summary` 文本 **`已学 n/m`** 或 **`--`**（只统计 `videos` 和 `files`，不统计 `projects`）。
- **点击资源行为**（VERIFIED，`chunk-6ffd7e50.js` `onClickResource`）：
  - 调用 `addResourceCount(resId)`。
  - 若 `resType !== "视频"` 且 `fileId` 为 `http(s)://` URL：`window.open(fileId, "_blank")`（新标签页）。
  - 其余情况：`$router.push({ path: "/webcourse/viewResource", query: { type: resType === "视频" ? "video" : "file", lessonId, resId, fileId, chapterId } })`。

### 2.3 `/study/webcourse/viewResource`（视频与文档学习主页面）

源码：`chunk-4747d79a.js` 模块 `6245`（组件名 `viewRecourse`，当前 `data-v-09e9ebb8`）。

```text
div.overflow-auto.hua-scrollbar
├── TopNav (顶部导航)
├── div [@click="chapterDrawerVisible = false"]   <-- 点击主区域空白会关闭抽屉！
│   └── div.w-full.max-w-[1300px].mx-auto
│       ├── breadcrumb-web-courser.breadcrumb-container
│       ├── div.top-nav-bar (标题 .file-name / 元信息 .file-meta / 下载按钮 .icon-action-btn)
│       ├── div.hero-desc / div.hero-tags / div.quick-stats (.stat-pill)
│       ├── div.chapter-float-btn                 <-- 左侧悬浮竖排「章节」按钮 (fixed left:0 top:50% z-index:1000)
│       ├── transition[name="chapter-drawer"]
│       │   └── div.chapter-drawer-panel          <-- [v-if="chapterDrawerVisible"] (fixed left:0 top:0 width:300px height:100vh z-index:1001)
│       │       ├── div.chapter-drawer-header
│       │       │   ├── span ("章节导览")
│       │       │   └── i.el-icon-close.chapter-drawer-close
│       │       └── div.chapter-drawer-body
│       │           └── TreeNode (.custom-tree-node-wrapper, 递归, 模块 a099, data-v-66b32920)
│       │               ├── div.custom-tree-node-content.level-<N> [.is-selected] [.align-left]
│       │               │   ├── span.node-content-inner
│       │               │   │   ├── span.resource-icon [.video-icon | .file-icon | .project-icon] (外链视频仅 .resource-icon 无 subtype)
│       │               │   │   ├── span.node-title
│       │               │   │   └── span.learning-status [.is-completed | .is-progress]
│       │               │   └── i.expand-icon.el-icon-arrow-right [.expanded] (有子节点时)
│       │               └── div.custom-tree-node-children (v-if="hasChildren && expanded")
│       └── div.flex.justify-between.items-stretch
│           ├── div.middle-content
│           │   ├── [错误状态] i.el-icon-warning-outline / "文件预览失败" / el-button "重新加载"
│           │   ├── [空章节] div.chapter-empty-state ("暂无关联资源")
│           │   ├── [type === "file"] div.preview-content-wrapper
│           │   │   └── PreviewOfficePdf (data-v-4fadac72)
│           │   │       ├── div.preview-size-tip
│           │   │       └── iframe[src="https://yhxt.swjtu.edu.cn/kkfile/onlinePreview?url=..."]
│           │   └── [type === "video"] div.preview-content-wrapper
│           │       └── div.video-player-shell
│           │           ├── VideoPlayer (ref="videoPlayer", :key="resId+'_'+videoPreviewUrl", data-v-2c11539c)
│           │           │   └── div.video-player-container
│           │           │       └── div.video-player-stage
│           │           │           └── video.video-js.vjs-big-play-centered  (初始化后被 Video.js 包装为 .video-js > video.vjs-tech)
│           │           └── div.video-learning-record (仅学生端且有进度对象时显示)
│           │               ├── div.video-learning-record__summary ("有效记录点 XX:XX" / "有效进度 XX%")
│           │               ├── div.video-learning-record__timeline
│           │               │   ├── span.video-learning-record__effective-segment (蓝色已有效播放区间)
│           │               │   └── span.video-learning-record__marker -> span.video-learning-record__marker-time
│           │               ├── div.video-learning-record__scale
│           │               ├── div.video-learning-record__intervals -> span.video-learning-record__interval-tag
│           │               └── div.video-learning-record__hint
│           └── div.detail-sidebar (w-[380px]) -> AiInsightPanel (模块 4586)
└── BottomFooter
```

---

## 3. 视频播放器实现与行为细节（VERIFIED）

源码：`chunk-4747d79a.js` 模块 `853f`（组件名 `VideoPlayer`）。

- **底层引擎**：**Video.js**（无 Shadow DOM、无 iframe）。初始化前元素为 `video.video-js.vjs-big-play-centered`，初始化后 Video.js 将其包装在 `div.video-js` 容器中，真实 `<video>` 具有类名 `.vjs-tech`。
- **支持格式**：`mp4`、`webm`、`ogg`、`m3u8`（`application/x-mpegURL`，启用 VHS `overrideNative: true`）、`flv`。
- **默认配置**：
  - `controls: true`
  - `autoplay: true`
  - `preload: "auto"`
  - `playbackRates: [0.5, 0.75, 1, 1.25, 1.5, 2]`
  - `controlBar: { pictureInPictureToggle: true, volumePanel: { inline: false } }`
- **自动播放兜底策略**：`VideoPlayer.play()` 若 `player.play()` 返回被拒绝的 Promise，会自动执行 `player.muted(true); player.play()` 静音起播。
- **内部事件绑定**：转发 `play`、`pause`、`seeking`、`seeked`、`ended`、`ratechange`、`timeupdate`、`loadedmetadata`、`fullscreenchange`、`error`、`enterpictureinpicture`、`leavepictureinpicture`。
- **Vue 组件暴露方法**（仅内部 ref 可用，页面脚本通常操作原生 `<video>` 或控制栏 DOM）：`play()`、`pause()`、`seek(time, ignoreWarning)`、`getCurrentTime()`、`isPaused()`、`getDuration()`、`requestPictureInPicture()`、`exitPictureInPicture()`。
- **切换视频时会卸载重建 `<video>`**：`<VideoPlayer :key="resId + '_' + videoPreviewUrl">`，且 `handleNodeClick` 会先清空 `this.resourceInfo = {}`，导致 `videoPreviewUrl` 短暂为空、组件卸载，接口返回后挂载全新 `<video>`。**用户脚本必须通过 `MutationObserver` 动态绑定事件，不能只缓存一次 `document.querySelector('video')`。**
- **无效视频提示**：当 `videoPreviewUrl` 为空时，不渲染 `<VideoPlayer>`，而是渲染空状态组件：`"当前视频链接无效，无法播放！"`。
- **额外全局脚本注入**：`chunk-4747d79a.js` 加载时会向 `document.body` 注入 `<script src="/video/aliyun-rts-pusher.js">`，但 `viewResource` 实际播放并不使用 Aliplayer/RTS（仅直播页使用）。

---

## 4. 章节大纲、完成标记与切课机制（VERIFIED）

### 4.1 章节抽屉是 `v-if`，不是 `v-show`（极易踩坑！）

- 在 `/study/webcourse/viewResource` 中，`.chapter-drawer-panel` 使用 `v-if="chapterDrawerVisible"`。
- **抽屉关闭时，DOM 中完全不存在任何 `.custom-tree-node-content` 节点！**
- 用户脚本读取列表或点击下一节的正确顺序：
  1. 若 `.chapter-drawer-panel` 不存在，先点击 `.chapter-float-btn`（`z-index: 1000`，位于屏幕左侧垂直居中）。
  2. 等待 `.chapter-drawer-panel .custom-tree-node-content` 出现。
  3. 确认所有可折叠父节点是否展开：若某个 `i.expand-icon.el-icon-arrow-right` 不含 `.expanded`，点击它展开（默认 `expanded: true`）。
  4. 找到当前激活节点 `.custom-tree-node-content.is-selected`，再向后遍历查找下一个可学习资源节点。
  5. 点击目标节点的 `.custom-tree-node-content`（**注意**：不要点到 `i.expand-icon`，它有 `stopPropagation()`）。
  6. 抽屉不会自动关闭（因 `.chapter-drawer-panel` 阻止事件冒泡）；脚本可主动点击 `.chapter-drawer-close` 关闭以免遮挡界面。

### 4.2 区分节点类型与完成状态（`viewResource` 抽屉内）

| 节点类型 | 图标 DOM 特征 | `.learning-status` 文本 | `.learning-status` 类名 | 点击后行为 |
| --- | --- | --- | --- | --- |
| 章节/小节标题（容器） | **无** `.resource-icon` | 无 | 无 | 仅切换为空状态 `chapterEmpty = true`（**必须跳过！**） |
| 站内视频 | `.resource-icon.video-icon` | `已完成` / `进度 XX%` / `未完成` | `.is-completed` / `.is-progress` / 无 | 页内切换播放（**不改 URL！**） |
| 外链视频（`fileId` 含 `http://`/`https://`） | `.resource-icon`（**无** `.video-icon`）+ `img[src*="link_icon"]` | 同视频 | 同视频 | 调用 `onClickVideo` -> 若无有效 `resUrl` 会显示“当前视频链接无效，无法播放！” |
| 文档/课件（`file`） | `.resource-icon.file-icon` | `已完成` / `未完成` | `.is-completed` / 无 | 页内切换 `PreviewOfficePdf` iframe（**不改 URL！**），开启 10s 计时 |
| 项目（`project`） | `.resource-icon.project-icon` | **无** | **无** | `window.open("/study/study/project-details?...", "_blank")`（**应跳过，避免弹新标签页！**） |

> 注意：`TreeNode` 中教师视角会传入 `hide-unfinished-status="true"` 隐藏 `"未完成"`；学生端正常显示。另外 `is-completed` 在 `viewResource` CSS 中为 `#67c23a`（绿色），在 `course-chapter` CSS 中为 `#4dc5a8`。

### 4.3 是否有原生“下一节” / 自动连播 / 结束弹窗？

- **无**原生“下一节”按钮（`chunk-4747d79a.js` 中未检索到 `下一`/`上一`/`autoNext`/`nextNode`）。
- **无**原生自动连播开关。
- **无**视频结束完成弹窗 / modal（仅在注销登录时有 `$confirm`）。
- **无** URL 变化：在 `viewResource` 抽屉内点击下一节，**`location.href` 和 query 参数不会改变**，仅 Vue 组件内部 `this.resId`、`this.chapterId`、`this.type`、`this.selectedNodeId` 更新！判断“是否切换成功”应监测 `.custom-tree-node-content.is-selected` 的变化或 `.file-name` 标题 / `<video>` 元素重挂载。

---

## 5. 学习进度上报、防拖拽、失焦与反作弊检查（VERIFIED）

### 5.1 视频学习会话机制（模块 `6245` + `eb5a`）

前端在视频 `loadedmetadata` 获取到 `duration` 且具备有效 `lessonId`/`chapterId`/`resId` 后，仅对学生角色（`isStudent`）启动学习会话：

1. **开始会话**：`POST /stu/webcourse/resource-learning/session/start`
   - 若服务端返回 `resumePosition`，播放器会自动 `seek(resumePosition, true)`（带 `ignoredSeekTarget` 不触发警告）并尝试 `play()`。
2. **定时心跳**：每 **`30000ms`（30 秒）** 调用一次 `POST /stu/webcourse/resource-learning/heartbeat`（并在 `play`、`pause`、`seeking`、`ended`、`visibilitychange` 触发时立即上报）。
   - 请求载荷字段（VERIFIED，模块 `6245`）：
     ```json
     {
       "sessionToken": "...",
       "sequence": 1,
       "position": 123.4,
       "playbackRate": 1,
       "pageVisible": true,
       "windowFocused": true,
       "paused": false,
       "seeked": false,
       "seekDirection": "FORWARD | BACKWARD",
       "ended": false
     }
     ```
3. **结束会话**：`POST /stu/webcourse/resource-learning/session/finish`
   - 已知 `endReason` 取值：`"ended"`（自然播完）、`"switch"`（切换资源）、`"hidden"`（标签页隐藏）、`"leave"`（离开组件 `beforeDestroy`）。
4. **进度校准与完成判定**：
   - 前端 UI `.video-learning-record__hint` 明文说明：*“蓝色区段会随正常播放实时增长，每隔 30 秒由服务端校准；拖拽跳过内容不计入，有效记录点指向从视频开头开始的第一个未覆盖位置。”*
   - 当响应中 `completed === true` 或 `completedFlag === "1"` 时，前端才将抽屉内该视频节点更新为 **`已完成`**（`.is-completed`）。
   - 其他只读/状态接口：`GET /stu/webcourse/resource-learning/progress`、`GET /stu/webcourse/resource-learning/chapter-status`。

### 5.2 切屏 / 失焦 / 暂停 / 拖拽 / 倍速检测

| 机制 | 前端实际行为（VERIFIED） | 对脚本设计的影响 |
| --- | --- | --- |
| `visibilitychange`（切后台/最小化） | **不会暂停 `<video>` 元素**！但当 `document.hidden === true` 时，会立即上报一次心跳并调用 `finishVideoLearning("hidden")` **终止服务端学习会话**；切回可见且 `videoPlayStartTime` 存在时会重新 `ensureVideoLearningSession()`。 | 必须提示用户保持学习标签页可见、勿最小化浏览器；在 OCS Desktop 中应保持窗口可见。脚本不应篡改或伪造 `document.hidden` / 上报数据。 |
| `window.blur` / `document.hasFocus()` | `viewResource` **未注册** `blur` 监听来暂停视频；但每次心跳会如实上报 `windowFocused: document.hasFocus()`。 | 提示用户尽量保持窗口聚焦（实际服务端是否仅在 `windowFocused: false` 时拒计有效时长属 UNCERTAIN）。 |
| 防拖拽/快进（`seeking`） | 拖动进度条时弹出 Element UI warning：*“拖动跳过的片段不计入有效进度，拖动后从新位置连续播放即可继续记录。”* 并携带 `{ seeked: true, seekDirection: "FORWARD" \| "BACKWARD" }` 上报心跳。 | 脚本绝不应主动快进或跳至末尾（既无法计入有效进度，也会触发 `seeked` 记录）。 |
| 倍速播放（`ratechange`） | 播放器 UI 提供 `[0.5, 0.75, 1, 1.25, 1.5, 2]` 倍速，每次心跳上报当前 `playbackRate`。 | 服务端是否允许 >1x 倍速计入有效时长属 **UNCERTAIN**；脚本默认保持 `1.0x`，可选提示风险。 |
| 视频播完（`ended`） | `onVideoEnded` 会等待 `videoSeekPending` 与在途心跳结束，先发送 `{ position: duration, ended: true }` 心跳，再调用 `finishVideoLearning("ended")`。 | **切课前务必缓冲等待（如 2–4 秒或监测到状态变更为 `已完成` / 有效进度达标）**，切太快会中断异步 `ended` 心跳与 `finish` 请求！ |
| CAPTCHA / 滑块 / 人脸 / 弹题 | 在 `teaching-classroom`、`course-chapter`、`lesson-chapter`、`viewResource` 的全部前端源码中**未发现**验证码、滑块、人脸识别或视频内弹题逻辑。 | 仍应保留通用弹窗/异常文本检测（如登录失效、验证码、考试提示）以便安全暂停并提醒用户。 |

### 5.3 文档（`file`）学习会话机制（VERIFIED，模块 `6245`）

- 进入 `type === "file"` 且 `lessonId`/`chapterId`/`resId`/`fileId` 齐备时，调用 `POST /stu/webcourse/resource-learning/document/session/start`。
- 前端启动 **`setTimeout(..., 10000)`（10 秒）** 定时器，到期后自动调用 `POST /stu/webcourse/resource-learning/document/session/complete`，成功后将抽屉内该文档节点置为 **`已完成`**（`.is-completed`）。
- 若 **10 秒内提前切换或离开**，会调用 `POST /stu/webcourse/resource-learning/document/session/cancel` 取消本次会话！
- 下载文件会额外上报 `POST /stu/webcourse/resource-learning/download-record`。
- **对脚本的意义**：自动切课遇到 `file` 文档节点时，**至少等待 12 秒并确认 `.learning-status` 变为 `已完成`（设置超时上限如 20–30 秒以防接口异常卡死）**，再安全切到下一节。

---

## 6. 非视频资源与课程空间其他模块（VERIFIED）

### 6.1 章节树内的资源类型
- **视频 (`video`)**：Video.js 页内播放。
- **外链视频 (`video` + `http(s)` `fileId`)**：节点图标为 `link_icon`，需检测是否显示 `"当前视频链接无效，无法播放！"`，无效时自动跳过并记录日志。
- **文档/课件 (`file`)**：PDF / PPT / Word 等通过 kkFileView `<iframe>` 在线预览（带提示 *“由于预览文档的大小限制、部分文件可能无法预览，请直接下载文件”*）。若 `fileId` 为外链 URL，从 `course-chapter` 点击会新开标签页。
- **项目 (`project`)**：点击新开 `/study/study/project-details?sid=...&lessonId=...`，无完成状态，应跳过。

### 6.2 课程空间同级功能模块（位于 `./student/webcourse/*`，不在章节树内）
脚本若处于以下路径应**停止自动操作并提醒用户**（避免干扰测验/签到/提交）：
- `homework`（图文作业）
- `homework-group`（分组作业）
- `homework-test` / `/webcourse/homework-test/exam`（**在线测验/考试**：含倒计时、填空题 `blur` 自动提交）
- `survey`（在线问卷）
- `course-sign`（在线签到）
- `bbs`（讨论区）
- `live` / `play-live.vue`（直播与直播回放，使用 **Aliplayer** 而非 Video.js）
- `course-res`（课程资源）、`course-syllabus` / `exec-syllabus`（大纲）、`etextbook`（电子教材）、`graph` / `dapin`（知识图谱）、`course-notice`（公告）、`course-group`（分组）、`route`（学习路径）

---

## 7. VERIFIED 与 UNCERTAIN / DYNAMIC 边界矩阵

| 类别 | 状态 | 说明 |
| --- | --- | --- |
| 技术栈、路由模式、`base: "/study/"` | **VERIFIED** | 直接取自公开 `index.html` 与 `admin-app` |
| `/study/teaching-classroom` -> `course-notice` -> `course-chapter` -> `viewResource` 跳转链 | **VERIFIED** | 直接取自各 chunk 源码 |
| `VideoPlayer` 使用 Video.js + VHS、无 iframe/Shadow DOM、`autoplay` 静音兜底 | **VERIFIED** | 直接取自 `chunk-4747d79a.js` 模块 `853f` |
| 章节抽屉 `v-if` 渲染、`.chapter-float-btn` / `.chapter-drawer-panel` / `.custom-tree-node-content` / `.is-selected` / `.learning-status.is-completed` | **VERIFIED** | 直接取自模块 `6245`、`a099` 与 CSS |
| 页内切课不修改 `location.href`，且 `<VideoPlayer>` 按 `:key` 卸载重建 | **VERIFIED** | 直接取自模块 `6245` |
| 心跳 30s、携带 `pageVisible`/`windowFocused`/`playbackRate`/`seeked`、`visibilitychange` 调 `finish("hidden")` | **VERIFIED** | 直接取自模块 `6245` |
| 文档 10s 自动调用 `complete`、提前离开调 `cancel` | **VERIFIED** | 直接取自模块 `6245` |
| 无原生“下一节”按钮/自动连播/完成弹窗，无前端 CAPTCHA/弹题代码 | **VERIFIED**（仅限所检公开 chunk） | 已检索 `chunk-bdbefece`、`chunk-b902ea8e`、`chunk-6ffd7e50`、`chunk-4747d79a` |
| 服务端对 `playbackRate > 1` 的有效时长折算或拦截策略 | **UNCERTAIN** | 属于服务端逻辑，公开前端未体现 |
| 服务端对 `windowFocused: false`（但 `pageVisible: true`）是否计入有效进度 | **UNCERTAIN** | 前端仅如实上报，未在客户端拦截 |
| 服务端是否要求有效进度达到特定阈值（如 90%/95%/100%）才返回 `completedFlag: "1"` | **UNCERTAIN** | 前端只读响应字段，无本地阈值常量 |
| 实际登录后 `/study/webcourse/course-notice` 左侧/顶部菜单 DOM 与课程内 `lessonId` 跳转 | **UNCERTAIN / DYNAMIC** | 依赖登录态与动态路由菜单接口返回 |
| `resource-learning` 接口是否对某些非视频/外链资源返回失败（导致状态显示 `--` 或长期 `未完成`） | **UNCERTAIN / DYNAMIC** | 需运行时观测 `.learning-status` 与超时兜底 |
| 直播回放页 `live/play-live.vue` 是否也计入章节学习进度 | **UNCERTAIN** | 独立页面使用 Aliplayer，未引入 `eb5a` |
| 未来前端重新构建是否会调整类名或哈希 | **DYNAMIC** | 切勿依赖 `data-v-*` 哈希，应保留多级语义选择器回退与调试信息面板 |
| 统一身份认证（CAS/SSO）会话过期后的跳转/弹窗行为 | **UNCERTAIN** | 需在检测到登录页/异常错误提示时暂停脚本 |

---

## 8. 给用户脚本开发的实操建议

1. **三页面职责分离**：
   - `/study/teaching-classroom`：仅展示辅助提示（如“请点击「进入课堂」并进入「课程章节」选择视频/课件”），不擅自乱点多门课程。
   - `/study/webcourse/course-chapter`：可选提供“从首个未完成资源开始学习”按钮，匹配 `.resource-item` 中 `.learning-status` 不含 `已完成`（`.is-completed`）的条目并排除项目节点（`.project-icon` 或 `project` 类特征）。
   - `/study/webcourse/viewResource`：**核心自动连播工作区**。
2. **UI 布局避让**：平台原生的 `.chapter-float-btn` 固定在 **`left: 0; top: 50%; z-index: 1000`**，抽屉 `.chapter-drawer-panel` 为 **`left: 0; top: 0; width: 300px; z-index: 1001`**。脚本悬浮控制面板建议默认停靠**右下角或右上角**，且 `z-index` 设为合理高位（并配合 OCS 集成文档避免与 OCS 面板重叠）。
3. **动态 DOM 与监听**：使用 `MutationObserver` 监听 `<video>` 重挂载（切课必销毁重建），并为视频播放事件附加防重复绑定标记。
4. **安全切课流程**：
   - **视频节点**：若因自动播放策略暂停，可尝试静音 `video.muted = true` 后调用 `video.play()`；保持 `1.0x` 默认倍速、禁止快进跳转；收到 `ended` 后**等待 2.5–4 秒**（让 `onVideoEnded` 的异步心跳和 `session/finish` 完成）再读抽屉状态并切换下一节；若 `videoLearningEffectivePercent < 100` 且抽屉仍为 `未完成` / `进度 XX%`（如用户之前手动拖拽过），应在面板上给出明确提示（可配置“继续播放当前未完成节点 / 跳过并提示”）。
   - **文档节点 (`file`)**：打开后**等待至少 12 秒**，并轮询抽屉内当前节点 `.learning-status.is-completed`（最多 25 秒），完成后再切下一节。
   - **项目/外链/空链接**：跳过 `project` 节点及显示 `"当前视频链接无效，无法播放！"` 的节点，避免弹新标签页或卡死。
   - **可见性提醒**：监听 `visibilitychange`，当 `document.hidden === true` 时在面板日志中显著警告“标签页已被隐藏，扬华学堂已终止当前服务端学习会话（endReason: hidden），请保持页面可见”；**不篡改 `document.hidden` 或伪造心跳请求**。
5. **内置选择器回退与实时诊断**：提供“复制 DOM 诊断信息”按钮，输出当前 URL、检测到的 `<video>` 数量与状态、抽屉节点数、`.is-selected` 节点文本及 `.video-learning-record__summary` 文本，便于实际登录后若前端微调能快速定位。
