// ==UserScript==
// @name         西南交通大学扬华学堂自动连播助手
// @namespace    https://yhxt.swjtu.edu.cn/
// @version      1.2.0
// @description  用于 OCS Desktop / ScriptCat / Tampermonkey 的扬华学堂课程视频与课件自动连播辅助脚本（不篡改进度、不自动答题、遇测验或异常自动暂停）
// @author       Milkywayna
// @license      LicenseRef-MITNC-1.0
// @match        https://yhxt.swjtu.edu.cn/*
// @run-at       document-idle
// @grant        GM_getValue
// @grant        GM_setValue
// @grant        GM_registerMenuCommand
// @grant        GM_notification
// @noframes
// ==/UserScript==

(function () {
  'use strict';

  // ---- 环境与防重复注入守卫 ----
  if (typeof window === 'undefined' || typeof document === 'undefined') {
    return;
  }
  try {
    if (window.top !== window.self) {
      return;
    }
  } catch (_err) {
    return;
  }

  const INSTANCE_KEY = '__swjtuYhxtHelperLoaded__';
  if (window[INSTANCE_KEY]) {
    return;
  }
  window[INSTANCE_KEY] = true;

  // ---- 常量与默认配置 ----
  const SCRIPT_NAME = '扬华学堂自动连播助手';
  const SCRIPT_VERSION = '1.2.0';
  const HOST_ID = 'swjtu-yhxt-helper-root';
  const STORAGE_PREFIX = 'swjtu_yhxt_helper:';
  const SETTINGS_KEY = 'settings_v1';
  const SETTINGS_REV = 2;
  const UI_STATE_KEY = 'ui_state_v1';
  const MAX_LOGS = 40;
  const ALLOWED_RATES = [1, 1.25, 1.5, 2];
  // 留给平台 loadedmetadata -> session/start -> seek(resumePosition) -> play 的自然启动窗口
  const VIDEO_STARTUP_SETTLE_MS = 1500;
  const VIDEO_RECORD_READY_SETTLE_MS = 300;
  // 服务端在 drawer 标记「已完成」后，额外等待 onVideoEnded 发送 session/finish("ended")
  const POST_COMPLETE_SETTLE_MS = 1200;
  const ENDED_POLL_MAX_MS = 15000;
  // 切课/刷新期间 resourceInfo 尚未返回时页面会短暂显示「当前视频链接无效」，需持续足够久才判定为真无效
  const INVALID_VIDEO_GRACE_MS = 6000;

  const DEFAULT_SETTINGS = {
    enabled: true,
    autoMute: true,
    skipCompleted: true,
    autoStudyDocs: true,
    playbackRate: 1,
    endedDelaySec: 3.5,
    autoCloseDrawer: true,
    replayIfIncomplete: false,
    // 默认关闭：平台自己会在会话开始时按 resumePosition 续播；脚本再写 currentTime 会被记作拖拽（seeked），导致有效进度不计入。
    seekToUncovered: false,
    autoJumpUnfinished: true,
    docMinWaitSec: 12,
    docMaxWaitSec: 25,
    titlePrefix: true,
  };

  const DEFAULT_UI_STATE = {
    collapsed: false,
    hidden: false,
    position: null,
  };

  const SENSITIVE_ROUTE_LABELS = {
    'homework-test': '在线测验/考试',
    'homework-group': '分组作业',
    homework: '图文作业',
    survey: '在线问卷',
    'course-sign': '在线签到',
    bbs: '讨论区',
    live: '直播/回放（Aliplayer）',
    'play-live': '直播/回放（Aliplayer）',
  };

  const ROUTE_LABELS = {
    'teaching-classroom': '课程大厅',
    'course-notice': '课程空间',
    'course-chapter': '课程章节',
    viewResource: '资源播放页',
    sensitive: '敏感/非连播页',
    auth: '登录/认证页',
    other: '其他页面',
  };

  // ---- 安全存储与 GM API 适配 ----
  function gmGet(key, fallback) {
    try {
      if (typeof GM_getValue === 'function') {
        const val = GM_getValue(key, fallback);
        return val === undefined ? fallback : val;
      }
    } catch (_err) {
      // 回退至 localStorage
    }
    try {
      if (window.localStorage) {
        const raw = window.localStorage.getItem(STORAGE_PREFIX + key);
        if (raw !== null && raw !== undefined) {
          return JSON.parse(raw);
        }
      }
    } catch (_err) {
      // 忽略存储异常
    }
    return fallback;
  }

  function gmSet(key, value) {
    try {
      if (typeof GM_setValue === 'function') {
        GM_setValue(key, value);
        return;
      }
    } catch (_err) {
      // 回退至 localStorage
    }
    try {
      if (window.localStorage) {
        window.localStorage.setItem(STORAGE_PREFIX + key, JSON.stringify(value));
      }
    } catch (_err) {
      // 忽略存储异常
    }
  }

  function gmRegisterMenu(title, handler) {
    try {
      if (typeof GM_registerMenuCommand === 'function') {
        GM_registerMenuCommand(title, handler);
      }
    } catch (_err) {
      // 菜单注册失败不影响主流程
    }
  }

  function gmNotify(title, text) {
    try {
      if (typeof GM_notification === 'function') {
        GM_notification({
          title: title || SCRIPT_NAME,
          text: String(text || ''),
          timeout: 6000,
        });
      }
    } catch (_err) {
      // 通知权限不可用时由页内面板和标题前缀兜底
    }
  }

  // ---- 配置归一化 ----
  function sanitizeSettings(raw) {
    const merged = Object.assign({}, DEFAULT_SETTINGS, raw && typeof raw === 'object' ? raw : {});
    // 设置迁移：旧版本曾默认开启「从未覆盖区间开头播放」，一律关闭一次；之后用户手动开启会保留。
    if (!raw || raw.settingsRev !== SETTINGS_REV) {
      merged.seekToUncovered = false;
    }
    merged.settingsRev = SETTINGS_REV;
    merged.enabled = Boolean(merged.enabled);
    merged.autoMute = Boolean(merged.autoMute);
    merged.skipCompleted = Boolean(merged.skipCompleted);
    merged.autoStudyDocs = Boolean(merged.autoStudyDocs);
    merged.autoCloseDrawer = Boolean(merged.autoCloseDrawer);
    merged.replayIfIncomplete = Boolean(merged.replayIfIncomplete);
    merged.seekToUncovered = Boolean(merged.seekToUncovered);
    merged.autoJumpUnfinished = Boolean(merged.autoJumpUnfinished);
    merged.titlePrefix = Boolean(merged.titlePrefix);

    const rateNum = Number(merged.playbackRate);
    merged.playbackRate = ALLOWED_RATES.includes(rateNum) ? rateNum : 1;

    const delayNum = Number(merged.endedDelaySec);
    merged.endedDelaySec = Number.isFinite(delayNum) ? Math.min(30, Math.max(1, delayNum)) : 3.5;

    const docMin = Number(merged.docMinWaitSec);
    merged.docMinWaitSec = Number.isFinite(docMin) ? Math.max(12, Math.min(120, docMin)) : 12;

    const docMax = Number(merged.docMaxWaitSec);
    merged.docMaxWaitSec = Number.isFinite(docMax)
      ? Math.max(merged.docMinWaitSec + 3, Math.min(180, docMax))
      : 25;

    return merged;
  }

  function sanitizeUiState(raw) {
    const merged = Object.assign({}, DEFAULT_UI_STATE, raw && typeof raw === 'object' ? raw : {});
    merged.collapsed = Boolean(merged.collapsed);
    merged.hidden = Boolean(merged.hidden);
    if (
      merged.position &&
      typeof merged.position === 'object' &&
      Number.isFinite(Number(merged.position.left)) &&
      Number.isFinite(Number(merged.position.top))
    ) {
      merged.position = {
        left: Number(merged.position.left),
        top: Number(merged.position.top),
      };
    } else {
      merged.position = null;
    }
    return merged;
  }

  // ---- 全局运行时状态 ----
  const settings = sanitizeSettings(gmGet(SETTINGS_KEY, DEFAULT_SETTINGS));
  const uiState = sanitizeUiState(gmGet(UI_STATE_KEY, DEFAULT_UI_STATE));

  const runtime = {
    url: '',
    routeType: 'other',
    routeDetail: '',
    lessonIdParam: '',
    userPaused: !settings.enabled,
    safetyPaused: false,
    safetySource: '', // 'route' | 'interrupt' | ''
    safetyKey: '',
    safetyMessage: '',
    courseCompleted: false,
    isSwitching: false,
    statusText: '初始化中',
    notice: null, // { level: 'info'|'warn'|'error'|'success', text: string, key?: string }
    chapterStats: null,
    chapterAutoStartDone: false,
    noticeHasChapterBtn: false,
    lastNotifyKey: '',
    lastTitlePrefix: '',
    originalTitle: document.title || '',
    fullscreenHidden: false,
    destroyed: false,
    lessonEpoch: 0,
    routeEpoch: 0,
    lastSwitchAt: 0,
    lastScanRenderAt: 0,
    lastVisibilityHiddenLog: false,
    lastSafetyLogKey: '',
    lastDrawerSummary: { total: 0, videos: 0, files: 0, projects: 0, containers: 0, completed: 0, unfinished: 0 },
    lastSelectedText: '',
  };

  const currentLesson = {
    key: '',
    title: '',
    type: 'unknown', // 'video' | 'file' | 'empty' | 'invalid' | 'unknown'
    videoEl: null,
    videoMountedAt: 0,
    metadataLoadedAt: 0,
    learningRecordSeenAt: 0,
    durationMismatchWarned: false,
    endedHandled: false,
    endedWaiting: false,
    endedGraceDone: false,
    docTimerStartedAt: 0,
    docCompleted: false,
    docKey: '',
    docCheckInFlight: false,
    docOpenedDrawer: false,
    videoSrc: '',
    reloadAttempted: false,
    replayAttempts: 0,
    gapSeekDone: false,
    gapReplays: 0,
    completedJumpChecked: false,
    lastPlayAttemptAt: 0,
    lastPausedRetryAt: 0,
    autoplayBlocked: false,
    autoplayRetriedMuted: false,
    effectivePercent: null,
    progressText: '',
    invalidFirstSeenAt: 0,
    invalidFirstSeenKey: '',
    emptyFirstSeenAt: 0,
    emptyFirstSeenKey: '',
    invalidHandledKey: '',
    emptyHandledKey: '',
    previewFailHandledKey: '',
  };

  const logs = [];
  const boundVideos = new WeakSet();
  const skippedLessonKeys = new Set();
  const autoVisitCounts = new Map();
  const pendingTimeouts = new Set();

  let urlPollerTimer = null;
  let watchdogTimer = null;
  let domObserver = null;
  let observerDebounceTimer = null;
  let lastUiProgressUpdateAt = 0;

  // ---- DOM 与工具函数 ----
  function nowTimeStr() {
    const d = new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  }

  function addLog(message, level) {
    const entry = {
      time: nowTimeStr(),
      level: level || 'info',
      message: String(message || ''),
    };
    logs.push(entry);
    if (logs.length > MAX_LOGS) {
      logs.splice(0, logs.length - MAX_LOGS);
    }
    renderLogs();
  }

  function textOf(el) {
    if (!el) return '';
    return String(el.textContent || el.innerText || '')
      .replace(/\s+/g, ' ')
      .trim();
  }

  function queryAll(root, selector) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    try {
      return Array.from(root.querySelectorAll(selector));
    } catch (_err) {
      return [];
    }
  }

  function getAttr(el, name) {
    if (!el || typeof el.getAttribute !== 'function') return '';
    return String(el.getAttribute(name) || '');
  }

  function hasClass(el, cls) {
    if (!el) return false;
    if (el.classList && typeof el.classList.contains === 'function') {
      return el.classList.contains(cls);
    }
    const cn = String(el.className || '');
    return new RegExp(`(?:^|\\s)${cls}(?:\\s|$)`).test(cn);
  }

  function isHelperNode(el) {
    if (!el) return false;
    let cur = el;
    while (cur) {
      if (cur.id === HOST_ID) return true;
      cur = cur.parentNode || null;
    }
    return false;
  }

  function isElementVisible(el) {
    if (!el || isHelperNode(el)) return false;
    if (el.hidden === true) return false;
    if (el.style) {
      if (el.style.display === 'none' || el.style.visibility === 'hidden' || el.style.opacity === '0') {
        return false;
      }
    }
    try {
      if (typeof window.getComputedStyle === 'function') {
        const cs = window.getComputedStyle(el);
        if (cs && (cs.display === 'none' || cs.visibility === 'hidden' || cs.opacity === '0')) {
          return false;
        }
      }
    } catch (_err) {
      // 测试环境中忽略样式查询错误
    }
    return true;
  }

  function clickElement(el) {
    if (!el) return false;
    try {
      if (typeof el.click === 'function') {
        el.click();
        return true;
      }
      if (typeof MouseEvent === 'function' && typeof el.dispatchEvent === 'function') {
        el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
        return true;
      }
      if (typeof Event === 'function' && typeof el.dispatchEvent === 'function') {
        el.dispatchEvent(new Event('click', { bubbles: true, cancelable: true }));
        return true;
      }
    } catch (_err) {
      return false;
    }
    return false;
  }

  function scheduleTimeout(fn, ms, onCancel) {
    let active = true;
    const entry = {
      id: null,
      onCancel: typeof onCancel === 'function' ? onCancel : null,
    };
    const id = setTimeout(() => {
      pendingTimeouts.delete(entry);
      if (active && !runtime.destroyed) {
        fn();
      }
    }, Math.max(0, ms));
    entry.id = id;
    pendingTimeouts.add(entry);
    return function cancel() {
      if (!active) return;
      active = false;
      if (pendingTimeouts.has(entry)) {
        pendingTimeouts.delete(entry);
        clearTimeout(entry.id);
        if (entry.onCancel) {
          try {
            entry.onCancel();
          } catch (_err) {
            // 忽略取消回调异常
          }
        }
      }
    };
  }

  function clearAllPendingTimeouts() {
    const entries = Array.from(pendingTimeouts);
    pendingTimeouts.clear();
    for (const entry of entries) {
      clearTimeout(entry.id);
      if (entry.onCancel) {
        try {
          entry.onCancel();
        } catch (_err) {
          // 忽略取消回调异常
        }
      }
    }
  }

  function sleepManaged(ms) {
    return new Promise((resolve) => {
      scheduleTimeout(
        () => resolve(true),
        ms,
        () => resolve(false)
      );
    });
  }

  function formatSeconds(sec) {
    if (!Number.isFinite(sec) || sec < 0) return '--:--';
    const total = Math.floor(sec);
    const h = Math.floor(total / 3600);
    const m = Math.floor((total % 3600) / 60);
    const s = total % 60;
    const pad = (n) => String(n).padStart(2, '0');
    return h > 0 ? `${h}:${pad(m)}:${pad(s)}` : `${pad(m)}:${pad(s)}`;
  }

  function isAutomationActive() {
    return (
      settings.enabled &&
      !runtime.userPaused &&
      !runtime.safetyPaused &&
      !runtime.courseCompleted &&
      runtime.routeType === 'viewResource'
    );
  }

  function setNotice(level, text, key) {
    runtime.notice = text ? { level: level || 'info', text: String(text), key: key || '' } : null;
    renderNotice();
  }

  function clearNoticeByKeyPrefix(prefix) {
    if (runtime.notice && runtime.notice.key && runtime.notice.key.startsWith(prefix)) {
      runtime.notice = null;
      renderNotice();
    }
  }

  function setTitlePrefix(prefix) {
    const targetPrefix = settings.titlePrefix ? prefix || '' : '';
    const rawTitle = document.title || '';
    const stripped = rawTitle.replace(/^\[(?:已暂停|已完成|注意|已隐藏|安全暂停)\]\s*/, '');
    if (stripped) {
      runtime.originalTitle = stripped;
    }
    const base = runtime.originalTitle || stripped;
    const nextTitle = targetPrefix ? `${targetPrefix} ${base}` : base;
    if (targetPrefix !== runtime.lastTitlePrefix || (nextTitle && rawTitle !== nextTitle)) {
      runtime.lastTitlePrefix = targetPrefix;
      try {
        document.title = nextTitle;
      } catch (_err) {
        // 忽略只读 title 场景
      }
    }
  }

  function notifyOnce(key, title, text) {
    if (runtime.lastNotifyKey === key) return;
    runtime.lastNotifyKey = key;
    gmNotify(title, text);
  }

  function persistSettings() {
    gmSet(SETTINGS_KEY, Object.assign({}, settings));
  }

  function persistUiState() {
    gmSet(UI_STATE_KEY, {
      collapsed: uiState.collapsed,
      hidden: uiState.hidden,
      position: uiState.position ? { left: uiState.position.left, top: uiState.position.top } : null,
    });
  }

  function resetCurrentLessonFlags(keepTitle) {
    runtime.lessonEpoch += 1;
    if (!keepTitle) {
      currentLesson.key = '';
      currentLesson.title = '';
    }
    currentLesson.type = 'unknown';
    currentLesson.videoMountedAt = 0;
    currentLesson.metadataLoadedAt = 0;
    currentLesson.learningRecordSeenAt = 0;
    currentLesson.durationMismatchWarned = false;
    currentLesson.endedHandled = false;
    currentLesson.endedWaiting = false;
    currentLesson.endedGraceDone = false;
    currentLesson.docTimerStartedAt = 0;
    currentLesson.docCompleted = false;
    currentLesson.docKey = '';
    currentLesson.docCheckInFlight = false;
    currentLesson.docOpenedDrawer = false;
    currentLesson.videoSrc = '';
    currentLesson.reloadAttempted = false;
    currentLesson.replayAttempts = 0;
    currentLesson.gapSeekDone = false;
    currentLesson.gapReplays = 0;
    currentLesson.completedJumpChecked = false;
    currentLesson.lastPlayAttemptAt = 0;
    currentLesson.lastPausedRetryAt = 0;
    currentLesson.autoplayBlocked = false;
    currentLesson.autoplayRetriedMuted = false;
    currentLesson.effectivePercent = null;
    currentLesson.progressText = '';
    currentLesson.invalidFirstSeenAt = 0;
    currentLesson.invalidFirstSeenKey = '';
    currentLesson.emptyFirstSeenAt = 0;
    currentLesson.emptyFirstSeenKey = '';
    currentLesson.invalidHandledKey = '';
    currentLesson.emptyHandledKey = '';
    currentLesson.previewFailHandledKey = '';
  }

  // ---- 路由识别与安全中断检测 ----
  function getQueryParam(name) {
    try {
      const search = window.location.search || '';
      const params = new URLSearchParams(search);
      return params.get(name) || '';
    } catch (_err) {
      return '';
    }
  }

  function classifyRoute(loc) {
    const pathname = String((loc && loc.pathname) || '').toLowerCase();
    const hash = String((loc && loc.hash) || '').toLowerCase();
    const combined = `${pathname} ${hash}`;

    if (/\/(login|cas|sso|auth|signin)(?:\/|$|\?)/.test(pathname)) {
      return { type: 'auth', detail: '登录/统一身份认证页' };
    }

    const sensitiveMatch = combined.match(
      /(?:^|\/)(homework-test|homework-group|homework|survey|course-sign|bbs|play-live|live)(?:\/|$|\?|\s)/
    );
    if (sensitiveMatch) {
      const key = sensitiveMatch[1];
      return {
        type: 'sensitive',
        detail: SENSITIVE_ROUTE_LABELS[key] || key,
        sensitiveKey: key,
      };
    }

    if (pathname === '/study/teaching-classroom' || pathname.startsWith('/study/teaching-classroom/')) {
      return { type: 'teaching-classroom', detail: '课程大厅' };
    }
    if (pathname === '/study/webcourse/course-notice' || pathname.startsWith('/study/webcourse/course-notice/')) {
      return { type: 'course-notice', detail: '课程空间' };
    }
    if (pathname === '/study/webcourse/course-chapter' || pathname.startsWith('/study/webcourse/course-chapter/')) {
      return { type: 'course-chapter', detail: '课程章节' };
    }
    if (pathname === '/study/webcourse/viewresource' || pathname.startsWith('/study/webcourse/viewresource/')) {
      return { type: 'viewResource', detail: '资源播放页' };
    }

    return { type: 'other', detail: pathname || '/' };
  }

  function detectSafetyInterrupt() {
    if (runtime.routeType === 'auth') {
      return {
        source: 'route',
        key: 'route:auth',
        message: '检测到登录/统一身份认证页面，已暂停自动连播，请先完成登录。',
      };
    }

    if (runtime.routeType === 'sensitive') {
      return {
        source: 'route',
        key: `route:sensitive:${runtime.routeDetail}`,
        message: `当前位于「${runtime.routeDetail}」页面，脚本已自动暂停（不自动答题、不干扰测验/签到/直播）。`,
      };
    }

    // 检测可见密码登录表单（非搜索框）
    const pwdInputs = queryAll(document, 'input[type="password"]');
    for (const input of pwdInputs) {
      if (isElementVisible(input)) {
        return {
          source: 'interrupt',
          key: 'interrupt:password-form',
          message: '检测到登录密码输入框，可能登录已过期，已自动暂停，请手动处理。',
        };
      }
    }

    // 检测常见验证码容器
    const captchaSelectors = [
      '.geetest_panel',
      '.nc-container',
      '.captcha-box',
      'iframe[src*="captcha" i]',
      'input[placeholder*="验证码"]',
    ];
    for (const sel of captchaSelectors) {
      const nodes = queryAll(document, sel);
      for (const node of nodes) {
        if (isElementVisible(node)) {
          return {
            source: 'interrupt',
            key: `interrupt:captcha:${sel}`,
            message: '检测到验证码/安全验证组件，已自动暂停，请人工完成验证后再恢复。',
          };
        }
      }
    }

    // 检测可见弹窗/提示条中的会话失效、验证码或考试提示
    const dialogSelectors = [
      '.el-message-box__wrapper',
      '.el-dialog__wrapper',
      '.el-message',
      '[role="dialog"]',
      '.el-notification',
    ];
    const authRegex = /登录已过期|会话已过期|请重新登录|认证失败|身份验证失败|未登录|token\s*已过期|access\s*denied/i;
    const captchaRegex = /验证码|滑块验证|人机验证|安全验证|人脸识别|请先完成验证|captcha/i;
    const examRegex = /进入考试|开始考试|在线测验|随堂测验|考试倒计时|答题卡/;

    for (const sel of dialogSelectors) {
      const nodes = queryAll(document, sel);
      for (const node of nodes) {
        if (!isElementVisible(node)) continue;
        const txt = textOf(node);
        if (!txt) continue;
        if (authRegex.test(txt)) {
          return {
            source: 'interrupt',
            key: `interrupt:auth:${txt.slice(0, 24)}`,
            message: `检测到登录/会话异常提示（「${txt.slice(0, 40)}」），已自动暂停，请手动重新登录。`,
          };
        }
        if (captchaRegex.test(txt)) {
          return {
            source: 'interrupt',
            key: `interrupt:captcha-text:${txt.slice(0, 24)}`,
            message: `检测到验证提示（「${txt.slice(0, 40)}」），已自动暂停，请人工处理。`,
          };
        }
        if (examRegex.test(txt)) {
          return {
            source: 'interrupt',
            key: `interrupt:exam-text:${txt.slice(0, 24)}`,
            message: `检测到测验/考试相关提示（「${txt.slice(0, 40)}」），已自动暂停，请人工处理。`,
          };
        }
      }
    }

    return null;
  }

  function evaluateSafety() {
    const interrupt = detectSafetyInterrupt();
    if (interrupt) {
      const changed = !runtime.safetyPaused || runtime.safetyKey !== interrupt.key;
      runtime.safetyPaused = true;
      runtime.safetySource = interrupt.source;
      runtime.safetyKey = interrupt.key;
      runtime.safetyMessage = interrupt.message;
      runtime.isSwitching = false;
      clearAllPendingTimeouts();
      runtime.statusText = '安全暂停';
      setNotice('error', interrupt.message, interrupt.key);
      setTitlePrefix('[安全暂停]');
      if (changed && runtime.lastSafetyLogKey !== interrupt.key) {
        runtime.lastSafetyLogKey = interrupt.key;
        addLog(interrupt.message, 'error');
        notifyOnce(interrupt.key, `${SCRIPT_NAME} · 已暂停`, interrupt.message);
      }
      renderStatus();
      return true;
    }

    if (runtime.safetyPaused) {
      runtime.safetyPaused = false;
      runtime.safetySource = '';
      runtime.safetyKey = '';
      runtime.safetyMessage = '';
      runtime.lastSafetyLogKey = '';
      clearNoticeByKeyPrefix('route:');
      clearNoticeByKeyPrefix('interrupt:');
      setTitlePrefix(document.hidden ? '[已隐藏]' : runtime.userPaused ? '[已暂停]' : '');
      addLog('安全中断条件已解除，已恢复页面监测。', 'info');
      renderStatus();
    }
    return false;
  }

  // ---- 课程章节页（course-chapter）解析与交互 ----
  function isProjectNode(el) {
    if (!el) return false;
    if (el.querySelector('.project-icon')) return true;
    const icon = el.querySelector('.resource-icon');
    if (icon && /\bproject\b/i.test(String(icon.className || ''))) return true;
    if (el.querySelector('img[src*="project" i]')) return true;
    const uses = queryAll(el, 'use');
    for (const u of uses) {
      const href = getAttr(u, 'href') || getAttr(u, 'xlink:href');
      if (/project/i.test(href)) return true;
    }
    return false;
  }

  function parseLearningStatus(el) {
    const statusEl = el ? el.querySelector('.learning-status') : null;
    const statusText = textOf(statusEl);
    if (statusEl && (hasClass(statusEl, 'is-completed') || statusText.includes('已完成'))) {
      return { status: 'completed', text: statusText || '已完成' };
    }
    if (statusEl && (hasClass(statusEl, 'is-progress') || /进度\s*\d+%/.test(statusText))) {
      return { status: 'progress', text: statusText };
    }
    if (statusText === '--') {
      return { status: 'unknown', text: '--' };
    }
    return { status: 'unstarted', text: statusText || '未完成' };
  }

  function detectResourceKind(el, isDrawerNode) {
    if (!el) return 'unknown';
    const iconEl = el.querySelector('.resource-icon');
    if (isDrawerNode && !iconEl) return 'container';
    if (isProjectNode(el)) return 'project';
    if (el.querySelector('.file-icon')) return 'file';
    if (iconEl && /\bfile\b/i.test(String(iconEl.className || ''))) return 'file';
    if (el.querySelector('.video-icon')) return 'video';
    if (iconEl && /\bvideo\b/i.test(String(iconEl.className || ''))) return 'video';
    if (el.querySelector('img[src*="link_icon" i]')) return 'video';
    if (iconEl && iconEl.querySelector('img')) return 'video';
    return isDrawerNode ? 'unknown' : 'video';
  }

  function parseChapterPageResources() {
    const container = document.querySelector('.chapter-list') || document;
    const items = queryAll(container, '.resource-item');
    const summary = {
      total: items.length,
      learnable: 0,
      videos: 0,
      files: 0,
      projects: 0,
      completed: 0,
      unfinished: 0,
      unknown: 0,
      firstUnfinishedEl: null,
      firstUnfinishedTitle: '',
    };

    for (const item of items) {
      const kind = detectResourceKind(item, false);
      if (kind === 'project') {
        summary.projects += 1;
        continue;
      }
      if (kind === 'file') {
        summary.files += 1;
      } else {
        summary.videos += 1;
      }
      const allowed = kind === 'file' ? settings.autoStudyDocs : true;
      const st = parseLearningStatus(item);
      if (st.status === 'completed') {
        summary.completed += 1;
      } else if (st.status === 'unknown') {
        summary.unknown += 1;
      } else if (allowed) {
        summary.unfinished += 1;
        if (!summary.firstUnfinishedEl) {
          summary.firstUnfinishedEl = item;
          summary.firstUnfinishedTitle =
            textOf(item.querySelector('.resource-label .line-clamp-1')) ||
            textOf(item.querySelector('.resource-label')) ||
            textOf(item);
        }
      }
      if (allowed) {
        summary.learnable += 1;
      }
    }

    return summary;
  }

  function detectCourseLoadErrorToast() {
    const nodes = queryAll(document, '.el-message, .el-message--error, .el-notification');
    for (const node of nodes) {
      if (!isElementVisible(node)) continue;
      const txt = textOf(node);
      if (/参数错误|课程不存在|获取课程.*失败|获取章节.*失败/.test(txt)) {
        return txt.slice(0, 60);
      }
    }
    return '';
  }

  function checkCourseLoadErrorNotice() {
    const errText = detectCourseLoadErrorToast();
    if (!errText) return false;
    if (runtime.routeType === 'course-chapter' && runtime.chapterStats && runtime.chapterStats.total > 0) {
      return false;
    }
    const msg = `检测到平台返回「${errText}」（常见于旧链接参数失效或未从课程大厅进入），请关闭本页后回到「教学课堂」大厅重新点击「进入课堂」。`;
    setNotice('warn', msg, 'course:load-error');
    runtime.statusText = '课程加载异常（请从大厅重进）';
    return true;
  }

  function startFromFirstUnfinishedChapter() {
    if (runtime.routeType !== 'course-chapter') {
      addLog('当前不在课程章节页。', 'warn');
      return false;
    }
    if (runtime.safetyPaused) {
      addLog('当前处于安全暂停状态，已阻止跳转。', 'warn');
      return false;
    }
    const stats = parseChapterPageResources();
    runtime.chapterStats = stats;
    if (!stats.firstUnfinishedEl) {
      if (stats.unknown > 0 && stats.completed === 0) {
        addLog('章节学习状态全部显示为「--」（可能接口加载失败），已暂停自动跳转，请刷新或检查网络。', 'warn');
        setNotice('warn', '章节学习状态加载异常（显示「--」），未执行自动跳转，请刷新后重试。', 'chapter:status-unknown');
        renderStatus();
        return false;
      }
      addLog('未找到可学习的未完成资源（已自动排除项目节点与已完成条目）。', 'info');
      setNotice('success', '当前课程章节没有未完成的可学习资源。', 'chapter:done');
      renderStatus();
      return false;
    }
    addLog(`正在从首个未完成资源开始学习：${stats.firstUnfinishedTitle || '未命名资源'}`, 'info');
    clickElement(stats.firstUnfinishedEl);
    return true;
  }

  // 进入课程章节页后（目录加载完成时）自动点击首个未完成资源，每次进入页面只触发一次
  function maybeAutoStartFromChapter() {
    if (runtime.chapterAutoStartDone) return;
    if (!settings.autoJumpUnfinished || !settings.enabled || runtime.userPaused) return;
    if (runtime.safetyPaused || runtime.courseCompleted) return;
    const stats = runtime.chapterStats;
    if (!stats || stats.total === 0) return;
    if (stats.unknown > 0 && stats.unfinished === 0 && stats.completed === 0) return;
    runtime.chapterAutoStartDone = true;
    if (!stats.firstUnfinishedEl) return;
    addLog('已启用「自动跳转未完成视频」，正在自动进入首个未完成资源。', 'info');
    startFromFirstUnfinishedChapter();
  }

  // ---- 课程空间（course-notice）辅助 ----
  function findCourseChapterMenuTarget() {
    const candidates = queryAll(
      document,
      'a, button, .el-menu-item, .el-tabs__item, li, [role="tab"], [role="menuitem"], span'
    );
    for (const el of candidates) {
      if (isHelperNode(el) || !isElementVisible(el)) continue;
      if (textOf(el) === '课程章节') {
        return el;
      }
    }
    return null;
  }

  function jumpToCourseChapterFromNotice() {
    const target = findCourseChapterMenuTarget();
    if (!target) {
      addLog('当前 DOM 中未检测到「课程章节」入口，请手动点击页面左侧或顶部菜单。', 'warn');
      return false;
    }
    addLog('正在跳转至「课程章节」...', 'info');
    clickElement(target);
    return true;
  }

  // ---- viewResource 节点状态与内容检测 ----
  function findActiveVideo() {
    const candidates = [
      ...queryAll(document, '.video-js video.vjs-tech'),
      ...queryAll(document, '.video-player-shell video'),
      ...queryAll(document, 'video.video-js'),
      ...queryAll(document, 'video'),
    ];
    const seen = new Set();
    for (const v of candidates) {
      if (seen.has(v) || isHelperNode(v)) continue;
      seen.add(v);
      if (v.isConnected !== false) {
        return v;
      }
    }
    return null;
  }

  function getMiddleContentRoot() {
    return document.querySelector('.middle-content') || document.body || document;
  }

  function hasInvalidVideoError() {
    const root = getMiddleContentRoot();
    if (!root || root === document) return false;
    if (isHelperNode(root)) return false;
    const txt = textOf(root);
    return (
      txt.includes('当前视频链接无效，无法播放！') ||
      txt.includes('当前视频链接无效') ||
      txt.includes('视频链接无效，无法播放')
    );
  }

  function hasEmptyChapterState() {
    const emptyEl = document.querySelector('.chapter-empty-state');
    if (emptyEl && isElementVisible(emptyEl)) return true;
    const root = getMiddleContentRoot();
    if (root && root !== document && !isHelperNode(root)) {
      const txt = textOf(root);
      if (txt.includes('暂无关联资源')) return true;
    }
    return false;
  }

  function findPreviewReloadButton() {
    const root = getMiddleContentRoot();
    const btns = queryAll(root, 'button, .el-button');
    for (const btn of btns) {
      if (isHelperNode(btn)) continue;
      if (textOf(btn).includes('重新加载')) return btn;
    }
    return null;
  }

  function hasPreviewFailure() {
    const root = getMiddleContentRoot();
    if (!root || root === document || isHelperNode(root)) return false;
    return textOf(root).includes('文件预览失败');
  }

  function hasMiddleLoadingMask() {
    const root = getMiddleContentRoot();
    if (!root || root === document || isHelperNode(root)) return false;
    const masks = queryAll(root, '.el-loading-mask');
    for (const m of masks) {
      if (isElementVisible(m)) return true;
    }
    return false;
  }

  function parseEffectiveProgressPercent() {
    const el = document.querySelector('.video-learning-record__summary');
    if (!el) return null;
    const txt = textOf(el);
    const m = txt.match(/有效进度\s*(\d+(?:\.\d+)?)\s*%/);
    return m ? Number(m[1]) : null;
  }

  function parseLearningRecordScaleDuration() {
    const scaleEl = document.querySelector('.video-learning-record__scale');
    if (!scaleEl) return null;
    const spans = queryAll(scaleEl, 'span');
    const targetText = spans.length >= 2 ? textOf(spans[spans.length - 1]) : textOf(scaleEl);
    const times = parseClockTimes(targetText);
    return times.length ? times[times.length - 1] : null;
  }

  function checkDurationMismatch(video) {
    if (!isVideoMetadataReady(video)) return false;
    const scaleDur = parseLearningRecordScaleDuration();
    if (scaleDur === null || scaleDur <= 0) return false;
    if (Math.abs(scaleDur - video.duration) <= 5) return false;
    if (!currentLesson.durationMismatchWarned) {
      currentLesson.durationMismatchWarned = true;
      const msg = `检测到平台记录总时长（${formatSeconds(scaleDur)}）与视频实际时长（${formatSeconds(video.duration)}）不一致，可能导致本节进度无法满 100%；请从「课程章节」重新进入本节或在对应页面刷新以校正。`;
      addLog(msg, 'warn');
      setNotice('warn', msg, 'video:duration-mismatch');
    }
    return true;
  }

  // ---- 有效播放区间（学习记录条）解析与「从未覆盖区间开头播放」 ----
  function parseClockTimes(text) {
    const out = [];
    const re = /(\d{1,3}):(\d{2})(?::(\d{2}))?/g;
    let m;
    while ((m = re.exec(String(text || ''))) !== null) {
      const sec =
        m[3] !== undefined
          ? Number(m[1]) * 3600 + Number(m[2]) * 60 + Number(m[3])
          : Number(m[1]) * 60 + Number(m[2]);
      if (Number.isFinite(sec)) out.push(sec);
    }
    return out;
  }

  function parseStylePercent(styleText, prop) {
    const m = String(styleText || '').match(new RegExp(`(?:^|[;\\s])${prop}\\s*:\\s*(-?\\d+(?:\\.\\d+)?)%`, 'i'));
    return m ? Number(m[1]) : null;
  }

  // 返回 { recordPoint, covered: [[s,e]], gaps: [[s,e]] }（单位秒；缺失为 null/空数组）
  function parseVideoRecord(duration) {
    const info = { recordPoint: null, covered: [], gaps: [] };
    const summary = document.querySelector('.video-learning-record__summary');
    if (summary) {
      const m = textOf(summary).match(/有效记录点\s*(\d{1,3}:\d{2}(?::\d{2})?)/);
      if (m) {
        const t = parseClockTimes(m[1]);
        if (t.length) info.recordPoint = t[0];
      }
    }

    if (Number.isFinite(duration) && duration > 0) {
      const segs = queryAll(document, '.video-learning-record__effective-segment');
      for (const seg of segs) {
        const style = getAttr(seg, 'style') || '';
        const left = parseStylePercent(style, 'left');
        const width = parseStylePercent(style, 'width');
        if (left === null || width === null || width <= 0) continue;
        const start = Math.max(0, (left / 100) * duration);
        const end = Math.min(duration, ((left + width) / 100) * duration);
        if (end > start) info.covered.push([start, end]);
      }
    }

    // 区间标签：根据文案判断是「无效/未覆盖」还是「有效」区间，无法判断的忽略（仅进诊断）
    const tags = queryAll(document, '.video-learning-record__interval-tag');
    for (const tag of tags) {
      const txt = textOf(tag);
      const times = parseClockTimes(txt);
      if (times.length < 2 || times[1] <= times[0]) continue;
      if (/无效|未覆盖|未观看|未学|缺失|空缺/.test(txt)) {
        info.gaps.push([times[0], times[1]]);
      } else if (/有效|已观看|已学|已覆盖/.test(txt)) {
        info.covered.push([times[0], times[1]]);
      }
    }
    return info;
  }

  function getFirstUncoveredStart(video) {
    if (!video) return null;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    const rec = parseVideoRecord(duration);
    const candidates = [];
    if (rec.recordPoint !== null) candidates.push(rec.recordPoint);
    for (const g of rec.gaps) candidates.push(g[0]);
    if (rec.covered.length && duration > 0) {
      const segs = rec.covered.slice().sort((a, b) => a[0] - b[0]);
      let cursor = 0;
      for (const [s, e] of segs) {
        if (s - cursor > 1.5) break;
        cursor = Math.max(cursor, e);
      }
      candidates.push(cursor);
    }
    if (!candidates.length) return null;
    return Math.min(...candidates);
  }

  // 仅把播放位置移到「第一个未被有效记录覆盖的位置」，绝不越过它、不伪造进度
  function seekToUncoveredStart(video, reason) {
    if (!video || video.isConnected === false) return false;
    const duration = Number.isFinite(video.duration) ? video.duration : 0;
    if (!duration || video.readyState < 1) return false;
    const target = getFirstUncoveredStart(video);
    if (target === null) return false;
    // 已全部覆盖（记录点在片尾）或记录点在片头：无需跳转
    if (target >= duration - 2) return false;
    if (target < 1.5) {
      currentLesson.gapSeekDone = true;
      return false;
    }
    currentLesson.gapSeekDone = true;
    if (Math.abs(video.currentTime - target) <= 2) return false;
    try {
      video.currentTime = Math.max(0, target - 0.2);
    } catch (_err) {
      return false;
    }
    addLog(`有效记录存在未覆盖区间，已从其开头 ${formatSeconds(target)} 开始播放（${reason}）。`, 'info');
    return true;
  }

  function getSelectedDrawerNodeEl() {
    const panel = getDrawerPanel();
    if (!panel) return null;
    return panel.querySelector('.custom-tree-node-content.is-selected');
  }

  function getCurrentDisplayTitle() {
    const fileNameEl = document.querySelector('.file-name');
    const fileName = textOf(fileNameEl);
    if (fileName) return fileName;
    const selected = getSelectedDrawerNodeEl();
    if (selected) {
      const t = textOf(selected.querySelector('.node-title')) || textOf(selected.querySelector('.node-content-inner'));
      if (t) return t;
    }
    return currentLesson.title || '';
  }

  function isDocumentMode() {
    if (findActiveVideo()) return false;
    if (hasInvalidVideoError() || hasEmptyChapterState() || hasPreviewFailure()) return false;
    if (document.querySelector('iframe[src*="onlinePreview"]')) return true;
    if (document.querySelector('.preview-size-tip')) return true;
    const selected = getSelectedDrawerNodeEl();
    if (selected && selected.querySelector('.file-icon')) return true;
    return false;
  }

  function getLessonSignature() {
    const fileName = textOf(document.querySelector('.file-name'));
    const selected = getSelectedDrawerNodeEl();
    const selTitle = selected ? textOf(selected.querySelector('.node-title')) : '';
    const selKind = selected ? detectResourceKind(selected, true) : '';
    const iframe = document.querySelector('iframe[src*="onlinePreview"]');
    const iframeSrc = iframe ? getAttr(iframe, 'src') : '';
    const video = findActiveVideo();
    const videoSrc = video ? String(video.currentSrc || video.src || '') : '';
    return [selKind, selTitle || fileName || currentLesson.title, videoSrc || iframeSrc].join('|');
  }

  function getDocumentKey() {
    const iframe = document.querySelector('iframe[src*="onlinePreview"]');
    const iframeSrc = iframe ? getAttr(iframe, 'src') : '';
    if (iframeSrc) return `doc:iframe:${iframeSrc}`;
    const fileName = textOf(document.querySelector('.file-name'));
    if (fileName) return `doc:name:${fileName}`;
    if (currentLesson.title) return `doc:title:${currentLesson.title}`;
    return 'doc:active';
  }

  function computeNodeKey(node) {
    if (!node) return '';
    const attrKey =
      getAttr(node.el, 'data-res-id') ||
      getAttr(node.el, 'data-node-id') ||
      getAttr(node.el, 'data-key');
    if (attrKey) return `id:${attrKey}`;
    return `${node.index}:${node.kind}:${node.title}`;
  }

  // ---- v-if 章节抽屉导航引擎 ----
  function getDrawerPanel() {
    const panel = document.querySelector('.chapter-drawer-panel');
    if (panel && isElementVisible(panel)) return panel;
    return null;
  }

  async function openDrawerIfNeeded() {
    const existing = getDrawerPanel();
    if (existing && queryAll(existing, '.custom-tree-node-content').length > 0) {
      return { openedByScript: false, panel: existing };
    }

    let openedByScript = false;
    if (!existing) {
      const floatBtn = document.querySelector('.chapter-float-btn');
      if (!floatBtn) {
        addLog('未找到章节抽屉按钮（.chapter-float-btn），无法打开目录。', 'warn');
        return { openedByScript: false, panel: null };
      }
      clickElement(floatBtn);
      openedByScript = true;
    }

    const deadline = Date.now() + 3500;
    let attempts = 0;
    while (Date.now() < deadline || attempts < 4) {
      attempts += 1;
      const panel = getDrawerPanel();
      if (panel && queryAll(panel, '.custom-tree-node-content').length > 0) {
        return { openedByScript, panel };
      }
      if (Date.now() >= deadline && attempts >= 4) break;
      const ok = await sleepManaged(120);
      if (!ok || runtime.destroyed || runtime.routeType !== 'viewResource') {
        return { openedByScript, panel: null };
      }
    }

    return { openedByScript, panel: getDrawerPanel() };
  }

  async function expandAllCollapsedNodes(panel) {
    if (!panel) return;
    const clickedIcons = new WeakSet();
    for (let pass = 0; pass < 8; pass += 1) {
      const collapsedIcons = queryAll(panel, 'i.expand-icon.el-icon-arrow-right').filter(
        (icon) => !hasClass(icon, 'expanded') && !clickedIcons.has(icon)
      );
      if (collapsedIcons.length === 0) break;
      for (const icon of collapsedIcons) {
        clickedIcons.add(icon);
        clickElement(icon);
      }
      const ok = await sleepManaged(120);
      if (!ok || runtime.destroyed || runtime.routeType !== 'viewResource') break;
    }
  }

  function closeDrawer(panel) {
    const targetPanel = panel || getDrawerPanel();
    if (!targetPanel) return false;
    const closeBtn =
      targetPanel.querySelector('.chapter-drawer-close') ||
      document.querySelector('.chapter-drawer-close');
    if (closeBtn) {
      clickElement(closeBtn);
      return true;
    }
    return false;
  }

  function parseDrawerNodes(panel) {
    const targetPanel = panel || getDrawerPanel();
    if (!targetPanel) return [];
    const nodeEls = queryAll(targetPanel, '.custom-tree-node-content');
    const nodes = [];
    const stats = {
      total: nodeEls.length,
      videos: 0,
      files: 0,
      projects: 0,
      containers: 0,
      completed: 0,
      unfinished: 0,
    };

    for (let i = 0; i < nodeEls.length; i += 1) {
      const el = nodeEls[i];
      const kind = detectResourceKind(el, true);
      const isExternalLink =
        Boolean(el.querySelector('img[src*="link_icon" i]')) && !el.querySelector('.video-icon');
      const st = parseLearningStatus(el);
      const title =
        textOf(el.querySelector('.node-title')) ||
        textOf(el.querySelector('.node-content-inner')) ||
        textOf(el);
      const selected = hasClass(el, 'is-selected');
      const learnable = kind === 'video' || (kind === 'file' && settings.autoStudyDocs);

      if (kind === 'container') stats.containers += 1;
      else if (kind === 'project') stats.projects += 1;
      else if (kind === 'video') stats.videos += 1;
      else if (kind === 'file') stats.files += 1;

      if (learnable) {
        if (st.status === 'completed') stats.completed += 1;
        else stats.unfinished += 1;
      }

      const rawClickTarget =
        el.querySelector('.node-title') || el.querySelector('.node-content-inner') || el;
      const clickTarget = hasClass(rawClickTarget, 'expand-icon') ? el : rawClickTarget;

      const node = {
        index: i,
        el,
        kind,
        isExternalLink,
        status: st.status,
        statusText: st.text,
        title,
        selected,
        learnable,
        clickTarget,
        key: '',
      };
      node.key = computeNodeKey(node);
      nodes.push(node);
    }

    runtime.lastDrawerSummary = stats;
    const sel = nodes.find((n) => n.selected);
    runtime.lastSelectedText = sel ? `${sel.title} (${sel.kind}/${sel.statusText})` : '';
    return nodes;
  }

  function isCurrentNodeCompleted(panel) {
    const targetPanel = panel || getDrawerPanel();
    if (!targetPanel) return false;
    const sel = targetPanel.querySelector('.custom-tree-node-content.is-selected');
    if (!sel) return false;
    return parseLearningStatus(sel).status === 'completed';
  }

  function hasSelectedNodeLearningStatus(panel) {
    const targetPanel = panel || getDrawerPanel();
    if (!targetPanel) return false;
    const sel = targetPanel.querySelector('.custom-tree-node-content.is-selected');
    return Boolean(sel && sel.querySelector('.learning-status'));
  }

  function getSelectedNodeStatusText(panel) {
    const targetPanel = panel || getDrawerPanel();
    if (!targetPanel) return '';
    const sel = targetPanel.querySelector('.custom-tree-node-content.is-selected');
    if (!sel) return '';
    return parseLearningStatus(sel).text || '';
  }

  function getSelectedNodeKey(panel) {
    const nodes = parseDrawerNodes(panel);
    const sel = nodes.find((n) => n.selected);
    return sel ? sel.key : '';
  }

  function markCurrentLessonSkipped(reason, panel) {
    const selKey = panel ? getSelectedNodeKey(panel) : getSelectedNodeKey(getDrawerPanel());
    const fallbackTitle = getCurrentDisplayTitle();
    if (selKey) {
      skippedLessonKeys.add(selKey);
      addLog(`已将异常节点加入本会话跳过列表：${selKey}（${reason}）`, 'warn');
    } else if (fallbackTitle) {
      skippedLessonKeys.add(`title:${fallbackTitle}`);
      addLog(`已将异常资源加入本会话跳过列表：${fallbackTitle}（${reason}）`, 'warn');
    }
  }

  function isNodeSkipped(node) {
    if (!node) return true;
    if (skippedLessonKeys.has(node.key)) return true;
    if (node.title && skippedLessonKeys.has(`title:${node.title}`)) return true;
    if ((autoVisitCounts.get(node.key) || 0) >= 2) return true;
    return false;
  }

  function pickNextDrawerTarget(nodes, allowWrap) {
    const selectedIndex = nodes.findIndex((n) => n.selected);

    function isEligible(n) {
      if (!n.learnable) return false;
      if (n.selected) return false;
      if (selectedIndex >= 0 && n.index === selectedIndex) return false;
      if (isNodeSkipped(n)) return false;
      if (settings.skipCompleted && n.status === 'completed') return false;
      return true;
    }

    const startAfter = selectedIndex >= 0 ? selectedIndex + 1 : 0;
    for (let i = startAfter; i < nodes.length; i += 1) {
      if (isEligible(nodes[i])) return nodes[i];
    }

    if (allowWrap && settings.skipCompleted && selectedIndex > 0) {
      for (let i = 0; i < selectedIndex; i += 1) {
        if (isEligible(nodes[i])) return nodes[i];
      }
    }

    return null;
  }

  async function verifyLessonSwitched(target, snapshot) {
    const deadline = Date.now() + 3500;
    let attempts = 0;
    while (Date.now() < deadline || attempts < 3) {
      attempts += 1;
      const selEl = getSelectedDrawerNodeEl();
      const selTitle = selEl ? textOf(selEl.querySelector('.node-title')) : '';
      const fileName = textOf(document.querySelector('.file-name'));
      const curVideo = findActiveVideo();
      const curVideoSrc = curVideo ? String(curVideo.currentSrc || curVideo.src || '') : '';
      const curIframe = document.querySelector('iframe[src*="onlinePreview"]');
      const curIframeSrc = curIframe ? getAttr(curIframe, 'src') : '';

      if (selEl && selEl !== snapshot.selEl) return true;
      if (selTitle && selTitle !== snapshot.selTitle) return true;
      if (fileName && fileName !== snapshot.fileName) return true;
      if (curVideo && curVideo !== snapshot.videoEl) return true;
      if (curVideoSrc && curVideoSrc !== snapshot.videoSrc) return true;
      if (curIframeSrc && curIframeSrc !== snapshot.iframeSrc) return true;
      if (hasInvalidVideoError() && !snapshot.hadInvalid) return true;
      if (hasEmptyChapterState() && !snapshot.hadEmpty) return true;
      if (hasPreviewFailure() && !snapshot.hadPreviewFail) return true;
      if (target && selTitle && selTitle === target.title && selEl === target.el && snapshot.selEl !== target.el) {
        return true;
      }

      if (Date.now() >= deadline && attempts >= 3) break;
      const ok = await sleepManaged(150);
      if (!ok || runtime.destroyed || runtime.routeType !== 'viewResource') return false;
    }
    return false;
  }

  async function advanceToNextLesson(reason, options) {
    const opts = options || {};
    const isManual = Boolean(opts.manual);
    const skipCurrentFirst = Boolean(opts.skipCurrent);
    const forceCloseDrawer = Boolean(opts.forceCloseDrawer);

    if (runtime.routeType !== 'viewResource') {
      addLog('当前不在资源播放页（viewResource），无法切换下一节。', 'warn');
      return false;
    }
    if (runtime.safetyPaused) {
      addLog('安全暂停期间已阻止自动切课。', 'warn');
      return false;
    }
    if (!isManual && !isAutomationActive()) {
      return false;
    }
    if (runtime.isSwitching) {
      return false;
    }

    runtime.isSwitching = true;
    runtime.statusText = '正在切换下一节...';
    const routeEpoch = runtime.routeEpoch;
    renderStatus();

    let openedByScript = false;
    let panel = null;
    let shouldScheduleScan = false;
    try {
      const openResult = await openDrawerIfNeeded();
      openedByScript = openResult.openedByScript;
      panel = openResult.panel;
      if (runtime.destroyed || routeEpoch !== runtime.routeEpoch || runtime.routeType !== 'viewResource' || runtime.safetyPaused) {
        return false;
      }
      if (!panel) {
        addLog('未能打开章节抽屉（.chapter-drawer-panel），请确认当前页面结构正常。', 'error');
        setNotice('warn', '未能打开章节抽屉，已暂停自动切课。', 'drawer:open-fail');
        runtime.statusText = '目录打开失败';
        return false;
      }

      await expandAllCollapsedNodes(panel);
      if (runtime.destroyed || routeEpoch !== runtime.routeEpoch || runtime.routeType !== 'viewResource' || runtime.safetyPaused) {
        return false;
      }
      const nodes = parseDrawerNodes(panel);
      if (nodes.length === 0) {
        addLog('章节抽屉中未检测到任何 .custom-tree-node-content 节点。', 'warn');
        return false;
      }

      if (skipCurrentFirst) {
        markCurrentLessonSkipped(reason, panel);
      }

      const target = pickNextDrawerTarget(nodes, true);
      if (!target) {
        if ((openedByScript || forceCloseDrawer) && settings.autoCloseDrawer) {
          closeDrawer(panel);
        }
        const skippedCount = skippedLessonKeys.size;
        if (!isManual) {
          runtime.courseCompleted = true;
        }
        const msg =
          skippedCount > 0
            ? `已处理完所有可学章节（本会话跳过 ${skippedCount} 个异常/无效节点），自动连播已停止。`
            : settings.skipCompleted
              ? '恭喜！所有可学章节均已完成，自动连播已停止。'
              : '已播放到最后一节，自动连播已停止。';
        runtime.statusText = '已完成';
        setNotice('success', msg, 'course:completed');
        setTitlePrefix('[已完成]');
        addLog(msg, 'success');
        notifyOnce('course:completed', `${SCRIPT_NAME} · 已完成`, msg);
        return false;
      }

      // 安全防线：绝不点击 expand-icon 或项目节点
      if (target.kind === 'project' || target.kind === 'container') {
        addLog(`已阻止误点非学习节点：${target.title} (${target.kind})`, 'warn');
        return false;
      }
      if (hasClass(target.clickTarget, 'expand-icon')) {
        addLog('已阻止点击折叠图标（expand-icon）。', 'error');
        return false;
      }

      const curSelEl = getSelectedDrawerNodeEl();
      const snapshot = {
        selEl: curSelEl,
        selTitle: curSelEl ? textOf(curSelEl.querySelector('.node-title')) : '',
        fileName: textOf(document.querySelector('.file-name')),
        videoEl: findActiveVideo(),
        videoSrc: '',
        iframeSrc: getAttr(document.querySelector('iframe[src*="onlinePreview"]'), 'src'),
        hadInvalid: hasInvalidVideoError(),
        hadEmpty: hasEmptyChapterState(),
        hadPreviewFail: hasPreviewFailure(),
      };
      snapshot.videoSrc = snapshot.videoEl ? String(snapshot.videoEl.currentSrc || snapshot.videoEl.src || '') : '';

      if (!isManual) {
        autoVisitCounts.set(target.key, (autoVisitCounts.get(target.key) || 0) + 1);
      }

      addLog(
        `切换下一节 [${reason}]：${target.title || '未命名'}（${target.kind === 'file' ? '文档' : target.isExternalLink ? '外链视频' : '视频'} / ${target.statusText}）`,
        'info'
      );

      // 点击 .node-title / .node-content-inner（绝不点击 i.expand-icon）
      clickElement(target.clickTarget);

      const switched = await verifyLessonSwitched(target, snapshot);
      if (runtime.destroyed || routeEpoch !== runtime.routeEpoch || runtime.routeType !== 'viewResource' || runtime.safetyPaused) {
        return false;
      }
      if (switched) {
        shouldScheduleScan = true;
        addLog(`切课成功：${target.title || '已更新'}`, 'success');
      } else {
        addLog(`已点击「${target.title || '目标节点'}」，但 3.5s 内未检测到明显 DOM 变化，继续由监听器观察。`, 'warn');
      }

      // 重置本节瞬态状态
      resetCurrentLessonFlags(false);
      currentLesson.key = target.key;
      currentLesson.title = target.title;
      currentLesson.type = target.kind === 'file' ? 'file' : 'video';
      if (target.kind === 'file') {
        currentLesson.docTimerStartedAt = Date.now();
        currentLesson.docKey = getDocumentKey();
      }
      runtime.lastSwitchAt = Date.now();
      clearNoticeByKeyPrefix('autoplay:');
      clearNoticeByKeyPrefix('drawer:');
      clearNoticeByKeyPrefix('course:');
      clearNoticeByKeyPrefix('video:');

      if ((openedByScript || forceCloseDrawer) && settings.autoCloseDrawer) {
        closeDrawer(panel);
      }

      return true;
    } finally {
      if (routeEpoch === runtime.routeEpoch) {
        runtime.isSwitching = false;
      }
      renderStatus();
      if (shouldScheduleScan && !runtime.destroyed && routeEpoch === runtime.routeEpoch && runtime.routeType === 'viewResource') {
        scheduleViewScan();
      }
    }
  }

  // ---- 视频播放控制与事件绑定 ----
  function isVideoMetadataReady(video) {
    return Boolean(
      video &&
        video.isConnected !== false &&
        Number(video.readyState) >= 1 &&
        Number.isFinite(video.duration) &&
        video.duration > 0
    );
  }

  function applyAutoMuteOnly(video) {
    if (!video || video.isConnected === false) return;
    if (settings.autoMute && !video.muted) {
      try {
        video.muted = true;
      } catch (_err) {
        // 忽略
      }
    }
  }

  function applyPlaybackRate(video, rate) {
    if (!video) return;
    const targetRate = ALLOWED_RATES.includes(Number(rate)) ? Number(rate) : 1;
    try {
      if (Math.abs((video.playbackRate || 1) - targetRate) > 0.01) {
        video.playbackRate = targetRate;
      }
    } catch (_err) {
      // 忽略只读异常
    }
  }

  function canAttemptAutoplay(video, triggerReason) {
    // 硬性保护：元数据尚未就绪时绝不提前调用 video.play()！
    // 扬华学堂切课时 resetVideoProperties() 未清空 this.duration，若在 loadedmetadata 前触发 play，
    // onVideoPlay 会携带上一节视频的旧 durationSeconds 创建新学习会话，导致本节进度永远无法满 100%。
    if (!isVideoMetadataReady(video)) return false;

    if (
      triggerReason === 'user-resume' ||
      triggerReason === 'pause-resume' ||
      triggerReason === 'visible-again' ||
      triggerReason === 'gap-replay'
    ) {
      return true;
    }

    const now = Date.now();
    if (!currentLesson.metadataLoadedAt) {
      currentLesson.metadataLoadedAt = now;
    }
    const hasRecord = Boolean(document.querySelector('.video-learning-record'));
    if (hasRecord && !currentLesson.learningRecordSeenAt) {
      currentLesson.learningRecordSeenAt = now;
    }
    if (currentLesson.learningRecordSeenAt) {
      return now - currentLesson.learningRecordSeenAt >= VIDEO_RECORD_READY_SETTLE_MS;
    }
    return now - currentLesson.metadataLoadedAt >= VIDEO_STARTUP_SETTLE_MS;
  }

  function scheduleVideoStartupSettle(video, delayMs) {
    if (!video || video.isConnected === false) return;
    const epoch = runtime.lessonEpoch;
    scheduleTimeout(() => {
      if (
        runtime.destroyed ||
        epoch !== runtime.lessonEpoch ||
        runtime.routeType !== 'viewResource' ||
        !isAutomationActive() ||
        runtime.isSwitching ||
        currentLesson.endedWaiting ||
        video.isConnected === false
      ) {
        return;
      }
      if (video.paused && !video.ended && canAttemptAutoplay(video, 'settle')) {
        ensureVideoPlaying(video, 'settle');
      } else {
        scanViewResource();
      }
    }, Math.max(80, Number(delayMs) || VIDEO_STARTUP_SETTLE_MS + 50));
  }

  function ensureVideoPlaying(video, triggerReason) {
    if (!video || video.isConnected === false) return;
    if (!isAutomationActive() || runtime.isSwitching || video.ended || currentLesson.endedWaiting) {
      return;
    }

    applyAutoMuteOnly(video);

    if (!isVideoMetadataReady(video)) {
      runtime.statusText = '等待视频元数据加载...';
      return;
    }

    applyPlaybackRate(video, settings.playbackRate);

    if (!video.paused) {
      currentLesson.autoplayBlocked = false;
      clearNoticeByKeyPrefix('autoplay:');
      return;
    }

    if (!canAttemptAutoplay(video, triggerReason)) {
      runtime.statusText = '等待平台建立学习会话...';
      return;
    }

    const now = Date.now();
    if (now - currentLesson.lastPlayAttemptAt < 1000 && triggerReason !== 'user-resume') {
      return;
    }
    currentLesson.lastPlayAttemptAt = now;

    let playResult;
    try {
      playResult = video.play();
    } catch (err) {
      handlePlayRejection(video, err);
      return;
    }

    if (playResult && typeof playResult.then === 'function') {
      playResult
        .then(() => {
          currentLesson.autoplayBlocked = false;
          currentLesson.autoplayRetriedMuted = false;
          clearNoticeByKeyPrefix('autoplay:');
          runtime.statusText = '自动连播中';
          renderStatus();
        })
        .catch((err) => {
          handlePlayRejection(video, err);
        });
    } else {
      currentLesson.autoplayBlocked = false;
      clearNoticeByKeyPrefix('autoplay:');
      runtime.statusText = '自动连播中';
      renderStatus();
    }
  }

  function handlePlayRejection(video, err) {
    const errName = err && err.name ? String(err.name) : '';
    if (errName === 'AbortError') return;

    if (errName === 'NotAllowedError') {
      if (!video.muted && !currentLesson.autoplayRetriedMuted) {
        currentLesson.autoplayRetriedMuted = true;
        try {
          video.muted = true;
        } catch (_e) {
          // 忽略
        }
        addLog('自动播放被浏览器策略拦截（NotAllowedError），已自动切换静音并重试。', 'warn');
        try {
          const retryPromise = video.play();
          if (retryPromise && typeof retryPromise.then === 'function') {
            retryPromise
              .then(() => {
                currentLesson.autoplayBlocked = false;
                clearNoticeByKeyPrefix('autoplay:');
                runtime.statusText = '自动连播中（已静音）';
                renderStatus();
              })
              .catch(() => {
                showAutoplayBlockedHint();
              });
          }
          return;
        } catch (_retryErr) {
          showAutoplayBlockedHint();
          return;
        }
      }
      showAutoplayBlockedHint();
      return;
    }

    addLog(`视频播放失败：${errName || '未知错误'} ${err && err.message ? err.message : ''}`.trim(), 'warn');
  }

  function showAutoplayBlockedHint() {
    currentLesson.autoplayBlocked = true;
    const msg = '浏览器拦截了自动播放，请手动点击页面空白处或视频播放按钮一次以激活播放。';
    setNotice('warn', msg, 'autoplay:blocked');
    runtime.statusText = '等待点击激活播放';
    addLog(msg, 'warn');
    renderStatus();
  }

  async function onVideoEnded(video) {
    if (!video || video.isConnected === false) return;
    if (video !== currentLesson.videoEl && findActiveVideo() !== video) return;
    if (!isAutomationActive() || runtime.isSwitching || currentLesson.endedHandled) return;

    currentLesson.endedHandled = true;
    currentLesson.endedWaiting = true;
    currentLesson.endedGraceDone = false;
    const epoch = runtime.lessonEpoch;
    const graceMs = Math.max(1000, Number(settings.endedDelaySec) * 1000);
    const maxPollMs = ENDED_POLL_MAX_MS;

    runtime.statusText = `播完缓冲中 (${settings.endedDelaySec}s)...`;
    addLog(
      `视频已播放结束，先等待 ${settings.endedDelaySec}s 让平台完成异步 ended 心跳与 session/finish 上报...`,
      'info'
    );
    renderStatus();

    // 第一阶段：严格等待缓冲期（默认 3.5s），绝不提前切课打断心跳
    const graceOk = await sleepManaged(graceMs);
    if (
      !graceOk ||
      runtime.destroyed ||
      epoch !== runtime.lessonEpoch ||
      !isAutomationActive() ||
      runtime.isSwitching
    ) {
      currentLesson.endedWaiting = false;
      return;
    }
    currentLesson.endedGraceDone = true;

    // 第二阶段：始终优先通过章节抽屉的 .learning-status.is-completed 验证服务端已完成（completedFlag === "1"）
    // 注意：.video-learning-record__summary 的「有效进度 100%」含前端乐观预测区间，不能替代服务端确认！
    let completedConfirmed = false;
    let confirmedByServerBadge = false;
    let effectivePct = parseEffectiveProgressPercent();
    currentLesson.effectivePercent = effectivePct;

    let openedForCheck = false;
    let panel = getDrawerPanel();
    if (!panel) {
      const res = await openDrawerIfNeeded();
      if (
        runtime.destroyed ||
        epoch !== runtime.lessonEpoch ||
        !isAutomationActive() ||
        runtime.isSwitching
      ) {
        if (res.openedByScript && settings.autoCloseDrawer && res.panel) {
          closeDrawer(res.panel);
        }
        currentLesson.endedWaiting = false;
        return;
      }
      openedForCheck = res.openedByScript;
      panel = res.panel;
    }

    const hasServerBadge = Boolean(panel && hasSelectedNodeLearningStatus(panel));
    if (panel && isCurrentNodeCompleted(panel)) {
      completedConfirmed = true;
      confirmedByServerBadge = true;
    } else if (!hasServerBadge && effectivePct !== null && effectivePct >= 100) {
      // 仅当抽屉不可用或节点无状态徽标（如教师视角）时，才回退到有效进度判定
      completedConfirmed = true;
    } else {
      const pollDeadline = Date.now() + maxPollMs;
      runtime.statusText = '等待服务端确认已完成...';
      renderStatus();
      while (Date.now() < pollDeadline) {
        effectivePct = parseEffectiveProgressPercent();
        currentLesson.effectivePercent = effectivePct;
        const p = getDrawerPanel();
        if (p && isCurrentNodeCompleted(p)) {
          completedConfirmed = true;
          confirmedByServerBadge = true;
          break;
        }
        if ((!p || !hasSelectedNodeLearningStatus(p)) && effectivePct !== null && effectivePct >= 100) {
          completedConfirmed = true;
          break;
        }
        const pollOk = await sleepManaged(1000);
        if (
          !pollOk ||
          runtime.destroyed ||
          epoch !== runtime.lessonEpoch ||
          !isAutomationActive() ||
          runtime.isSwitching
        ) {
          if (openedForCheck && settings.autoCloseDrawer) {
            closeDrawer(getDrawerPanel());
          }
          currentLesson.endedWaiting = false;
          return;
        }
      }
    }

    // 抽屉刚变为「已完成」时，平台 onVideoEnded 紧接着还会发送 session/finish("ended")，额外留出 1.2s 收尾
    if (completedConfirmed && confirmedByServerBadge) {
      runtime.statusText = '服务端已确认完成，收尾缓冲中...';
      addLog('服务端已确认本节「已完成」，额外等待 1.2s 让 session/finish("ended") 完成。', 'success');
      renderStatus();
      const settleOk = await sleepManaged(POST_COMPLETE_SETTLE_MS);
      if (
        !settleOk ||
        runtime.destroyed ||
        epoch !== runtime.lessonEpoch ||
        !isAutomationActive() ||
        runtime.isSwitching
      ) {
        if (openedForCheck && settings.autoCloseDrawer) {
          closeDrawer(getDrawerPanel());
        }
        currentLesson.endedWaiting = false;
        return;
      }
    }

    if (
      runtime.destroyed ||
      epoch !== runtime.lessonEpoch ||
      !isAutomationActive() ||
      runtime.isSwitching
    ) {
      if (openedForCheck && settings.autoCloseDrawer) {
        closeDrawer(getDrawerPanel());
      }
      currentLesson.endedWaiting = false;
      return;
    }

    effectivePct = parseEffectiveProgressPercent();
    currentLesson.effectivePercent = effectivePct;
    const scaleDur = parseLearningRecordScaleDuration();
    const hasDurMismatch =
      scaleDur !== null &&
      Number.isFinite(video.duration) &&
      video.duration > 0 &&
      Math.abs(scaleDur - video.duration) > 5;
    const badgeText = getSelectedNodeStatusText(getDrawerPanel());

    if (!completedConfirmed && effectivePct !== null && effectivePct < 100) {
      const mismatchNote = hasDurMismatch
        ? `（平台记录总时长 ${formatSeconds(scaleDur)} 与视频实际时长 ${formatSeconds(video.duration)} 不一致，从「课程章节」重新进入本节即可校正）`
        : '（可能存在拖动跳过、页面隐藏或心跳延迟）';
      const warnMsg = `视频已播完，但有效进度仅 ${effectivePct}%（<100%，目录状态：${badgeText || '未完成'}）${mismatchNote}。`;
      addLog(warnMsg, 'warn');
      setNotice('warn', warnMsg, 'video:incomplete');

      const gapStart = settings.seekToUncovered && currentLesson.gapReplays < 3 ? getFirstUncoveredStart(video) : null;
      const canGapReplay =
        gapStart !== null && Number.isFinite(video.duration) && gapStart < video.duration - 2;
      if (canGapReplay) {
        currentLesson.gapReplays += 1;
        currentLesson.endedHandled = false;
        currentLesson.endedWaiting = false;
        currentLesson.gapSeekDone = true;
        if (openedForCheck && settings.autoCloseDrawer) {
          closeDrawer(getDrawerPanel());
        }
        addLog(
          `有效进度 ${effectivePct}% 未满，回到未覆盖区间开头 ${formatSeconds(gapStart)} 补播（第 ${currentLesson.gapReplays}/3 次）。`,
          'warn'
        );
        try {
          video.currentTime = Math.max(0, gapStart - 0.2);
        } catch (_err) {
          // 忽略
        }
        ensureVideoPlaying(video, 'gap-replay');
        renderStatus();
        return;
      }

      if (settings.replayIfIncomplete && currentLesson.replayAttempts < 1) {
        currentLesson.replayAttempts += 1;
        currentLesson.endedHandled = false;
        currentLesson.endedWaiting = false;
        if (openedForCheck && settings.autoCloseDrawer) {
          closeDrawer(getDrawerPanel());
        }
        addLog('已开启「未满100%重播一次」，尝试从头重新播放（不修改 currentTime）。', 'warn');
        try {
          const p = video.play();
          if (p && typeof p.catch === 'function') {
            p.catch((err) => handlePlayRejection(video, err));
          }
        } catch (err) {
          handlePlayRejection(video, err);
        }
        renderStatus();
        return;
      }
      addLog('按当前设置继续切换下一节（可在设置中开启「未满100%时重播一次」）。', 'info');
    } else if (!completedConfirmed) {
      addLog(
        `等待服务端「已完成」标记已达上限（${Math.round(maxPollMs / 1000)}s，当前目录状态：${badgeText || '未知'}），将尝试继续切换下一节。`,
        'warn'
      );
    }

    currentLesson.endedWaiting = false;
    await advanceToNextLesson('video-ended', { forceCloseDrawer: openedForCheck });
  }

  function bindVideoElement(video) {
    if (!video || boundVideos.has(video)) return;
    boundVideos.add(video);

    // 新挂载的 <video> 表明 VideoPlayer :key 可能已重建
    if (currentLesson.videoEl !== video) {
      currentLesson.videoEl = video;
      resetCurrentLessonFlags(true);
      currentLesson.type = 'video';
      currentLesson.title = getCurrentDisplayTitle();
      currentLesson.key = getLessonSignature();
      currentLesson.videoMountedAt = Date.now();
      clearNoticeByKeyPrefix('video:invalid');
      addLog(`检测到新视频元素挂载：${currentLesson.title || '未命名视频'}`, 'info');
    }

    // 先仅静音（不会触发 play 事件，且能让平台自身的 autoplay / videoPlayer.play() 直接成功）
    applyAutoMuteOnly(video);

    video.addEventListener('loadedmetadata', () => {
      if (video.isConnected === false || runtime.routeType !== 'viewResource') return;
      const newSrc = String(video.currentSrc || video.src || '');
      if (currentLesson.videoSrc && newSrc && newSrc !== currentLesson.videoSrc) {
        resetCurrentLessonFlags(false);
        currentLesson.type = 'video';
        currentLesson.title = getCurrentDisplayTitle();
        currentLesson.key = getLessonSignature();
        currentLesson.videoMountedAt = Date.now();
      }
      if (newSrc) currentLesson.videoSrc = newSrc;
      currentLesson.metadataLoadedAt = Date.now();
      applyAutoMuteOnly(video);
      applyPlaybackRate(video, settings.playbackRate);
      if (isAutomationActive()) {
        scheduleVideoStartupSettle(video, VIDEO_STARTUP_SETTLE_MS + 50);
      }
      renderStatus();
    });

    video.addEventListener('canplay', () => {
      if (video.isConnected === false || runtime.routeType !== 'viewResource') return;
      if (isAutomationActive() && video.paused && !video.ended && canAttemptAutoplay(video, 'canplay')) {
        ensureVideoPlaying(video, 'canplay');
      }
    });

    video.addEventListener('play', () => {
      if (video.isConnected === false || runtime.routeType !== 'viewResource') return;
      currentLesson.autoplayBlocked = false;
      clearNoticeByKeyPrefix('autoplay:');
      if (isAutomationActive()) {
        runtime.statusText = '自动连播中';
      }
      renderStatus();
    });

    video.addEventListener('pause', () => {
      if (video.isConnected === false || runtime.routeType !== 'viewResource') return;
      if (
        !isAutomationActive() ||
        video.ended ||
        runtime.isSwitching ||
        currentLesson.endedWaiting ||
        !isVideoMetadataReady(video)
      ) {
        renderStatus();
        return;
      }
      if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 1) {
        renderStatus();
        return;
      }
      if (document.hidden) {
        renderStatus();
        return;
      }
      const epoch = runtime.lessonEpoch;
      const now = Date.now();
      if (now - currentLesson.lastPausedRetryAt < 1500) return;
      currentLesson.lastPausedRetryAt = now;
      scheduleTimeout(() => {
        if (
          epoch !== runtime.lessonEpoch ||
          !isAutomationActive() ||
          video.isConnected === false ||
          !video.paused ||
          video.ended ||
          runtime.isSwitching ||
          document.hidden ||
          !isVideoMetadataReady(video)
        ) {
          return;
        }
        if (Number.isFinite(video.duration) && video.duration > 0 && video.currentTime >= video.duration - 1) {
          return;
        }
        ensureVideoPlaying(video, 'pause-resume');
      }, 600);
      renderStatus();
    });

    video.addEventListener('ended', () => {
      onVideoEnded(video);
    });

    video.addEventListener('error', () => {
      if (video.isConnected === false || runtime.routeType !== 'viewResource') return;
      if (!isAutomationActive() || runtime.isSwitching) return;
      const epoch = runtime.lessonEpoch;
      scheduleTimeout(() => {
        if (
          epoch !== runtime.lessonEpoch ||
          !isAutomationActive() ||
          runtime.isSwitching ||
          video.isConnected === false
        ) {
          return;
        }
        if (hasInvalidVideoError() || hasEmptyChapterState()) {
          handleSpecialStates();
        } else if (video.error) {
          addLog(`视频加载错误（code=${video.error.code || '?'}），准备跳过当前异常节点。`, 'warn');
          advanceToNextLesson('video-error', { skipCurrent: true });
        }
      }, 1500);
    });

    video.addEventListener('ratechange', () => {
      renderStatus();
    });

    video.addEventListener('timeupdate', () => {
      const now = Date.now();
      if (now - lastUiProgressUpdateAt >= 1000) {
        lastUiProgressUpdateAt = now;
        currentLesson.effectivePercent = parseEffectiveProgressPercent();
        renderStatus();
      }
    });

    // 若挂载时元数据已就绪（例如测试夹具或已缓存视频），记录就绪时刻并安排启动兜底；
    // 若 readyState === 0 则绝对等待 loadedmetadata，绝不提前调用 play()！
    if (isVideoMetadataReady(video)) {
      currentLesson.metadataLoadedAt = Date.now();
      applyPlaybackRate(video, settings.playbackRate);
      if (isAutomationActive()) {
        if (document.querySelector('.video-learning-record')) {
          currentLesson.learningRecordSeenAt = Date.now();
          scheduleVideoStartupSettle(video, VIDEO_RECORD_READY_SETTLE_MS + 50);
        } else {
          scheduleVideoStartupSettle(video, VIDEO_STARTUP_SETTLE_MS + 50);
        }
      }
    } else if (isAutomationActive()) {
      runtime.statusText = '等待视频元数据加载...';
    }
  }

  // ---- 文档（file）停留与完成检测 ----
  function handleDocumentMode() {
    // 使用不依赖章节抽屉开关状态的文档 key，避免打开抽屉校验 .is-completed 时重置计时
    const docKey = getDocumentKey();
    if (currentLesson.type !== 'file' || currentLesson.docKey !== docKey) {
      currentLesson.type = 'file';
      currentLesson.docKey = docKey;
      currentLesson.docTimerStartedAt = Date.now();
      currentLesson.docCompleted = false;
      currentLesson.docCheckInFlight = false;
      currentLesson.docOpenedDrawer = false;
      currentLesson.title = getCurrentDisplayTitle();
      addLog(
        `检测到文档/课件模式：${currentLesson.title || '未命名文档'}（${settings.autoStudyDocs ? `将至少停留 ${settings.docMinWaitSec}s` : '已设置跳过文档'}）`,
        'info'
      );
    }

    if (!isAutomationActive() || runtime.isSwitching) return;

    if (!settings.autoStudyDocs) {
      addLog('已关闭「自动学习文档」，将跳过当前文档并切换下一节。', 'info');
      advanceToNextLesson('doc-disabled', { skipCurrent: true });
      return;
    }

    const elapsedMs = Date.now() - currentLesson.docTimerStartedAt;
    const minWaitMs = Math.max(12, settings.docMinWaitSec) * 1000;
    const maxWaitMs = Math.max(minWaitMs + 3000, settings.docMaxWaitSec * 1000);

    if (elapsedMs < minWaitMs) {
      const remainSec = Math.ceil((minWaitMs - elapsedMs) / 1000);
      runtime.statusText = `文档学习中（剩余 >=${remainSec}s）`;
      return;
    }

    const panel = getDrawerPanel();
    if (panel && isCurrentNodeCompleted(panel)) {
      if (!currentLesson.docCompleted) {
        currentLesson.docCompleted = true;
        addLog('文档已检测到「已完成」状态，准备切换下一节。', 'success');
        advanceToNextLesson('doc-completed', { forceCloseDrawer: currentLesson.docOpenedDrawer });
      }
      return;
    }

    if (!panel && elapsedMs >= minWaitMs && elapsedMs < maxWaitMs) {
      runtime.statusText = '文档计时达标，正在确认完成状态...';
      if (!currentLesson.docCompleted && !currentLesson.docCheckInFlight && !runtime.isSwitching) {
        currentLesson.docCheckInFlight = true;
        const routeEpoch = runtime.routeEpoch;
        openDrawerIfNeeded()
          .then((res) => {
            if (
              runtime.destroyed ||
              routeEpoch !== runtime.routeEpoch ||
              !isAutomationActive() ||
              runtime.isSwitching ||
              currentLesson.docKey !== docKey
            ) {
              if (res.openedByScript && settings.autoCloseDrawer && res.panel) {
                closeDrawer(res.panel);
              }
              return;
            }
            if (res.openedByScript) {
              currentLesson.docOpenedDrawer = true;
            }
            if (res.panel && isCurrentNodeCompleted(res.panel)) {
              currentLesson.docCompleted = true;
              addLog('文档已确认「已完成」状态，准备切换下一节。', 'success');
              advanceToNextLesson('doc-completed', { forceCloseDrawer: currentLesson.docOpenedDrawer });
            }
          })
          .finally(() => {
            currentLesson.docCheckInFlight = false;
          });
      }
      return;
    }

    if (elapsedMs >= maxWaitMs) {
      addLog(
        `文档停留已达上限 ${Math.round(maxWaitMs / 1000)}s（未检测到已完成标记，可能为外链课件或接口延迟），将跳过并切换下一节。`,
        'warn'
      );
      currentLesson.docCompleted = true;
      advanceToNextLesson('doc-timeout', {
        skipCurrent: true,
        forceCloseDrawer: currentLesson.docOpenedDrawer,
      });
    } else {
      const remainMaxSec = Math.ceil((maxWaitMs - elapsedMs) / 1000);
      runtime.statusText = `等待文档完成标记（上限余 ${remainMaxSec}s）`;
    }
  }

  // ---- 无效视频 / 空章节 / 预览失败处理 ----
  function handleSpecialStates() {
    if (!isAutomationActive() || runtime.isSwitching) return false;

    const sig = getLessonSignature() || getCurrentDisplayTitle() || 'unknown';
    const loadingNow = hasMiddleLoadingMask();

    if (hasEmptyChapterState()) {
      if (loadingNow) {
        currentLesson.emptyFirstSeenAt = 0;
        runtime.statusText = '等待资源加载...';
        return true;
      }
      const now = Date.now();
      if (currentLesson.emptyFirstSeenKey !== sig || !currentLesson.emptyFirstSeenAt) {
        currentLesson.emptyFirstSeenKey = sig;
        currentLesson.emptyFirstSeenAt = now;
        runtime.statusText = '等待章节资源加载...';
        const epoch = runtime.lessonEpoch;
        scheduleTimeout(() => {
          if (epoch === runtime.lessonEpoch && runtime.routeType === 'viewResource') {
            scanViewResource();
          }
        }, INVALID_VIDEO_GRACE_MS + 100);
        return true;
      }
      if (now - currentLesson.emptyFirstSeenAt < INVALID_VIDEO_GRACE_MS) {
        runtime.statusText = '等待章节资源加载...';
        return true;
      }
      currentLesson.type = 'empty';
      runtime.statusText = '空章节，准备跳过';
      if (currentLesson.emptyHandledKey !== sig) {
        currentLesson.emptyHandledKey = sig;
        addLog('持续检测到空章节/「暂无关联资源」，即将跳过并切换下一节。', 'warn');
        advanceToNextLesson('empty-chapter', { skipCurrent: true });
      }
      return true;
    }
    currentLesson.emptyFirstSeenAt = 0;

    if (hasInvalidVideoError()) {
      // 扬华学堂切课/刷新期间 resourceInfo 尚未返回时 videoPreviewUrl 为空，会短暂渲染「当前视频链接无效，无法播放！」
      // 必须持续超过 INVALID_VIDEO_GRACE_MS (6s) 且无 <video> 与 loading 遮罩，才确认是真无效视频，避免误跳过和误报黄条。
      if (loadingNow) {
        currentLesson.invalidFirstSeenAt = 0;
        runtime.statusText = '等待视频资源加载...';
        return true;
      }
      const now = Date.now();
      if (currentLesson.invalidFirstSeenKey !== sig || !currentLesson.invalidFirstSeenAt) {
        currentLesson.invalidFirstSeenKey = sig;
        currentLesson.invalidFirstSeenAt = now;
        runtime.statusText = '等待视频资源加载...';
        const epoch = runtime.lessonEpoch;
        scheduleTimeout(() => {
          if (epoch === runtime.lessonEpoch && runtime.routeType === 'viewResource') {
            scanViewResource();
          }
        }, INVALID_VIDEO_GRACE_MS + 100);
        return true;
      }
      if (now - currentLesson.invalidFirstSeenAt < INVALID_VIDEO_GRACE_MS) {
        runtime.statusText = '等待视频资源加载...';
        return true;
      }
      currentLesson.type = 'invalid';
      runtime.statusText = '视频链接无效，准备跳过';
      if (currentLesson.invalidHandledKey !== sig) {
        currentLesson.invalidHandledKey = sig;
        addLog('持续 6s 检测到「当前视频链接无效，无法播放！」，即将记录跳过并切换下一节。', 'warn');
        setNotice('warn', '当前视频链接无效，已自动跳过并继续寻找下一节。', 'video:invalid');
        advanceToNextLesson('invalid-video', { skipCurrent: true });
      }
      return true;
    }
    currentLesson.invalidFirstSeenAt = 0;

    if (hasPreviewFailure()) {
      runtime.statusText = '文件预览失败';
      if (!currentLesson.reloadAttempted) {
        const reloadBtn = findPreviewReloadButton();
        if (reloadBtn) {
          currentLesson.reloadAttempted = true;
          addLog('检测到「文件预览失败」，正在尝试点击「重新加载」（仅重试 1 次）。', 'warn');
          clickElement(reloadBtn);
          return true;
        }
      }
      if (currentLesson.previewFailHandledKey !== sig) {
        currentLesson.previewFailHandledKey = sig;
        addLog('「文件预览失败」重试后仍无法加载，即将跳过并切换下一节。', 'warn');
        const epoch = runtime.lessonEpoch;
        scheduleTimeout(() => {
          if (epoch === runtime.lessonEpoch && isAutomationActive() && hasPreviewFailure()) {
            advanceToNextLesson('preview-failed', { skipCurrent: true });
          }
        }, 1000);
      }
      return true;
    }

    return false;
  }

  // 打开的是已满 100% 有效进度的视频时，自动跳到下一个未完成的资源（每节只判断一次）
  function maybeJumpFromCompletedVideo(video) {
    if (!settings.autoJumpUnfinished || !settings.skipCompleted) return false;
    if (currentLesson.completedJumpChecked || runtime.isSwitching) return false;
    if (!isVideoMetadataReady(video)) return false;
    const pct = parseEffectiveProgressPercent();
    if (pct === null) return false;
    currentLesson.completedJumpChecked = true;
    if (pct < 100 || video.ended || currentLesson.endedHandled) return false;
    if (video.duration <= 10 || video.currentTime > 5) return false;
    // 防止 99.6% 四舍五入为 100% 但实际未覆盖完时被误跳过
    const rec = parseVideoRecord(video.duration);
    if (rec.recordPoint !== null && rec.recordPoint < video.duration - 2) return false;
    const openPanel = getDrawerPanel();
    if (openPanel && hasSelectedNodeLearningStatus(openPanel) && !isCurrentNodeCompleted(openPanel)) {
      return false;
    }
    addLog(`当前视频有效进度已 ${pct}%，自动跳转到下一个未完成资源。`, 'info');
    advanceToNextLesson('jump-unfinished');
    return true;
  }

  function scanViewResource() {
    if (runtime.routeType !== 'viewResource' || runtime.safetyPaused) return;

    // 同步当前已打开的抽屉统计（不主动反复打开抽屉）
    const openPanel = getDrawerPanel();
    if (openPanel) {
      parseDrawerNodes(openPanel);
    }

    const video = findActiveVideo();
    if (video) {
      currentLesson.invalidFirstSeenAt = 0;
      currentLesson.emptyFirstSeenAt = 0;
      clearNoticeByKeyPrefix('video:invalid');
      bindVideoElement(video);
      if (currentLesson.videoEl !== video) {
        currentLesson.videoEl = video;
      }
      const nextTitle = getCurrentDisplayTitle();
      if (nextTitle) currentLesson.title = nextTitle;
      currentLesson.effectivePercent = parseEffectiveProgressPercent();

      // 若学习记录条刚刚出现（说明 session/start 已返回），安排 300ms 后的播放兜底检查
      if (document.querySelector('.video-learning-record') && !currentLesson.learningRecordSeenAt) {
        currentLesson.learningRecordSeenAt = Date.now();
        if (isAutomationActive() && video.paused && !video.ended && isVideoMetadataReady(video)) {
          scheduleVideoStartupSettle(video, VIDEO_RECORD_READY_SETTLE_MS + 50);
        }
      }

      checkDurationMismatch(video);

      if (isAutomationActive() && !currentLesson.endedWaiting && !runtime.isSwitching) {
        if (maybeJumpFromCompletedVideo(video)) {
          renderStatus();
          return;
        }
        if (settings.seekToUncovered && !currentLesson.gapSeekDone && !video.ended && isVideoMetadataReady(video)) {
          if (video.currentTime > 20) {
            currentLesson.gapSeekDone = true;
          } else {
            seekToUncoveredStart(video, '开播');
          }
        }
        if (video.ended && !currentLesson.endedHandled) {
          onVideoEnded(video);
        } else if (video.paused && !video.ended) {
          ensureVideoPlaying(video, 'scan');
        } else if (!video.paused) {
          runtime.statusText = '自动连播中';
        }
      } else if (runtime.userPaused || !settings.enabled) {
        runtime.statusText = '已手动暂停';
      } else if (runtime.courseCompleted) {
        runtime.statusText = '已完成';
      }
      renderStatus();
      return;
    }

    // 没有 <video> 元素时：先检查异常/空章节
    if (handleSpecialStates()) {
      renderStatus();
      return;
    }

    // 检测文档（file）模式
    if (isDocumentMode()) {
      handleDocumentMode();
      renderStatus();
      return;
    }

    // 可能是切换视频时 Vue 短暂卸载组件
    if (isAutomationActive() && !runtime.isSwitching) {
      runtime.statusText = '等待资源加载...';
    } else if (runtime.userPaused || !settings.enabled) {
      runtime.statusText = '已手动暂停';
    }
    renderStatus();
  }

  // ---- MutationObserver 与 SPA 路由监控 ----
  function scheduleViewScan() {
    if (observerDebounceTimer !== null) return;
    observerDebounceTimer = setTimeout(() => {
      observerDebounceTimer = null;
      if (!runtime.destroyed && runtime.routeType === 'viewResource') {
        scanViewResource();
      }
    }, 60);
  }

  function startDomObserver() {
    if (domObserver || typeof MutationObserver !== 'function') return;
    const root = document.body || document.documentElement;
    if (!root) return;
    domObserver = new MutationObserver(() => {
      if (runtime.routeType === 'viewResource') {
        scheduleViewScan();
      }
    });
    try {
      domObserver.observe(root, { childList: true, subtree: true });
    } catch (_err) {
      domObserver = null;
    }
  }

  function stopDomObserver() {
    if (observerDebounceTimer !== null) {
      clearTimeout(observerDebounceTimer);
      observerDebounceTimer = null;
    }
    if (domObserver) {
      try {
        domObserver.disconnect();
      } catch (_err) {
        // 忽略
      }
      domObserver = null;
    }
  }

  function handleRouteEntered(isInitial) {
    const info = classifyRoute(window.location);
    const newLessonId = getQueryParam('lessonId');
    const prevRouteType = runtime.routeType;
    const prevUrl = runtime.url;

    runtime.url = window.location.href || '';
    runtime.routeType = info.type;
    runtime.routeDetail = info.detail;
    runtime.routeEpoch += 1;
    runtime.isSwitching = false;
    clearAllPendingTimeouts();

    if (newLessonId && newLessonId !== runtime.lessonIdParam) {
      runtime.lessonIdParam = newLessonId;
      skippedLessonKeys.clear();
      autoVisitCounts.clear();
      runtime.courseCompleted = false;
    }

    if (prevRouteType !== info.type || isInitial || (info.type === 'viewResource' && prevUrl !== runtime.url)) {
      resetCurrentLessonFlags(false);
    }
    if (info.type === 'course-chapter' && (prevRouteType !== info.type || isInitial)) {
      runtime.chapterAutoStartDone = false;
    }

    if (evaluateSafety()) {
      stopDomObserver();
      renderAll();
      return;
    }

    clearNoticeByKeyPrefix('course:');
    clearNoticeByKeyPrefix('autoplay:');
    clearNoticeByKeyPrefix('video:');

    if (info.type === 'teaching-classroom') {
      stopDomObserver();
      runtime.statusText = '课程大厅（待进入课程）';
      const lobbyTip =
        '当前在课程大厅：请点击「进入课堂」→「课程章节」进入任意视频或课件后，将在此自动连播。';
      setNotice('info', lobbyTip, 'route:lobby');
      if (isInitial || prevRouteType !== info.type) {
        addLog('已进入课程大厅，脚本不会自动点击课程卡片。', 'info');
      }
    } else if (info.type === 'course-notice') {
      stopDomObserver();
      runtime.noticeHasChapterBtn = Boolean(findCourseChapterMenuTarget());
      runtime.statusText = '课程空间（请进入章节）';
      if (!checkCourseLoadErrorNotice()) {
        setNotice('info', '请点击页面菜单中的「课程章节」（或下方按钮）进入资源列表。', 'route:notice');
      }
      if (isInitial || prevRouteType !== info.type) {
        addLog('已进入课程空间，请前往「课程章节」。', 'info');
      }
    } else if (info.type === 'course-chapter') {
      stopDomObserver();
      runtime.chapterStats = parseChapterPageResources();
      runtime.statusText = '课程章节页';
      if (!checkCourseLoadErrorNotice()) {
        setNotice(
          'info',
          `已识别未完成可学资源 ${runtime.chapterStats.unfinished} 项（已排除项目 ${runtime.chapterStats.projects} 项）。点击下方按钮即可从首个未完成资源开始。`,
          'route:chapter'
        );
      }
      if (isInitial || prevRouteType !== info.type) {
        addLog(
          `课程章节统计：总计 ${runtime.chapterStats.total}，未完成可学 ${runtime.chapterStats.unfinished}，已完成 ${runtime.chapterStats.completed}，项目 ${runtime.chapterStats.projects}。`,
          'info'
        );
      }
    } else if (info.type === 'viewResource') {
      clearNoticeByKeyPrefix('route:');
      runtime.statusText = isAutomationActive() ? '监测播放中' : '已手动暂停';
      startDomObserver();
      if (isInitial || prevRouteType !== info.type) {
        addLog('已进入资源播放页（viewResource），启动动态播放监测引擎。', 'info');
      }
      scanViewResource();
    } else {
      stopDomObserver();
      runtime.statusText = '待机中';
      clearNoticeByKeyPrefix('route:');
    }

    renderAll();
  }

  function checkRouteChange() {
    if (runtime.destroyed) return;
    const currentUrl = window.location.href || '';
    if (currentUrl !== runtime.url) {
      handleRouteEntered(false);
    }
  }

  function onVisibilityChange() {
    if (runtime.destroyed) return;
    if (document.hidden === true) {
      const msg =
        '警告：页面已被隐藏或最小化！扬华学堂会终止当前服务端学习会话（endReason: hidden），请保持本标签页与窗口可见。';
      setNotice('warn', msg, 'visibility:hidden');
      setTitlePrefix('[已隐藏]');
      if (!runtime.lastVisibilityHiddenLog) {
        runtime.lastVisibilityHiddenLog = true;
        addLog(msg, 'warn');
        notifyOnce('visibility:hidden', `${SCRIPT_NAME} · 页面已隐藏`, msg);
      }
    } else {
      if (runtime.lastVisibilityHiddenLog) {
        runtime.lastVisibilityHiddenLog = false;
        runtime.lastNotifyKey = runtime.lastNotifyKey === 'visibility:hidden' ? '' : runtime.lastNotifyKey;
        addLog('页面已恢复可见，等待扬华学堂重新建立学习会话。', 'info');
      }
      clearNoticeByKeyPrefix('visibility:');
      if (!runtime.safetyPaused && !runtime.courseCompleted) {
        setTitlePrefix(runtime.userPaused || !settings.enabled ? '[已暂停]' : '');
      }
      if (runtime.routeType === 'viewResource' && isAutomationActive()) {
        const video = findActiveVideo();
        if (video && video.paused && !video.ended) {
          ensureVideoPlaying(video, 'visible-again');
        }
      }
    }
    renderStatus();
  }

  function onWatchdogTick() {
    if (runtime.destroyed) return;
    if (evaluateSafety()) return;

    if (runtime.routeType === 'course-chapter') {
      runtime.chapterStats = parseChapterPageResources();
      if (!checkCourseLoadErrorNotice()) {
        clearNoticeByKeyPrefix('course:load-error');
        maybeAutoStartFromChapter();
      }
      renderStatus();
    } else if (runtime.routeType === 'course-notice') {
      const hasBtn = Boolean(findCourseChapterMenuTarget());
      if (hasBtn !== runtime.noticeHasChapterBtn) {
        runtime.noticeHasChapterBtn = hasBtn;
        renderActions();
      }
      if (checkCourseLoadErrorNotice()) {
        renderStatus();
      }
    } else if (runtime.routeType === 'viewResource') {
      scanViewResource();
    }
  }

  // ---- 诊断信息导出 ----
  function buildDiagnosticsText() {
    const video = findActiveVideo();
    const openPanel = getDrawerPanel();
    let drawerNodes = [];
    if (openPanel) {
      drawerNodes = parseDrawerNodes(openPanel);
    }
    const selNode = drawerNodes.find((n) => n.selected) || null;
    const summaryEl = document.querySelector('.video-learning-record__summary');
    const diagnostics = {
      script: `${SCRIPT_NAME} v${SCRIPT_VERSION}`,
      timestamp: new Date().toISOString(),
      url: window.location.href || '',
      routeType: runtime.routeType,
      routeDetail: runtime.routeDetail,
      statusText: runtime.statusText,
      automationActive: isAutomationActive(),
      userPaused: runtime.userPaused,
      safetyPaused: runtime.safetyPaused,
      safetyMessage: runtime.safetyMessage,
      pageHidden: Boolean(document.hidden),
      windowFocused: typeof document.hasFocus === 'function' ? Boolean(document.hasFocus()) : null,
      fileName: textOf(document.querySelector('.file-name')),
      videoCount: queryAll(document, 'video').length,
      video: video
        ? {
            paused: Boolean(video.paused),
            muted: Boolean(video.muted),
            ended: Boolean(video.ended),
            playbackRate: video.playbackRate,
            currentTime: Number.isFinite(video.currentTime) ? Number(video.currentTime.toFixed(2)) : null,
            duration: Number.isFinite(video.duration) ? Number(video.duration.toFixed(2)) : null,
            readyState: video.readyState,
            currentSrc: String(video.currentSrc || video.src || '').slice(0, 160),
          }
        : null,
      learningRecordSummary: textOf(summaryEl),
      effectivePercent: parseEffectiveProgressPercent(),
      learningRecord: (() => {
        const dur = video && Number.isFinite(video.duration) ? video.duration : 0;
        const rec = parseVideoRecord(dur);
        const scaleDuration = parseLearningRecordScaleDuration();
        return {
          recordPoint: rec.recordPoint,
          scaleDuration,
          durationMismatch: Boolean(scaleDuration && dur > 0 && Math.abs(scaleDuration - dur) > 5),
          firstUncoveredStart: video ? getFirstUncoveredStart(video) : null,
          covered: rec.covered.map((x) => x.map((v) => Number(v.toFixed(1)))),
          gaps: rec.gaps,
          intervalTags: queryAll(document, '.video-learning-record__interval-tag').map((el) => textOf(el)),
          segmentStyles: queryAll(document, '.video-learning-record__effective-segment').map((el) => getAttr(el, 'style')),
        };
      })(),
      flags: {
        invalidVideo: hasInvalidVideoError(),
        emptyChapter: hasEmptyChapterState(),
        previewFailure: hasPreviewFailure(),
        documentMode: isDocumentMode(),
      },
      drawer: {
        open: Boolean(openPanel),
        summary: runtime.lastDrawerSummary,
        selectedNode: selNode
          ? {
              index: selNode.index,
              title: selNode.title,
              kind: selNode.kind,
              status: selNode.status,
              statusText: selNode.statusText,
              isExternalLink: selNode.isExternalLink,
            }
          : null,
        nodeCount: drawerNodes.length,
      },
      skippedKeys: Array.from(skippedLessonKeys),
      settings: Object.assign({}, settings),
      recentLogs: logs.slice(-20).map((l) => `[${l.time}][${l.level}] ${l.message}`),
    };
    return JSON.stringify(diagnostics, null, 2);
  }

  async function copyDiagnostics() {
    const text = buildDiagnosticsText();
    try {
      if (navigator && navigator.clipboard && typeof navigator.clipboard.writeText === 'function') {
        await navigator.clipboard.writeText(text);
        addLog('已复制 DOM 诊断信息到剪贴板。', 'success');
        setNotice('success', '已复制 DOM 诊断信息到剪贴板，可直接粘贴排查。', 'diag:copied');
        return true;
      }
    } catch (_err) {
      // 回退 execCommand
    }

    try {
      const ta = document.createElement('textarea');
      ta.value = text;
      ta.style.position = 'fixed';
      ta.style.left = '-9999px';
      ta.style.top = '0';
      document.body.appendChild(ta);
      ta.select();
      const ok = typeof document.execCommand === 'function' ? document.execCommand('copy') : false;
      ta.remove();
      if (ok) {
        addLog('已复制 DOM 诊断信息到剪贴板。', 'success');
        setNotice('success', '已复制 DOM 诊断信息到剪贴板，可直接粘贴排查。', 'diag:copied');
        return true;
      }
    } catch (_err) {
      // 忽略
    }

    if (uiRefs.diagBox) {
      uiRefs.diagBox.style.display = 'block';
      uiRefs.diagBox.value = text;
      uiRefs.diagBox.focus();
      uiRefs.diagBox.select();
    }
    addLog('剪贴板不可用，已在面板内展开诊断 JSON，请手动全选复制。', 'warn');
    return false;
  }

  // ---- Shadow DOM 悬浮控制面板（避开 OCS 样式与标签冲突） ----
  let hostEl = null;
  let shadowRoot = null;
  let uiRefs = {};

  function createPanelStyles() {
    return `
      :host {
        all: initial;
        font-family: -apple-system, BlinkMacSystemFont, "Segoe UI", "PingFang SC", "Microsoft YaHei", sans-serif;
        color: #1f2937;
      }
      .yhxt-wrap {
        position: fixed;
        top: 88px;
        right: 20px;
        z-index: 999999;
        width: 312px;
        max-height: calc(100vh - 108px);
        display: flex;
        flex-direction: column;
        background: rgba(255, 255, 255, 0.96);
        border: 1px solid #d1d5db;
        border-radius: 12px;
        box-shadow: 0 12px 32px rgba(15, 23, 42, 0.16);
        overflow: hidden;
        font-size: 12px;
        line-height: 1.45;
        backdrop-filter: blur(8px);
        box-sizing: border-box;
      }
      .yhxt-wrap.yhxt-collapsed {
        width: auto;
        min-width: 128px;
        border-radius: 999px;
      }
      .yhxt-header {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
        padding: 9px 12px;
        background: linear-gradient(135deg, #1d4ed8, #2563eb);
        color: #ffffff;
        cursor: move;
        user-select: none;
      }
      .yhxt-title-group {
        display: flex;
        align-items: center;
        gap: 6px;
        min-width: 0;
      }
      .yhxt-dot {
        width: 8px;
        height: 8px;
        border-radius: 50%;
        background: #9ca3af;
        flex: 0 0 auto;
      }
      .yhxt-dot.is-running { background: #4ade80; }
      .yhxt-dot.is-paused { background: #fbbf24; }
      .yhxt-dot.is-error { background: #f87171; }
      .yhxt-dot.is-done { background: #38bdf8; }
      .yhxt-title {
        font-size: 13px;
        font-weight: 600;
        white-space: nowrap;
        overflow: hidden;
        text-overflow: ellipsis;
      }
      .yhxt-pill-state {
        font-size: 11px;
        opacity: 0.92;
        white-space: nowrap;
      }
      .yhxt-icon-btn {
        border: none;
        background: rgba(255, 255, 255, 0.18);
        color: #ffffff;
        width: 22px;
        height: 22px;
        border-radius: 6px;
        cursor: pointer;
        font-size: 14px;
        line-height: 1;
        padding: 0;
        flex: 0 0 auto;
      }
      .yhxt-icon-btn:hover {
        background: rgba(255, 255, 255, 0.3);
      }
      .yhxt-body {
        padding: 10px 12px;
        overflow-y: auto;
        display: flex;
        flex-direction: column;
        gap: 9px;
      }
      .yhxt-wrap.yhxt-collapsed .yhxt-body {
        display: none;
      }
      .yhxt-notice {
        padding: 7px 9px;
        border-radius: 8px;
        font-size: 11.5px;
        line-height: 1.4;
        border: 1px solid transparent;
        word-break: break-word;
      }
      .yhxt-notice.is-info {
        background: #eff6ff;
        border-color: #bfdbfe;
        color: #1e40af;
      }
      .yhxt-notice.is-warn {
        background: #fffbeb;
        border-color: #fde68a;
        color: #92400e;
      }
      .yhxt-notice.is-error {
        background: #fef2f2;
        border-color: #fecaca;
        color: #991b1b;
      }
      .yhxt-notice.is-success {
        background: #ecfdf5;
        border-color: #a7f3d0;
        color: #065f46;
      }
      .yhxt-card {
        background: #f8fafc;
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        padding: 8px 9px;
        display: grid;
        grid-template-columns: 58px 1fr;
        row-gap: 4px;
        column-gap: 6px;
        font-size: 11.5px;
      }
      .yhxt-label {
        color: #64748b;
      }
      .yhxt-val {
        color: #0f172a;
        font-weight: 500;
        word-break: break-all;
      }
      .yhxt-actions {
        display: flex;
        flex-wrap: wrap;
        gap: 6px;
      }
      .yhxt-btn {
        flex: 1 1 auto;
        border: 1px solid #cbd5e1;
        background: #ffffff;
        color: #1e293b;
        border-radius: 7px;
        padding: 6px 9px;
        font-size: 12px;
        font-weight: 500;
        cursor: pointer;
        transition: background 0.15s ease;
      }
      .yhxt-btn:hover:not(:disabled) {
        background: #f1f5f9;
      }
      .yhxt-btn:disabled {
        opacity: 0.5;
        cursor: not-allowed;
      }
      .yhxt-btn-primary {
        background: #2563eb;
        border-color: #2563eb;
        color: #ffffff;
      }
      .yhxt-btn-primary:hover:not(:disabled) {
        background: #1d4ed8;
      }
      .yhxt-btn-danger {
        background: #f59e0b;
        border-color: #d97706;
        color: #ffffff;
      }
      .yhxt-btn-danger:hover:not(:disabled) {
        background: #d97706;
      }
      .yhxt-details {
        border: 1px solid #e2e8f0;
        border-radius: 8px;
        background: #ffffff;
        overflow: hidden;
      }
      .yhxt-details summary {
        padding: 6px 9px;
        cursor: pointer;
        font-weight: 600;
        color: #334155;
        background: #f8fafc;
        user-select: none;
      }
      .yhxt-settings {
        padding: 8px 9px;
        display: flex;
        flex-direction: column;
        gap: 6px;
        font-size: 11.5px;
      }
      .yhxt-row {
        display: flex;
        align-items: center;
        justify-content: space-between;
        gap: 8px;
      }
      .yhxt-check {
        display: flex;
        align-items: center;
        gap: 6px;
        cursor: pointer;
        color: #334155;
      }
      .yhxt-select, .yhxt-input {
        border: 1px solid #cbd5e1;
        border-radius: 5px;
        padding: 2px 6px;
        font-size: 11.5px;
        color: #0f172a;
        background: #ffffff;
      }
      .yhxt-input {
        width: 58px;
      }
      .yhxt-rate-warn {
        font-size: 11px;
        color: #b45309;
        background: #fffbeb;
        border-radius: 5px;
        padding: 4px 6px;
      }
      .yhxt-log-box {
        max-height: 112px;
        overflow-y: auto;
        background: #0f172a;
        color: #e2e8f0;
        border-radius: 7px;
        padding: 6px 8px;
        font-family: ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
        font-size: 10.5px;
        line-height: 1.4;
      }
      .yhxt-log-item {
        margin-bottom: 2px;
        word-break: break-word;
      }
      .yhxt-log-item.is-warn { color: #fcd34d; }
      .yhxt-log-item.is-error { color: #fca5a5; }
      .yhxt-log-item.is-success { color: #86efac; }
      .yhxt-diag-box {
        width: 100%;
        height: 84px;
        box-sizing: border-box;
        font-family: ui-monospace, monospace;
        font-size: 10px;
        border: 1px solid #cbd5e1;
        border-radius: 6px;
        padding: 4px;
      }
    `;
  }

  function applyPanelPosition() {
    if (!uiRefs.wrap) return;
    const w = uiRefs.wrap;
    if (!uiState.position) {
      w.style.top = '88px';
      w.style.right = '20px';
      w.style.left = 'auto';
      return;
    }
    const vw = window.innerWidth || 1280;
    const vh = window.innerHeight || 720;
    const rectWidth = w.offsetWidth || (uiState.collapsed ? 140 : 312);
    const rectHeight = w.offsetHeight || 60;
    const maxLeft = Math.max(8, vw - rectWidth - 8);
    const maxTop = Math.max(8, vh - Math.min(rectHeight, vh - 16) - 8);
    const left = Math.min(Math.max(8, uiState.position.left), maxLeft);
    const top = Math.min(Math.max(8, uiState.position.top), maxTop);
    uiState.position = { left, top };
    w.style.left = `${left}px`;
    w.style.top = `${top}px`;
    w.style.right = 'auto';
  }

  function applyPanelVisibility() {
    if (!hostEl) return;
    const shouldHide = uiState.hidden || runtime.fullscreenHidden;
    hostEl.style.display = shouldHide ? 'none' : '';
  }

  function setupDragging(header, wrap) {
    let dragging = false;
    let startX = 0;
    let startY = 0;
    let originLeft = 0;
    let originTop = 0;

    header.addEventListener('pointerdown', (e) => {
      if (e.target && e.target.closest && e.target.closest('button')) return;
      dragging = true;
      startX = e.clientX;
      startY = e.clientY;
      const rect = typeof wrap.getBoundingClientRect === 'function' ? wrap.getBoundingClientRect() : null;
      originLeft = rect && Number.isFinite(rect.left) ? rect.left : (window.innerWidth || 1280) - 332;
      originTop = rect && Number.isFinite(rect.top) ? rect.top : 88;
      if (typeof header.setPointerCapture === 'function' && e.pointerId !== undefined) {
        try {
          header.setPointerCapture(e.pointerId);
        } catch (_err) {
          // 忽略
        }
      }
    });

    const onMove = (e) => {
      if (!dragging) return;
      uiState.position = {
        left: originLeft + (e.clientX - startX),
        top: originTop + (e.clientY - startY),
      };
      applyPanelPosition();
    };

    const onUp = () => {
      if (!dragging) return;
      dragging = false;
      persistUiState();
    };

    window.addEventListener('pointermove', onMove);
    window.addEventListener('pointerup', onUp);
    window.addEventListener('resize', applyPanelPosition);
  }

  function createPanel() {
    if (hostEl) return;
    const mountParent = document.body || document.documentElement;
    if (!mountParent) return;

    hostEl = document.createElement('div');
    hostEl.id = HOST_ID;
    shadowRoot = hostEl.attachShadow({ mode: 'open' });

    const style = document.createElement('style');
    style.textContent = createPanelStyles();
    shadowRoot.appendChild(style);

    const wrap = document.createElement('div');
    wrap.className = 'yhxt-wrap' + (uiState.collapsed ? ' yhxt-collapsed' : '');

    // Header
    const header = document.createElement('div');
    header.className = 'yhxt-header';

    const titleGroup = document.createElement('div');
    titleGroup.className = 'yhxt-title-group';
    const dot = document.createElement('span');
    dot.className = 'yhxt-dot';
    const title = document.createElement('span');
    title.className = 'yhxt-title';
    title.textContent = '扬华学堂助手';
    const pillState = document.createElement('span');
    pillState.className = 'yhxt-pill-state';
    titleGroup.appendChild(dot);
    titleGroup.appendChild(title);
    titleGroup.appendChild(pillState);

    const collapseBtn = document.createElement('button');
    collapseBtn.type = 'button';
    collapseBtn.className = 'yhxt-icon-btn';
    collapseBtn.title = '折叠/展开';
    collapseBtn.textContent = uiState.collapsed ? '+' : '−';
    collapseBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      uiState.collapsed = !uiState.collapsed;
      wrap.className = 'yhxt-wrap' + (uiState.collapsed ? ' yhxt-collapsed' : '');
      collapseBtn.textContent = uiState.collapsed ? '+' : '−';
      persistUiState();
      applyPanelPosition();
    });

    header.appendChild(titleGroup);
    header.appendChild(collapseBtn);

    // Body
    const body = document.createElement('div');
    body.className = 'yhxt-body';

    const notice = document.createElement('div');
    notice.className = 'yhxt-notice is-info';
    notice.style.display = 'none';

    // Status Card
    const card = document.createElement('div');
    card.className = 'yhxt-card';

    function makeCardRow(labelText) {
      const l = document.createElement('div');
      l.className = 'yhxt-label';
      l.textContent = labelText;
      const v = document.createElement('div');
      v.className = 'yhxt-val';
      v.textContent = '--';
      card.appendChild(l);
      card.appendChild(v);
      return v;
    }

    const valRoute = makeCardRow('当前页面');
    const valStatus = makeCardRow('运行状态');
    const valLesson = makeCardRow('当前资源');
    const valProgress = makeCardRow('进度信息');

    // Actions
    const actions = document.createElement('div');
    actions.className = 'yhxt-actions';

    const btnToggleRun = document.createElement('button');
    btnToggleRun.type = 'button';
    btnToggleRun.className = 'yhxt-btn yhxt-btn-primary';
    btnToggleRun.addEventListener('click', toggleAutomation);

    const btnNext = document.createElement('button');
    btnNext.type = 'button';
    btnNext.className = 'yhxt-btn';
    btnNext.textContent = '立即切下一节';
    btnNext.addEventListener('click', () => {
      advanceToNextLesson('manual-click', { manual: true });
    });

    const btnStartChapter = document.createElement('button');
    btnStartChapter.type = 'button';
    btnStartChapter.className = 'yhxt-btn yhxt-btn-primary';
    btnStartChapter.textContent = '从首个未完成资源开始学习';
    btnStartChapter.addEventListener('click', startFromFirstUnfinishedChapter);

    const btnJumpChapter = document.createElement('button');
    btnJumpChapter.type = 'button';
    btnJumpChapter.className = 'yhxt-btn yhxt-btn-primary';
    btnJumpChapter.textContent = '前往课程章节';
    btnJumpChapter.addEventListener('click', jumpToCourseChapterFromNotice);

    actions.appendChild(btnToggleRun);
    actions.appendChild(btnNext);
    actions.appendChild(btnStartChapter);
    actions.appendChild(btnJumpChapter);

    // Settings
    const details = document.createElement('details');
    details.className = 'yhxt-details';
    const summary = document.createElement('summary');
    summary.textContent = '设置（默认最稳妥）';
    const settingsBox = document.createElement('div');
    settingsBox.className = 'yhxt-settings';

    function makeCheckbox(labelText, key, onChangeExtra) {
      const label = document.createElement('label');
      label.className = 'yhxt-check';
      const input = document.createElement('input');
      input.type = 'checkbox';
      input.checked = Boolean(settings[key]);
      input.addEventListener('change', () => {
        settings[key] = Boolean(input.checked);
        persistSettings();
        if (onChangeExtra) onChangeExtra(settings[key]);
        renderStatus();
      });
      const span = document.createElement('span');
      span.textContent = labelText;
      label.appendChild(input);
      label.appendChild(span);
      settingsBox.appendChild(label);
      return input;
    }

    makeCheckbox('自动静音（兼容 OCS 默认自动播放）', 'autoMute', (v) => {
      if (v) {
        const video = findActiveVideo();
        if (video) video.muted = true;
      }
    });
    makeCheckbox('跳过已完成章节', 'skipCompleted');
    makeCheckbox('自动学习文档（至少停留 12s）', 'autoStudyDocs', () => {
      if (runtime.routeType === 'course-chapter') {
        runtime.chapterStats = parseChapterPageResources();
      }
    });
    makeCheckbox('自动收起由脚本打开的目录抽屉', 'autoCloseDrawer');
    makeCheckbox('自动跳转到未完成的视频（章节页/已完成视频）', 'autoJumpUnfinished');
    makeCheckbox('从有效记录未覆盖区间开头播放（会写 currentTime，可能导致进度不计入，不建议）', 'seekToUncovered');
    makeCheckbox('播完有效进度 <100% 时重播一次', 'replayIfIncomplete');
    makeCheckbox('异常/完成时显示页面标题前缀', 'titlePrefix', () => {
      if (!settings.titlePrefix) {
        setTitlePrefix('');
      }
    });

    // Playback rate
    const rateRow = document.createElement('div');
    rateRow.className = 'yhxt-row';
    const rateLabel = document.createElement('span');
    rateLabel.textContent = '播放倍速';
    const rateSelect = document.createElement('select');
    rateSelect.className = 'yhxt-select';
    for (const r of ALLOWED_RATES) {
      const opt = document.createElement('option');
      opt.value = String(r);
      opt.textContent = r === 1 ? '1.0x（推荐）' : `${r}x`;
      if (Number(settings.playbackRate) === r) opt.selected = true;
      rateSelect.appendChild(opt);
    }
    const rateWarn = document.createElement('div');
    rateWarn.className = 'yhxt-rate-warn';
    const updateRateWarn = () => {
      rateWarn.textContent =
        settings.playbackRate > 1
          ? `注意：当前 ${settings.playbackRate}x 倍速，扬华学堂服务端是否计入全部有效时长未知，建议默认 1.0x。`
          : '提示：1.0x 最稳妥；>1x 服务端有效时长认定策略未知。';
    };
    rateSelect.addEventListener('change', () => {
      const val = Number(rateSelect.value);
      settings.playbackRate = ALLOWED_RATES.includes(val) ? val : 1;
      persistSettings();
      updateRateWarn();
      const video = findActiveVideo();
      if (video) applyPlaybackRate(video, settings.playbackRate);
      addLog(`播放倍速已调整为 ${settings.playbackRate}x`, settings.playbackRate > 1 ? 'warn' : 'info');
    });
    updateRateWarn();
    rateRow.appendChild(rateLabel);
    rateRow.appendChild(rateSelect);
    settingsBox.appendChild(rateRow);
    settingsBox.appendChild(rateWarn);

    // Ended delay seconds
    const delayRow = document.createElement('div');
    delayRow.className = 'yhxt-row';
    const delayLabel = document.createElement('span');
    delayLabel.textContent = '播完等待秒数';
    const delayInput = document.createElement('input');
    delayInput.type = 'number';
    delayInput.className = 'yhxt-input';
    delayInput.min = '1';
    delayInput.max = '30';
    delayInput.step = '0.5';
    delayInput.value = String(settings.endedDelaySec);
    delayInput.addEventListener('change', () => {
      const num = Number(delayInput.value);
      settings.endedDelaySec = Number.isFinite(num) ? Math.min(30, Math.max(1, num)) : 3.5;
      delayInput.value = String(settings.endedDelaySec);
      persistSettings();
      addLog(`播完等待时间已设为 ${settings.endedDelaySec}s`, 'info');
    });
    delayRow.appendChild(delayLabel);
    delayRow.appendChild(delayInput);
    settingsBox.appendChild(delayRow);

    details.appendChild(summary);
    details.appendChild(settingsBox);

    // Diagnostics & log
    const diagBtn = document.createElement('button');
    diagBtn.type = 'button';
    diagBtn.className = 'yhxt-btn';
    diagBtn.textContent = '复制 DOM 诊断信息';
    diagBtn.addEventListener('click', copyDiagnostics);

    const diagBox = document.createElement('textarea');
    diagBox.className = 'yhxt-diag-box';
    diagBox.readOnly = true;
    diagBox.style.display = 'none';

    const logBox = document.createElement('div');
    logBox.className = 'yhxt-log-box';

    body.appendChild(notice);
    body.appendChild(card);
    body.appendChild(actions);
    body.appendChild(details);
    body.appendChild(diagBtn);
    body.appendChild(diagBox);
    body.appendChild(logBox);

    wrap.appendChild(header);
    wrap.appendChild(body);
    shadowRoot.appendChild(wrap);
    mountParent.appendChild(hostEl);

    uiRefs = {
      wrap,
      header,
      dot,
      pillState,
      collapseBtn,
      notice,
      valRoute,
      valStatus,
      valLesson,
      valProgress,
      btnToggleRun,
      btnNext,
      btnStartChapter,
      btnJumpChapter,
      rateSelect,
      rateWarn,
      delayInput,
      diagBtn,
      diagBox,
      logBox,
    };

    setupDragging(header, wrap);
    applyPanelPosition();
    applyPanelVisibility();
    renderAll();
  }

  function renderNotice() {
    if (!uiRefs.notice) return;
    if (!runtime.notice || !runtime.notice.text) {
      uiRefs.notice.style.display = 'none';
      return;
    }
    uiRefs.notice.style.display = 'block';
    uiRefs.notice.className = `yhxt-notice is-${runtime.notice.level || 'info'}`;
    uiRefs.notice.textContent = runtime.notice.text;
  }

  function renderActions() {
    if (!uiRefs.btnToggleRun) return;
    const isRunning = settings.enabled && !runtime.userPaused && !runtime.safetyPaused && !runtime.courseCompleted;
    uiRefs.btnToggleRun.textContent = isRunning ? '暂停自动连播' : '开启自动连播';
    uiRefs.btnToggleRun.className = isRunning ? 'yhxt-btn yhxt-btn-danger' : 'yhxt-btn yhxt-btn-primary';
    uiRefs.btnToggleRun.disabled = runtime.safetyPaused;

    uiRefs.btnNext.style.display = runtime.routeType === 'viewResource' ? '' : 'none';
    uiRefs.btnNext.disabled = runtime.safetyPaused || runtime.isSwitching;

    uiRefs.btnStartChapter.style.display = runtime.routeType === 'course-chapter' ? '' : 'none';
    uiRefs.btnStartChapter.disabled = runtime.safetyPaused;

    uiRefs.btnJumpChapter.style.display = runtime.routeType === 'course-notice' ? '' : 'none';
    uiRefs.btnJumpChapter.disabled = runtime.safetyPaused || !runtime.noticeHasChapterBtn;
  }

  function renderStatus() {
    if (!uiRefs.valRoute) return;
    const routeLabel =
      runtime.routeType === 'sensitive'
        ? `敏感页（${runtime.routeDetail}）`
        : ROUTE_LABELS[runtime.routeType] || runtime.routeDetail || '其他页面';
    uiRefs.valRoute.textContent = routeLabel;
    uiRefs.valStatus.textContent = runtime.statusText;

    // 指示灯颜色与折叠态文字
    let dotCls = 'yhxt-dot';
    let pill = '待机';
    if (runtime.safetyPaused) {
      dotCls += ' is-error';
      pill = '暂停';
    } else if (runtime.courseCompleted) {
      dotCls += ' is-done';
      pill = '完成';
    } else if (isAutomationActive()) {
      dotCls += ' is-running';
      pill = '连播';
    } else if (runtime.userPaused || !settings.enabled) {
      dotCls += ' is-paused';
      pill = '暂停';
    }
    uiRefs.dot.className = dotCls;
    uiRefs.pillState.textContent = pill;

    // 当前资源与进度
    if (runtime.routeType === 'course-chapter' && runtime.chapterStats) {
      const s = runtime.chapterStats;
      uiRefs.valLesson.textContent = `总计 ${s.total} 项（视频 ${s.videos} / 课件 ${s.files} / 项目 ${s.projects}）`;
      uiRefs.valProgress.textContent = `已完成 ${s.completed} · 未完成可学 ${s.unfinished}`;
    } else if (runtime.routeType === 'viewResource') {
      const title = getCurrentDisplayTitle() || '未识别';
      const typeLabel =
        currentLesson.type === 'file'
          ? '文档'
          : currentLesson.type === 'video'
            ? '视频'
            : currentLesson.type === 'empty'
              ? '空章节'
              : currentLesson.type === 'invalid'
                ? '无效视频'
                : '识别中';
      uiRefs.valLesson.textContent = `[${typeLabel}] ${title}`;

      const video = findActiveVideo();
      if (video) {
        const eff = currentLesson.effectivePercent !== null ? ` · 有效 ${currentLesson.effectivePercent}%` : '';
        const muteTag = video.muted ? '静音' : '有声';
        uiRefs.valProgress.textContent = `${formatSeconds(video.currentTime)} / ${formatSeconds(video.duration)} · ${video.playbackRate || 1}x · ${muteTag}${eff}`;
      } else if (currentLesson.type === 'file' && currentLesson.docTimerStartedAt > 0) {
        const elapsed = Math.floor((Date.now() - currentLesson.docTimerStartedAt) / 1000);
        uiRefs.valProgress.textContent = `文档停留 ${elapsed}s / 最少 ${settings.docMinWaitSec}s`;
      } else {
        uiRefs.valProgress.textContent = runtime.lastDrawerSummary.total
          ? `目录已载入：已完成 ${runtime.lastDrawerSummary.completed} / 待学 ${runtime.lastDrawerSummary.unfinished}`
          : '--';
      }
    } else {
      uiRefs.valLesson.textContent = '--';
      uiRefs.valProgress.textContent = '--';
    }

    renderActions();
  }

  function renderLogs() {
    if (!uiRefs.logBox) return;
    while (uiRefs.logBox.firstChild) {
      uiRefs.logBox.removeChild(uiRefs.logBox.firstChild);
    }
    const recent = logs.slice(-MAX_LOGS);
    for (const item of recent) {
      const row = document.createElement('div');
      row.className = `yhxt-log-item is-${item.level || 'info'}`;
      row.textContent = `[${item.time}] ${item.message}`;
      uiRefs.logBox.appendChild(row);
    }
    uiRefs.logBox.scrollTop = uiRefs.logBox.scrollHeight;
  }

  function renderAll() {
    renderNotice();
    renderStatus();
    renderLogs();
  }

  function toggleAutomation() {
    if (runtime.safetyPaused) {
      addLog('当前处于安全暂停状态，请先离开测验/异常页面。', 'warn');
      return;
    }
    const currentlyRunning = settings.enabled && !runtime.userPaused && !runtime.courseCompleted;
    if (currentlyRunning) {
      runtime.userPaused = true;
      settings.enabled = false;
      persistSettings();
      clearAllPendingTimeouts();
      currentLesson.endedWaiting = false;
      runtime.statusText = '已手动暂停';
      setTitlePrefix('[已暂停]');
      addLog('用户已暂停自动连播。', 'info');
    } else {
      runtime.userPaused = false;
      runtime.courseCompleted = false;
      settings.enabled = true;
      persistSettings();
      clearNoticeByKeyPrefix('course:');
      setTitlePrefix(document.hidden ? '[已隐藏]' : '');
      runtime.statusText = runtime.routeType === 'viewResource' ? '自动连播中' : '已开启（待进入播放页）';
      addLog('用户已开启自动连播。', 'success');
      if (runtime.routeType === 'viewResource') {
        scanViewResource();
      }
    }
    renderStatus();
  }

  // ---- 全屏自适应与菜单命令 ----
  function onFullscreenChange() {
    const fsEl = document.fullscreenElement || document.webkitFullscreenElement || null;
    runtime.fullscreenHidden = Boolean(fsEl);
    applyPanelVisibility();
  }

  function registerMenus() {
    gmRegisterMenu('显示/隐藏控制面板', () => {
      uiState.hidden = !uiState.hidden;
      persistUiState();
      applyPanelVisibility();
    });

    gmRegisterMenu('重置面板位置', () => {
      uiState.position = null;
      uiState.hidden = false;
      persistUiState();
      applyPanelVisibility();
      applyPanelPosition();
    });

    gmRegisterMenu('开启/暂停自动连播', () => {
      toggleAutomation();
    });
  }

  // ---- 启动初始化 ----
  function init() {
    createPanel();
    registerMenus();

    window.addEventListener('popstate', checkRouteChange);
    window.addEventListener('hashchange', checkRouteChange);
    document.addEventListener('visibilitychange', onVisibilityChange);
    document.addEventListener('fullscreenchange', onFullscreenChange);
    document.addEventListener('webkitfullscreenchange', onFullscreenChange);

    // 800ms 轻量 URL 轮询（兼容沙箱 @grant 下宿主 SPA pushState）
    urlPollerTimer = setInterval(checkRouteChange, 800);
    // 1500ms 兜底巡检（兼容 Chromium 后台定时器节流）
    watchdogTimer = setInterval(onWatchdogTick, 1500);

    handleRouteEntered(true);

    if (document.hidden === true) {
      onVisibilityChange();
    }

    // 仅在自动化测试环境标记开启时暴露只读/调试钩子，生产环境零全局污染
    if (window.__SWJTU_YHXT_TEST_ENV__ === true) {
      window.__SWJTU_YHXT_TEST_HOOK__ = Object.freeze({
        getState: () => ({
          routeType: runtime.routeType,
          routeDetail: runtime.routeDetail,
          statusText: runtime.statusText,
          userPaused: runtime.userPaused,
          safetyPaused: runtime.safetyPaused,
          safetyMessage: runtime.safetyMessage,
          courseCompleted: runtime.courseCompleted,
          isSwitching: runtime.isSwitching,
          automationActive: isAutomationActive(),
          chapterStats: runtime.chapterStats,
          currentLesson: {
            key: currentLesson.key,
            title: currentLesson.title,
            type: currentLesson.type,
            endedHandled: currentLesson.endedHandled,
            docTimerStartedAt: currentLesson.docTimerStartedAt,
            docCompleted: currentLesson.docCompleted,
            reloadAttempted: currentLesson.reloadAttempted,
            autoplayBlocked: currentLesson.autoplayBlocked,
            effectivePercent: currentLesson.effectivePercent,
          },
          skippedKeys: Array.from(skippedLessonKeys),
          notice: runtime.notice,
        }),
        getSettings: () => Object.assign({}, settings),
        updateSettings: (patch) => {
          const next = sanitizeSettings(Object.assign({}, settings, patch));
          Object.assign(settings, next);
          runtime.userPaused = !settings.enabled;
          persistSettings();
          renderStatus();
          return Object.assign({}, settings);
        },
        getLogs: () => logs.slice(),
        getDiagnostics: buildDiagnosticsText,
        parseChapterPageResources,
        parseDrawerNodes: () => parseDrawerNodes(getDrawerPanel()),
        advanceToNextLesson,
        startFromFirstUnfinishedChapter,
        jumpToCourseChapterFromNotice,
        toggleAutomation,
        checkRouteChange,
        scanViewResource,
        destroy: () => {
          runtime.destroyed = true;
          clearAllPendingTimeouts();
          stopDomObserver();
          if (urlPollerTimer) clearInterval(urlPollerTimer);
          if (watchdogTimer) clearInterval(watchdogTimer);
        },
      });
    }
  }

  if (document.body) {
    init();
  } else {
    document.addEventListener('DOMContentLoaded', init, { once: true });
  }
})();
