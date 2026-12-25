import fs from 'node:fs';
import path from 'node:path';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { createBrowserEnv, SimEvent, SimMouseEvent } from './dom-shim.mjs';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const ROOT_DIR = path.resolve(__dirname, '..');
const SCRIPT_PATH = path.join(ROOT_DIR, 'swjtu-yhxt-helper.user.js');
const README_PATH = path.join(ROOT_DIR, 'README.md');

const rawBuf = fs.readFileSync(SCRIPT_PATH);
const scriptCode = rawBuf.toString('utf8');
const readmeBuf = fs.readFileSync(README_PATH);
const readmeText = readmeBuf.toString('utf8');

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`PASS  ${name}`);
  } catch (err) {
    results.push({ name, ok: false, error: err });
    console.error(`FAIL  ${name}`);
    console.error(`      ${err && err.stack ? err.stack.split('\n').slice(0, 4).join('\n      ') : err}`);
  }
}

function getShadowPanel(env) {
  const host = env.document.getElementById('swjtu-yhxt-helper-root');
  assert.ok(host, 'Expected #swjtu-yhxt-helper-root host element');
  assert.ok(host.shadowRoot, 'Expected open shadowRoot on host element');
  return { host, shadow: host.shadowRoot };
}

function findButtonByText(shadow, substr) {
  const btns = shadow.querySelectorAll('button');
  return btns.find((b) => (b.textContent || '').includes(substr)) || null;
}

function makeDrawerNode(doc, { kind, title, status = 'unstarted', progressPct = 0, selected = false, externalLink = false, expanded = true, children = [] }) {
  const wrapper = doc.createElement('div');
  wrapper.className = 'custom-tree-node-wrapper';

  const content = doc.createElement('div');
  content.className = 'custom-tree-node-content level-1' + (selected ? ' is-selected' : '');
  content.clicks = 0;

  const inner = doc.createElement('span');
  inner.className = 'node-content-inner';

  if (kind !== 'container') {
    const icon = doc.createElement('span');
    if (externalLink) {
      icon.className = 'resource-icon';
      const img = doc.createElement('img');
      img.setAttribute('src', '/static/img/link_icon.png');
      icon.appendChild(img);
    } else if (kind === 'video') {
      icon.className = 'resource-icon video-icon';
    } else if (kind === 'file') {
      icon.className = 'resource-icon file-icon';
    } else if (kind === 'project') {
      icon.className = 'resource-icon project-icon';
    }
    inner.appendChild(icon);
  }

  const titleSpan = doc.createElement('span');
  titleSpan.className = 'node-title';
  titleSpan.textContent = title;
  inner.appendChild(titleSpan);

  if (kind === 'video' || kind === 'file') {
    const st = doc.createElement('span');
    if (status === 'completed') {
      st.className = 'learning-status is-completed';
      st.textContent = '已完成';
    } else if (status === 'progress') {
      st.className = 'learning-status is-progress';
      st.textContent = `进度 ${progressPct}%`;
    } else {
      st.className = 'learning-status';
      st.textContent = '未完成';
    }
    inner.appendChild(st);
  }

  content.appendChild(inner);

  let expandIcon = null;
  let childrenContainer = null;
  if (children.length > 0) {
    expandIcon = doc.createElement('i');
    expandIcon.className = 'expand-icon el-icon-arrow-right' + (expanded ? ' expanded' : '');
    content.appendChild(expandIcon);

    childrenContainer = doc.createElement('div');
    childrenContainer.className = 'custom-tree-node-children';
    if (expanded) {
      for (const ch of children) childrenContainer.appendChild(ch);
    }

    expandIcon.addEventListener('click', (e) => {
      e.stopPropagation();
      const nowExpanded = !expandIcon.classList.contains('expanded');
      expandIcon.classList.toggle('expanded', nowExpanded);
      if (nowExpanded) {
        if (!childrenContainer.parentNode) wrapper.appendChild(childrenContainer);
        childrenContainer.replaceChildren(...children);
      } else {
        childrenContainer.remove();
      }
    });
  }

  wrapper.appendChild(content);
  if (childrenContainer && expanded) {
    wrapper.appendChild(childrenContainer);
  }

  return { wrapper, content, inner, titleSpan, expandIcon, childrenContainer };
}

function setupViewResourceShell(env, {
  treeSpec,
  initialSelectedIndex = null,
  drawerInitiallyOpen = false,
  onSelectNode = null,
  initialMode = 'video', // 'video' | 'file' | 'invalid' | 'empty' | 'preview-fail'
  initialTitle = '第1节 视频',
  videoSrc = 'https://yhxt.swjtu.edu.cn/mock/v1.mp4',
  effectivePercent = null,
  recordPoint = '01:00',
} = {}) {
  const doc = env.document;
  const clicks = [];
  const expandClicks = [];
  const drawerOpenClicks = [];
  const drawerCloseClicks = [];
  const reloadClicks = [];
  const allNodeRecords = [];

  const root = doc.createElement('div');
  root.className = 'overflow-auto hua-scrollbar';

  const main = doc.createElement('div');
  root.appendChild(main);

  const fileName = doc.createElement('div');
  fileName.className = 'file-name';
  fileName.textContent = initialTitle;
  main.appendChild(fileName);

  const floatBtn = doc.createElement('div');
  floatBtn.className = 'chapter-float-btn';
  floatBtn.textContent = '章节';
  main.appendChild(floatBtn);

  const middle = doc.createElement('div');
  middle.className = 'middle-content';
  main.appendChild(middle);

  doc.body.replaceChildren(root);

  let drawerPanel = null;

  let selectedTitle = null;

  function buildNodeRecursive(spec) {
    const rec = { spec, childrenRecords: [] };
    allNodeRecords.push(rec);
    const builtChildren = (spec.children || []).map(buildNodeRecursive);
    const node = makeDrawerNode(doc, {
      ...spec,
      children: builtChildren.map((c) => c.wrapper),
    });
    Object.assign(rec, node, { childrenRecords: builtChildren });

    if (node.expandIcon) {
      node.expandIcon.addEventListener('click', () => {
        expandClicks.push(spec.title);
      });
    }

    node.content.addEventListener('click', (e) => {
      if (node.expandIcon && e.target === node.expandIcon) return;
      clicks.push({ title: spec.title, kind: spec.kind, targetClass: e.target?.className || '' });
      if (spec.kind === 'project') {
        env.window.open('https://yhxt.swjtu.edu.cn/study/study/project-details?sid=1', '_blank');
        return;
      }
      if (spec.kind === 'container') {
        renderMiddle({ mode: 'empty', title: spec.title });
        return;
      }
      selectedTitle = spec.title;
      for (const r of allNodeRecords) r.content.classList.remove('is-selected');
      node.content.classList.add('is-selected');
      if (onSelectNode) {
        onSelectNode(rec, { renderMiddle, fileName, setNodeStatus, allNodeRecords });
      }
    });

    return rec;
  }

  function setNodeStatus(title, status, progressPct = 0) {
    const rec = allNodeRecords.find((r) => r.spec.title === title);
    if (!rec) return;
    rec.spec.status = status;
    const st = rec.content.querySelector('.learning-status');
    if (!st) return;
    st.className = 'learning-status';
    if (status === 'completed') {
      st.classList.add('is-completed');
      st.textContent = '已完成';
    } else if (status === 'progress') {
      st.classList.add('is-progress');
      st.textContent = `进度 ${progressPct}%`;
    } else {
      st.textContent = '未完成';
    }
  }

  function buildDrawerPanel() {
    if (drawerPanel && drawerPanel.parentNode) return drawerPanel;
    const panel = doc.createElement('div');
    panel.className = 'chapter-drawer-panel';

    const header = doc.createElement('div');
    header.className = 'chapter-drawer-header';
    const closeBtn = doc.createElement('i');
    closeBtn.className = 'el-icon-close chapter-drawer-close';
    closeBtn.addEventListener('click', (e) => {
      e.stopPropagation();
      drawerCloseClicks.push(Date.now());
      panel.remove();
      drawerPanel = null;
    });
    header.appendChild(closeBtn);
    panel.appendChild(header);

    const body = doc.createElement('div');
    body.className = 'chapter-drawer-body';

    allNodeRecords.length = 0;
    for (const item of treeSpec) {
      body.appendChild(buildNodeRecursive(item).wrapper);
    }
    if (selectedTitle !== null) {
      const targetRec = allNodeRecords.find((r) => r.spec.title === selectedTitle);
      if (targetRec) targetRec.content.classList.add('is-selected');
    } else if (initialSelectedIndex !== null && allNodeRecords[initialSelectedIndex]) {
      selectedTitle = allNodeRecords[initialSelectedIndex].spec.title;
      allNodeRecords[initialSelectedIndex].content.classList.add('is-selected');
    }

    panel.appendChild(body);
    panel.addEventListener('click', (e) => e.stopPropagation());
    main.insertBefore(panel, middle);
    drawerPanel = panel;
    return panel;
  }

  floatBtn.addEventListener('click', (e) => {
    e.stopPropagation();
    drawerOpenClicks.push(Date.now());
    buildDrawerPanel();
  });

  function renderMiddle({ mode, title, src, effPct = null }) {
    if (title !== undefined) fileName.textContent = title;
    middle.replaceChildren();
    if (mode === 'video') {
      const shell = doc.createElement('div');
      shell.className = 'video-player-shell';
      const vjs = doc.createElement('div');
      vjs.className = 'video-js';
      const v = doc.createElement('video');
      v.className = 'vjs-tech';
      v.src = src || 'https://yhxt.swjtu.edu.cn/mock/video.mp4';
      vjs.appendChild(v);
      shell.appendChild(vjs);
      if (effPct !== null) {
        const rec = doc.createElement('div');
        rec.className = 'video-learning-record';
        const sum = doc.createElement('div');
        sum.className = 'video-learning-record__summary';
        sum.textContent = `有效记录点 ${recordPoint} / 有效进度 ${effPct}%`;
        rec.appendChild(sum);
        shell.appendChild(rec);
      }
      middle.appendChild(shell);
      return v;
    }
    if (mode === 'file') {
      const wrap = doc.createElement('div');
      wrap.className = 'preview-content-wrapper';
      const tip = doc.createElement('div');
      tip.className = 'preview-size-tip';
      tip.textContent = '由于预览文档的大小限制、部分文件可能无法预览，请直接下载文件';
      const iframe = doc.createElement('iframe');
      iframe.setAttribute('src', src || 'https://yhxt.swjtu.edu.cn/kkfile/onlinePreview?url=mock.pdf');
      wrap.appendChild(tip);
      wrap.appendChild(iframe);
      middle.appendChild(wrap);
      return iframe;
    }
    if (mode === 'invalid') {
      const err = doc.createElement('div');
      err.className = 'empty-video-state';
      err.textContent = '当前视频链接无效，无法播放！';
      middle.appendChild(err);
      return err;
    }
    if (mode === 'empty') {
      const empty = doc.createElement('div');
      empty.className = 'chapter-empty-state';
      empty.textContent = '暂无关联资源';
      middle.appendChild(empty);
      return empty;
    }
    if (mode === 'preview-fail') {
      const wrap = doc.createElement('div');
      const warn = doc.createElement('div');
      warn.textContent = '文件预览失败';
      const btn = doc.createElement('button');
      btn.className = 'el-button';
      btn.textContent = '重新加载';
      btn.addEventListener('click', () => reloadClicks.push(Date.now()));
      wrap.appendChild(warn);
      wrap.appendChild(btn);
      middle.appendChild(wrap);
      return btn;
    }
    return null;
  }

  const initialEl = renderMiddle({ mode: initialMode, title: initialTitle, src: videoSrc, effPct: effectivePercent });
  if (drawerInitiallyOpen) buildDrawerPanel();

  return {
    clicks,
    expandClicks,
    drawerOpenClicks,
    drawerCloseClicks,
    reloadClicks,
    fileName,
    middle,
    initialEl,
    renderMiddle,
    setNodeStatus,
    isDrawerOpen: () => Boolean(doc.querySelector('.chapter-drawer-panel')),
    getSelectedTitle: () => {
      const sel = doc.querySelector('.custom-tree-node-content.is-selected .node-title');
      return sel ? sel.textContent : '';
    },
    getNodes: () => allNodeRecords,
  };
}

function loadUserscript(env, { enableTestHook = true } = {}) {
  if (enableTestHook) {
    env.window.__SWJTU_YHXT_TEST_ENV__ = true;
    env.sandbox.__SWJTU_YHXT_TEST_ENV__ = true;
  }
  env.loadScript(scriptCode);
  return env.window.__SWJTU_YHXT_TEST_HOOK__ || null;
}

// =========================================================================
// 1. Static Hygiene & OCS Desktop Metadata Checks
// =========================================================================
await test('Static: exact filename, UTF-8 without BOM, valid JS syntax', () => {
  assert.equal(path.basename(SCRIPT_PATH), 'swjtu-yhxt-helper.user.js');
  assert.ok(!(rawBuf[0] === 0xef && rawBuf[1] === 0xbb && rawBuf[2] === 0xbf), 'File must not have UTF-8 BOM');
  assert.ok(!(readmeBuf[0] === 0xef && readmeBuf[1] === 0xbb && readmeBuf[2] === 0xbf), 'README must not have UTF-8 BOM');
  assert.ok(!scriptCode.includes('\r\n'), 'Script should use LF line endings');
  execFileSync(process.execPath, ['--check', SCRIPT_PATH], { stdio: 'pipe' });
});

await test('Static: passes OCS Desktop exact metadata regex parsers', () => {
  const blockMatch = scriptCode.match(/\/\/\s+==UserScript==([\s\S]+)\/\/\s+==\/UserScript==/);
  assert.ok(blockMatch, 'OCS metadata block regex failed');
  const metadata = blockMatch[1] || '';
  const lines = metadata.match(/\/\/\s+@(.+?)\s+(.*?)(?:\n|$)/g) || [];
  assert.ok(lines.length >= 7, `Expected >= 7 metadata lines, got ${lines.length}`);

  const parsed = {};
  const multi = {};
  for (const line of lines) {
    const words = line.match(/[\S]+/g) || [];
    const key = (words[1] || '').replace('@', '');
    const value = words.slice(2).join(' ');
    parsed[key] = value;
    (multi[key] ||= []).push(value);
  }

  assert.ok(parsed.name && parsed.name === parsed.name.trim(), 'Missing or untrimmed @name');
  assert.ok(parsed.version && /^\d+\.\d+\.\d+/.test(parsed.version), 'Missing/invalid @version');
  assert.ok(parsed.description && parsed.description.length > 5, 'Missing @description');
  assert.equal(parsed.match, 'https://yhxt.swjtu.edu.cn/*');
  assert.equal(parsed['run-at'], 'document-idle');
  assert.ok('noframes' in parsed, 'Missing @noframes');
  assert.ok(!parsed.noframes.includes('==/UserScript=='), `@noframes swallowed closing tag: ${parsed.noframes}`);
  const grants = multi.grant || [];
  for (const g of ['GM_getValue', 'GM_setValue', 'GM_registerMenuCommand', 'GM_notification']) {
    assert.ok(grants.includes(g), `Missing @grant ${g} (parsed grants: ${grants.join(', ')})`);
  }
  assert.ok(!grants.includes('unsafeWindow'), 'Should not request unsafeWindow');
});

await test('Static: zero native dialogs, zero spoofing/API interception/seeking/quiz auto-answer', () => {
  const stripComments = (src) => src.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
  const codeOnly = stripComments(scriptCode);

  assert.ok(!/\b(?:window\.)?(?:alert|confirm|prompt)\s*\(/.test(codeOnly), 'Found forbidden native dialog call');
  assert.ok(!/defineProperty\s*\(\s*document/.test(codeOnly), 'Found forbidden Object.defineProperty(document, ...)');
  assert.ok(!/document\.(?:hidden|visibilityState|hasFocus)\s*=(?!=)/.test(codeOnly), 'Found forbidden visibility/focus spoofing');
  assert.ok(!/\bfetch\s*\(|XMLHttpRequest|sendBeacon/.test(codeOnly), 'Found forbidden network interception/API call');
  // 仅允许把播放位置移回「有效记录未覆盖区间开头」：开播定位 + 播完补播，共 2 处赋值
  const seekAssignments = codeOnly.match(/\.currentTime\s*=(?!=)/g) || [];
  assert.ok(seekAssignments.length <= 2, `Unexpected extra video.currentTime assignments: ${seekAssignments.length}`);
  assert.ok(/function seekToUncoveredStart/.test(codeOnly), 'currentTime writes must live in the uncovered-interval helper');
  assert.ok(!/\binnerHTML\s*=/.test(codeOnly), 'Expected zero innerHTML assignments');
  assert.ok(!/\bunsafeWindow\b/.test(codeOnly), 'Found forbidden unsafeWindow usage');
  assert.ok(!/\beval\s*\(|new\s+Function\b/.test(codeOnly), 'Found forbidden eval/new Function');
});

await test('Static: zero OCS tag/class collisions, Shadow DOM, top-frame guard, right dock, fullscreenchange', () => {
  const forbiddenNames = [
    'container-element',
    'header-element',
    'modal-element',
    'message-element',
    'base-style-button',
    'base-style-switch',
    'modal-wrapper',
    'edge-drop-zone',
    'tooltip-container',
    'dropdown-content',
  ];
  for (const name of forbiddenNames) {
    assert.ok(!scriptCode.includes(name), `Found OCS collision identifier: ${name}`);
  }
  assert.ok(scriptCode.includes("attachShadow({ mode: 'open' })"), 'Must use open Shadow DOM');
  assert.ok(scriptCode.includes('window.top !== window.self'), 'Must include top-frame guard');
  assert.ok(/right:\s*20px/.test(scriptCode), 'Must dock on right side');
  assert.ok(/z-index:\s*999999\b/.test(scriptCode), 'Expected z-index: 999999');
  assert.ok(scriptCode.includes('fullscreenchange'), 'Must handle fullscreenchange');
});

await test('Static: README.md matches OCS Desktop integration requirements', () => {
  assert.ok(readmeText.includes('swjtu-yhxt-helper.user.js'));
  assert.ok(readmeText.includes('用户脚本') && readmeText.includes('+ 添加本地脚本'));
  assert.ok(readmeText.includes('允许用户脚本'));
  assert.ok(readmeText.includes('ScriptCat') && readmeText.includes('Tampermonkey'));
  assert.ok(readmeText.includes('137'));
  assert.ok(readmeText.includes('endReason: hidden'));
  assert.ok(readmeText.includes('复制 DOM 诊断信息'));
  assert.ok(!readmeText.includes('file:///d:/'), 'README must not contain machine-specific absolute file:/// link');
  assert.ok(readmeText.includes('./swjtu-yhxt-helper.user.js'), 'README should link to ./swjtu-yhxt-helper.user.js');
});

// =========================================================================
// 2. Runtime & Environment Guard Tests
// =========================================================================
await test('Guard: does not inject or render inside an iframe', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?lessonId=1',
    inIframe: true,
  });
  loadUserscript(env, { enableTestHook: true });
  await env.clock.flushMicrotasks();
  assert.equal(env.document.getElementById('swjtu-yhxt-helper-root'), null);
  assert.equal(env.window.__SWJTU_YHXT_TEST_HOOK__, undefined);
});

await test('Guard: production mode does not expose __SWJTU_YHXT_TEST_HOOK__', async () => {
  const env = createBrowserEnv({ url: 'https://yhxt.swjtu.edu.cn/study/teaching-classroom' });
  loadUserscript(env, { enableTestHook: false });
  await env.clock.flushMicrotasks();
  assert.equal(env.window.__SWJTU_YHXT_TEST_HOOK__, undefined);
  getShadowPanel(env);
});

await test('Guard: works with localStorage fallback when GM_* APIs are unavailable', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/teaching-classroom',
    provideGM: false,
  });
  const hook = loadUserscript(env);
  await env.clock.flushMicrotasks();
  hook.updateSettings({ playbackRate: 1.25 });
  const saved = env.localStorage.getItem('swjtu_yhxt_helper:settings_v1');
  assert.ok(saved && JSON.parse(saved).playbackRate === 1.25);
  hook.destroy();
});

await test('UI: registers 3 GM menu commands, fullscreen auto-hide, collapse, drag clamp, diagnostics copy', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/teaching-classroom',
    innerWidth: 1000,
    innerHeight: 600,
  });
  const hook = loadUserscript(env);
  await env.clock.flushMicrotasks();
  const { host, shadow } = getShadowPanel(env);

  const menuNames = env.menuCommands.map((m) => m.name);
  assert.equal(menuNames.length, 3, `Expected 3 menu commands, got ${menuNames.join(', ')}`);
  assert.ok(menuNames.some((n) => n.includes('显示/隐藏')));
  assert.ok(menuNames.some((n) => n.includes('重置面板位置')));
  assert.ok(menuNames.some((n) => n.includes('开启/暂停')));

  // Fullscreen auto-hide
  env.setFullscreen(env.document.createElement('video'));
  assert.equal(host.style.display, 'none');
  env.setFullscreen(null);
  assert.equal(host.style.display, '');

  // Collapse toggle
  const collapseBtn = shadow.querySelector('.yhxt-icon-btn');
  const wrap = shadow.querySelector('.yhxt-wrap');
  collapseBtn.click();
  assert.ok(wrap.classList.contains('yhxt-collapsed'));
  collapseBtn.click();
  assert.ok(!wrap.classList.contains('yhxt-collapsed'));

  // Drag clamping out of bounds
  const header = shadow.querySelector('.yhxt-header');
  header.dispatchEvent(new SimMouseEvent('pointerdown', { clientX: 700, clientY: 100 }));
  env.window.dispatchEvent(new SimMouseEvent('pointermove', { clientX: 5000, clientY: -500 }));
  env.window.dispatchEvent(new SimMouseEvent('pointerup', {}));
  assert.ok(parseFloat(wrap.style.left) <= 1000 - 280 - 8 + 1, `left not clamped: ${wrap.style.left}`);
  assert.ok(parseFloat(wrap.style.top) >= 8, `top not clamped: ${wrap.style.top}`);

  // Reset position menu command
  env.menuCommands.find((m) => m.name.includes('重置面板位置')).fn();
  assert.equal(wrap.style.right, '20px');
  assert.equal(wrap.style.top, '88px');

  // Copy diagnostics
  const diagBtn = findButtonByText(shadow, '复制 DOM 诊断信息');
  diagBtn.click();
  await env.clock.flushMicrotasks();
  assert.equal(env.clipboardWrites.length, 1);
  const diag = JSON.parse(env.clipboardWrites[0]);
  assert.equal(diag.routeType, 'teaching-classroom');
  assert.equal(diag.url, env.location.href);

  // Zero native dialogs
  assert.equal(env.nativeDialogs.length, 0);
  hook.destroy();
});

// =========================================================================
// 3. Multi-Route SPA Scenarios
// =========================================================================
await test('Route: teaching-classroom shows guidance and does NOT click course cards', async () => {
  const env = createBrowserEnv({ url: 'https://yhxt.swjtu.edu.cn/study/teaching-classroom' });
  let cardClicks = 0;
  env.document.body.innerHTML = `
    <ul class="h-full grid">
      <li class="list-item"><div class="course-card"><span class="course-name">高等数学</span><button>进入课堂</button></div></li>
    </ul>
  `;
  env.document.querySelector('.course-card').addEventListener('click', () => cardClicks++);
  env.document.querySelector('button').addEventListener('click', () => cardClicks++);

  const hook = loadUserscript(env);
  await env.clock.advanceBy(5000);
  const { shadow } = getShadowPanel(env);
  assert.equal(cardClicks, 0, 'Must NOT auto-click course cards');
  assert.equal(env.openCalls.length, 0);
  assert.equal(hook.getState().routeType, 'teaching-classroom');
  assert.ok(shadow.querySelector('.yhxt-notice').textContent.includes('进入课堂'));
  hook.destroy();
});

await test('Route: course-notice detects manual jump button for 课程章节', async () => {
  const env = createBrowserEnv({ url: 'https://yhxt.swjtu.edu.cn/study/webcourse/course-notice?lessonId=42' });
  let jumped = 0;
  const menuItem = env.document.createElement('div');
  menuItem.className = 'el-menu-item';
  menuItem.textContent = '课程章节';
  menuItem.addEventListener('click', () => jumped++);
  env.document.body.appendChild(menuItem);

  const hook = loadUserscript(env);
  await env.clock.flushMicrotasks();
  const { shadow } = getShadowPanel(env);
  assert.equal(jumped, 0, 'Must NOT auto-click 课程章节 without user click');
  const jumpBtn = findButtonByText(shadow, '前往课程章节');
  assert.ok(jumpBtn && !jumpBtn.disabled);
  jumpBtn.click();
  assert.equal(jumped, 1);
  hook.destroy();
});

await test('Route: course-chapter counts unfinished excluding .project-icon & .is-completed and clicks first unfinished', async () => {
  const env = createBrowserEnv({ url: 'https://yhxt.swjtu.edu.cn/study/webcourse/course-chapter?lessonId=42' });
  const clicked = [];
  env.document.body.innerHTML = `
    <div class="chapter-list">
      <div class="resource-item" id="r1">
        <span class="resource-label"><div class="resource-icon video-icon"></div><div class="line-clamp-1 fs14">已完成视频</div></span>
        <span class="learning-status is-completed">已完成</span>
      </div>
      <div class="resource-item" id="r2">
        <span class="resource-label"><div class="resource-icon project-icon"></div><div class="line-clamp-1 fs14">课程项目</div></span>
      </div>
      <div class="resource-item" id="r3">
        <span class="resource-label"><div class="resource-icon video-icon"></div><div class="line-clamp-1 fs14">待学视频</div></span>
        <span class="learning-status is-progress">进度 35%</span>
      </div>
      <div class="resource-item" id="r4">
        <span class="resource-label"><div class="resource-icon file-icon"></div><div class="line-clamp-1 fs14">待学课件</div></span>
        <span class="learning-status">未完成</span>
      </div>
    </div>
  `;
  for (const id of ['r1', 'r2', 'r3', 'r4']) {
    env.document.getElementById(id).addEventListener('click', () => clicked.push(id));
  }

  const hook = loadUserscript(env);
  await env.clock.flushMicrotasks();
  const stats = hook.getState().chapterStats;
  assert.equal(stats.total, 4);
  assert.equal(stats.projects, 1);
  assert.equal(stats.completed, 1);
  assert.equal(stats.unfinished, 2);
  assert.equal(clicked.length, 0, 'Must NOT click until user clicks panel button');

  const { shadow } = getShadowPanel(env);
  const startBtn = findButtonByText(shadow, '从首个未完成资源开始学习');
  assert.ok(startBtn);
  startBtn.click();
  assert.deepEqual(clicked, ['r3']);
  hook.destroy();
});

// =========================================================================
// 4. viewResource Video Playback & Drawer State-Machine Tests
// =========================================================================
await test('Video: auto-mutes and plays; handles NotAllowedError muted retry & persistent block hint', async () => {
  // Case A: NotAllowedError when unmuted (autoMute: false) -> retries muted and succeeds
  const envA = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=1',
    initialGMStore: { settings_v1: { enabled: true, autoMute: false, playbackRate: 1 } },
  });
  const sceneA = setupViewResourceShell(envA, {
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
    initialMode: 'video',
    initialTitle: 'V1',
  });
  const vA = sceneA.initialEl;
  let attemptsA = 0;
  vA._playHandler = (vid) => {
    attemptsA++;
    if (!vid.muted) {
      return Promise.reject(new DOMException('Autoplay blocked', 'NotAllowedError'));
    }
    vid.paused = false;
    vid.dispatchEvent(new SimEvent('play'));
    return Promise.resolve();
  };

  const hookA = loadUserscript(envA);
  await envA.clock.advanceBy(1800);
  assert.equal(attemptsA, 2, 'Expected retry after muted on NotAllowedError');
  assert.equal(vA.muted, true);
  assert.equal(vA.paused, false);
  assert.equal(hookA.getState().currentLesson.autoplayBlocked, false);
  hookA.destroy();

  // Case B: Default autoMute: true & persistent NotAllowedError -> surfaces hint
  const envB = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=2',
  });
  const sceneB = setupViewResourceShell(envB, {
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
    initialMode: 'video',
    initialTitle: 'V1',
  });
  const vB = sceneB.initialEl;
  vB._playHandler = () => Promise.reject(new DOMException('Still blocked', 'NotAllowedError'));

  const hookB = loadUserscript(envB);
  await envB.clock.advanceBy(1800);
  assert.equal(vB.muted, true, 'Default autoMute must mute video');
  assert.equal(hookB.getState().currentLesson.autoplayBlocked, true);
  assert.ok(hookB.getState().notice?.text.includes('手动点击'));
  assert.equal(vB.seekWrites.length, 0);
  hookB.destroy();
});

await test('Video: ended waits grace period, opens v-if drawer, expands collapsed, skips container/project/completed, clicks .node-title, closes drawer', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=10&resId=1',
  });
  let v2 = null;
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '第1节 当前视频',
    drawerInitiallyOpen: false,
    initialSelectedIndex: 1,
    treeSpec: [
      {
        kind: 'container',
        title: '第一章 导论',
        expanded: true,
        children: [
          { kind: 'video', title: '第1节 当前视频', status: 'unstarted' },
          { kind: 'project', title: '随堂项目', status: 'unstarted' },
          { kind: 'video', title: '第2节 已完成视频', status: 'completed' },
        ],
      },
      {
        kind: 'container',
        title: '第二章 进阶',
        expanded: false, // collapsed!
        children: [
          { kind: 'container', title: '空小节标题' },
          { kind: 'video', title: '第3节 下一节视频', status: 'unstarted' },
        ],
      },
    ],
    onSelectNode(rec, { renderMiddle, fileName }) {
      if (rec.spec.title === '第3节 下一节视频') {
        fileName.textContent = rec.spec.title;
        // Notice: location.href intentionally does NOT change!
        v2 = renderMiddle({ mode: 'video', title: rec.spec.title, src: 'https://yhxt.swjtu.edu.cn/mock/v3.mp4' });
      }
    },
  });

  const v1 = scene.initialEl;
  const initialHref = env.location.href;
  const hook = loadUserscript(env);
  await env.clock.advanceBy(1800);
  assert.equal(v1.muted, true);
  assert.equal(v1.paused, false);
  assert.equal(scene.isDrawerOpen(), false);

  // Trigger video ended
  v1.simulateEnded();

  // At 2.5s (< 3.5s grace period), MUST NOT switch or open drawer yet!
  await env.clock.advanceBy(2500);
  assert.equal(scene.clicks.length, 0, 'Must NOT switch before grace period (3.5s)');
  assert.equal(scene.drawerOpenClicks.length, 0, 'Must wait grace period before opening drawer');

  // After grace period completes -> mark completed & allow 1.2s post-complete session/finish settle
  await env.clock.advanceBy(1200);
  scene.setNodeStatus('第1节 当前视频', 'completed');
  await env.clock.advanceBy(3500);

  assert.equal(scene.drawerOpenClicks.length, 1, 'Expected drawer to be opened via .chapter-float-btn');
  assert.ok(scene.expandClicks.includes('第二章 进阶'), 'Expected collapsed expand-icon to be clicked');
  assert.equal(scene.clicks.length, 1, 'Expected exactly one lesson click');
  assert.equal(scene.clicks[0].title, '第3节 下一节视频');
  assert.ok(
    scene.clicks[0].targetClass.includes('node-title') || scene.clicks[0].targetClass.includes('node-content-inner'),
    `Must click .node-title or .node-content-inner, got "${scene.clicks[0].targetClass}"`
  );
  assert.equal(env.openCalls.length, 0, 'Must NOT click project node');
  assert.equal(env.location.href, initialHref, 'Test confirms URL did not change');
  assert.equal(scene.isDrawerOpen(), false, 'Expected script to close drawer after switching');
  assert.ok(v2, 'Expected second <video> to be mounted');
  assert.equal(v1.seekWrites.length + v2.seekWrites.length, 0, 'Must NEVER write video.currentTime');

  // Wait startup settle and ensure v2 starts playing muted via MutationObserver/settle
  await env.clock.advanceBy(1800);
  assert.equal(v2.muted, true);
  assert.equal(v2.paused, false);
  hook.destroy();
});

await test('Video: remount (:key destroy/recreate) binds new listener without duplicates', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=20',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    treeSpec: [
      { kind: 'video', title: 'V1', status: 'unstarted' },
      { kind: 'video', title: 'V2', status: 'unstarted' },
    ],
    initialSelectedIndex: 0,
  });
  const v1 = scene.initialEl;
  const hook = loadUserscript(env);
  await env.clock.advanceBy(500);
  assert.equal(v1.listenerCount('ended'), 1, 'Expected exactly 1 ended listener on v1');

  // Force multiple watchdog scans — must NOT duplicate listeners
  await env.clock.advanceBy(4500);
  assert.equal(v1.listenerCount('ended'), 1, 'WeakSet must prevent duplicate ended listeners');

  // Simulate Vue :key destroy & recreate with a brand new <video> (same URL!)
  const v2 = scene.renderMiddle({ mode: 'video', title: 'V1 重建', src: 'https://yhxt.swjtu.edu.cn/mock/v1-re.mp4' });
  await env.clock.advanceBy(200);
  assert.equal(v2.listenerCount('ended'), 1, 'MutationObserver must bind new <video> once');
  assert.equal(v2.muted, true);
  await env.clock.advanceBy(1700);
  assert.equal(v2.paused, false);

  // Trigger ended on STALE v1 -> must be ignored!
  v1.simulateEnded();
  await env.clock.advanceBy(5000);
  assert.equal(scene.clicks.length, 0, 'Ended event on stale detached video must be ignored');
  hook.destroy();
});

await test('Video: invalid video error skips without infinite loop', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=30',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'invalid',
    initialTitle: '无效视频1',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '无效视频1', status: 'unstarted', externalLink: true },
      { kind: 'video', title: '无效视频2', status: 'unstarted', externalLink: true },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'invalid', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  // Each genuinely invalid video now waits 6s grace before skipping (so 2 consecutive take ~13-14s)
  await env.clock.advanceBy(16000);
  assert.equal(scene.clicks.length, 1, 'Should skip from invalid1 to invalid2 exactly once');
  assert.equal(hook.getState().courseCompleted, true, 'Must stop cleanly instead of looping');
  assert.equal(hook.getState().skippedKeys.length, 2);
  hook.destroy();
});

await test('Document: waits >= 12s (does NOT leave within 10s) and advances after .is-completed appears', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=file&lessonId=40',
  });
  let completedAt = null;
  const scene = setupViewResourceShell(env, {
    initialMode: 'file',
    initialTitle: '第1节 课件.pdf',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'file', title: '第1节 课件.pdf', status: 'unstarted' },
      { kind: 'video', title: '第2节 视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);

  // At 10s (before 12s minimum wait), MUST still stay on document
  await env.clock.advanceBy(10000);
  assert.equal(scene.clicks.length, 0, 'Must NOT leave document within 10s');

  // At 11.5s, still MUST NOT leave
  await env.clock.advanceBy(1500);
  assert.equal(scene.clicks.length, 0, 'Must NOT leave document before 12s');

  // At 12.5s, script opens drawer to check .is-completed
  await env.clock.advanceBy(2000);
  assert.equal(scene.isDrawerOpen(), true, 'Expected script to open drawer after 12s to check status');

  // Mark completed at ~15s (simulate backend 10s timer + network latency)
  completedAt = env.clock.now();
  scene.setNodeStatus('第1节 课件.pdf', 'completed');
  await env.clock.advanceBy(2500);

  assert.equal(scene.clicks.length, 1, `Expected advance promptly after .is-completed (elapsed since mark: ${env.clock.now() - completedAt}ms)`);
  assert.equal(scene.clicks[0].title, '第2节 视频');
  assert.equal(scene.isDrawerOpen(), false, 'Expected script-opened drawer to be closed after doc advances');
  hook.destroy();
});

await test('Document: timeout fallback advances and closes drawer when .is-completed never appears', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=file&lessonId=41',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'file',
    initialTitle: '外链课件.pdf',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'file', title: '外链课件.pdf', status: 'unstarted' },
      { kind: 'video', title: '下一节视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  // docMaxWaitSec default is 25s -> by 27s it MUST have advanced (NOT reset to 37s!)
  await env.clock.advanceBy(27000);
  assert.equal(scene.clicks.length, 1, 'Expected document timeout fallback within 27s (default docMaxWaitSec=25s)');
  assert.equal(scene.clicks[0].title, '下一节视频');
  assert.equal(scene.isDrawerOpen(), false, 'Expected drawer to be closed after timeout advance');
  hook.destroy();
});

await test('Document: autoStudyDocs=false skips document immediately', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=file&lessonId=42',
    initialGMStore: { settings_v1: { enabled: true, autoStudyDocs: false } },
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'file',
    initialTitle: '课件.pdf',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'file', title: '课件.pdf', status: 'unstarted' },
      { kind: 'video', title: '第2节 视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(1500);
  assert.equal(scene.clicks.length, 1);
  assert.equal(scene.clicks[0].title, '第2节 视频');
  hook.destroy();
});

await test('Preview fail: clicks 重新加载 once before skipping', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=file&lessonId=43',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'preview-fail',
    initialTitle: '损坏课件',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'file', title: '损坏课件', status: 'unstarted' },
      { kind: 'video', title: '正常视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(4000);
  assert.equal(scene.reloadClicks.length, 1, 'Must click 重新加载 exactly once');
  assert.equal(scene.clicks.length, 1, 'Must skip after reload retry still fails');
  assert.equal(scene.clicks[0].title, '正常视频');
  hook.destroy();
});

await test('Visibility: logs endReason: hidden warning without modifying document.hidden', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=50',
  });
  setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
  });
  const hook = loadUserscript(env);
  env.setHidden(true);
  await env.clock.flushMicrotasks();
  assert.equal(env.document.hidden, true, 'Must NOT spoof document.hidden');
  assert.equal(env.document.visibilityState, 'hidden', 'Must NOT spoof document.visibilityState');
  assert.ok(hook.getLogs().some((l) => l.message.includes('endReason: hidden')));
  assert.ok(env.document.title.startsWith('[已隐藏]'));

  env.setHidden(false);
  await env.clock.flushMicrotasks();
  assert.equal(env.document.hidden, false);
  assert.ok(!env.document.title.startsWith('[已隐藏]'));
  hook.destroy();
});

await test('Safety: sensitive routes pause automation with in-page warning banner', async () => {
  const routes = [
    ['https://yhxt.swjtu.edu.cn/study/webcourse/homework-test/exam?lessonId=1', '在线测验/考试'],
    ['https://yhxt.swjtu.edu.cn/study/webcourse/survey?lessonId=1', '在线问卷'],
    ['https://yhxt.swjtu.edu.cn/study/webcourse/course-sign?lessonId=1', '在线签到'],
    ['https://yhxt.swjtu.edu.cn/study/webcourse/live/play-live?lessonId=1', '直播/回放'],
  ];
  for (const [url, expectedLabel] of routes) {
    const env = createBrowserEnv({ url });
    const hook = loadUserscript(env);
    await env.clock.flushMicrotasks();
    const { shadow } = getShadowPanel(env);
    const st = hook.getState();
    assert.equal(st.safetyPaused, true, `Expected safetyPaused on ${url}`);
    assert.equal(st.automationActive, false, `Expected automationActive=false on ${url}`);
    const notice = shadow.querySelector('.yhxt-notice');
    assert.ok(notice.classList.contains('is-error'), `Expected error banner on ${url}`);
    assert.ok(notice.textContent.includes(expectedLabel), `Banner missing "${expectedLabel}" on ${url}: ${notice.textContent}`);
    assert.equal(env.nativeDialogs.length, 0);
    hook.destroy();
  }
});

await test('Safety: SPA transition into sensitive route cancels pending switch cleanly (no hang / no stuck isSwitching)', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=60',
  });
  setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    drawerInitiallyOpen: false,
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
  });
  // Make floatBtn NOT mount the drawer immediately so openDrawerIfNeeded awaits sleepManaged(120)
  const floatBtn = env.document.querySelector('.chapter-float-btn');
  const cloneBtn = env.document.createElement('div');
  cloneBtn.className = 'chapter-float-btn';
  floatBtn.parentNode.replaceChild(cloneBtn, floatBtn);

  const hook = loadUserscript(env);
  await env.clock.flushMicrotasks();
  let advanceResolved = false;
  const advancePromise = hook.advanceToNextLesson('manual-click', { manual: true }).then(() => {
    advanceResolved = true;
  });
  await env.clock.advanceBy(10);
  // Navigate to homework-test while openDrawerIfNeeded() is awaiting sleepManaged(120)
  env.navigate('https://yhxt.swjtu.edu.cn/study/webcourse/homework-test/exam?lessonId=60');
  await env.clock.advanceBy(5000);
  assert.equal(advanceResolved, true, 'Pending advanceToNextLesson() must resolve cleanly when cancelled by route/safety change (no leaked hanging promise)');
  await advancePromise;
  hook.destroy();
});

await test('Completion: all-completed course stops cleanly without looping', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=70',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '最后一节',
    initialSelectedIndex: 1,
    treeSpec: [
      { kind: 'video', title: '第一节', status: 'completed' },
      { kind: 'video', title: '最后一节', status: 'completed' },
      { kind: 'project', title: '课程项目', status: 'unstarted' },
    ],
  });
  const v = scene.initialEl;
  const hook = loadUserscript(env);
  await env.clock.advanceBy(200);
  v.simulateEnded();
  await env.clock.advanceBy(6000);

  assert.equal(scene.clicks.length, 0, 'Must NOT click any node when all learnable nodes are completed');
  assert.equal(hook.getState().courseCompleted, true);
  assert.ok(hook.getState().notice?.level === 'success');
  assert.ok(env.document.title.startsWith('[已完成]'));
  assert.ok(env.notifications.length >= 1, 'Expected completion GM_notification');
  hook.destroy();
});

await test('Race: rapid ended + watchdog ticks only switch once', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=80',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: 'V1', status: 'completed' },
      { kind: 'video', title: 'V2', status: 'unstarted' },
      { kind: 'video', title: 'V3', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const v1 = scene.initialEl;
  const hook = loadUserscript(env);
  await env.clock.advanceBy(200);
  // Fire ended 3 times rapidly plus manual scan ticks
  v1.simulateEnded();
  v1.dispatchEvent(new SimEvent('ended'));
  hook.scanViewResource();
  v1.dispatchEvent(new SimEvent('ended'));
  await env.clock.advanceBy(6000);
  assert.equal(scene.clicks.length, 1, 'Must only switch once across rapid ended + watchdog ticks');
  assert.equal(scene.clicks[0].title, 'V2');
  hook.destroy();
});

await test('Video: effective progress <100% logs warning and advances by default', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=90',
    initialGMStore: { settings_v1: { seekToUncovered: false } },
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '部分观看视频',
    effectivePercent: 62,
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '部分观看视频', status: 'progress', progressPct: 62 },
      { kind: 'video', title: '下一节', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(1800);
  scene.initialEl.simulateEnded();
  // Grace period 3.5s + 15s server badge poll max
  await env.clock.advanceBy(21000);
  assert.ok(hook.getLogs().some((l) => l.level === 'warn' && l.message.includes('62%')));
  assert.equal(scene.clicks.length, 1);
  assert.equal(scene.clicks[0].title, '下一节');
  hook.destroy();
});

await test('Video: starts from first uncovered position (有效记录点) instead of 0', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=91',
    initialGMStore: { settings_v1: { seekToUncovered: true, settingsRev: 2 } },
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '有无效区间的视频',
    effectivePercent: 50,
    recordPoint: '01:00',
    treeSpec: [{ kind: 'video', title: '有无效区间的视频', status: 'progress', progressPct: 50 }],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(300);
  const v = scene.initialEl;
  assert.equal(v.seekWrites.length, 1, 'Should seek exactly once');
  assert.ok(Math.abs(v.currentTime - 60) < 1, `Expected ~60s, got ${v.currentTime}`);
  await env.clock.advanceBy(3000);
  assert.equal(v.seekWrites.length, 1, 'Must not re-seek');
  hook.destroy();
});

await test('Video: record point at 00:00 or disabled setting -> no seek', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=92',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V',
    effectivePercent: 0,
    recordPoint: '00:00',
    treeSpec: [{ kind: 'video', title: 'V', status: 'unstarted' }],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(1500);
  assert.equal(scene.initialEl.seekWrites.length, 0);
  hook.destroy();

  const env2 = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=93',
    initialGMStore: { settings_v1: { seekToUncovered: false } },
  });
  const scene2 = setupViewResourceShell(env2, {
    initialMode: 'video',
    initialTitle: 'V',
    effectivePercent: 50,
    recordPoint: '01:00',
    treeSpec: [{ kind: 'video', title: 'V', status: 'progress', progressPct: 50 }],
  });
  const hook2 = loadUserscript(env2);
  await env2.clock.advanceBy(1500);
  assert.equal(scene2.initialEl.seekWrites.length, 0);
  hook2.destroy();
});

await test('Video: ended with <100% and uncovered interval seeks back to its start instead of advancing', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=94',
    initialGMStore: { settings_v1: { seekToUncovered: true, settingsRev: 2 } },
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V',
    effectivePercent: 70,
    recordPoint: '00:30',
    treeSpec: [
      { kind: 'video', title: 'V', status: 'progress', progressPct: 70 },
      { kind: 'video', title: 'Next', status: 'unstarted' },
    ],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(600);
  const v = scene.initialEl;
  v.simulateEnded();
  await env.clock.advanceBy(21000);
  assert.ok(v.seekWrites.length >= 2, 'Expected a seek back after ended');
  assert.ok(Math.abs(v.seekWrites[v.seekWrites.length - 1].to - 30) < 1);
  assert.equal(scene.clicks.length, 0, 'Must not advance while replaying the uncovered interval');
  hook.destroy();
});

await test('Video: already-completed video jumps to next unfinished resource', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=97',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '已看完',
    effectivePercent: 100,
    recordPoint: '02:00',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '已看完', status: 'completed' },
      { kind: 'video', title: '未看视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(3000);
  assert.equal(scene.clicks.length, 1);
  assert.equal(scene.clicks[0].title, '未看视频');
  assert.equal(scene.initialEl.seekWrites.length, 0);
  hook.destroy();
});

await test('Route: course-chapter auto-opens first unfinished resource (can be disabled)', async () => {
  const html = `
    <div class="chapter-list">
      <div class="resource-item" id="r1">
        <span class="resource-label"><div class="resource-icon video-icon"></div><div class="line-clamp-1 fs14">已完成</div></span>
        <span class="learning-status is-completed">已完成</span>
      </div>
      <div class="resource-item" id="r2">
        <span class="resource-label"><div class="resource-icon video-icon"></div><div class="line-clamp-1 fs14">待学</div></span>
        <span class="learning-status is-progress">进度 35%</span>
      </div>
    </div>`;
  for (const [enabled, expected] of [[true, ['r2']], [false, []]]) {
    const env = createBrowserEnv({
      url: 'https://yhxt.swjtu.edu.cn/study/webcourse/course-chapter?lessonId=43',
      initialGMStore: { settings_v1: { autoJumpUnfinished: enabled } },
    });
    const clicked = [];
    env.document.body.innerHTML = html;
    for (const id of ['r1', 'r2']) {
      env.document.getElementById(id).addEventListener('click', () => clicked.push(id));
    }
    const hook = loadUserscript(env);
    await env.clock.advanceBy(4000);
    assert.deepEqual(clicked, expected);
    hook.destroy();
  }
});

await test('Edge: SPA viewResource -> viewResource URL change resets endedHandled & doc state', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=95&resId=1',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(200);
  scene.initialEl.simulateEnded();
  await env.clock.advanceBy(100);
  assert.equal(hook.getState().currentLesson.endedHandled, true);

  // Simulate new lesson DOM mounted on SPA route transition to resId=2
  scene.renderMiddle({ mode: 'video', title: 'V2', src: 'https://yhxt.swjtu.edu.cn/mock/v2.mp4' });
  env.navigate('https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=95&resId=2');
  await env.clock.advanceBy(100);
  assert.equal(hook.getState().currentLesson.endedHandled, false, 'Must reset endedHandled on new viewResource URL');
  hook.destroy();
});

await test('Edge: dynamic CAPTCHA dialog inside viewResource pauses automation safely', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=96',
  });
  setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    treeSpec: [{ kind: 'video', title: 'V1', status: 'unstarted' }],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(200);
  assert.equal(hook.getState().automationActive, true);

  const modal = env.document.createElement('div');
  modal.className = 'el-dialog__wrapper';
  modal.textContent = '请完成安全验证码后继续学习';
  env.document.body.appendChild(modal);
  await env.clock.advanceBy(1600);
  assert.equal(hook.getState().safetyPaused, true);
  assert.equal(hook.getState().automationActive, false);

  modal.remove();
  await env.clock.advanceBy(1600);
  assert.equal(hook.getState().safetyPaused, false);
  hook.destroy();
});

await test('Edge: post-switch scheduleViewScan mutes immediately and plays after startup settle', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=97',
  });
  let v2 = null;
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: 'V1',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: 'V1', status: 'completed' },
      { kind: 'video', title: 'V2', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      v2 = renderMiddle({ mode: 'video', title: rec.spec.title, src: 'https://yhxt.swjtu.edu.cn/mock/v2.mp4' });
    },
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(200);
  await hook.advanceToNextLesson('manual-click', { manual: true });
  await env.clock.advanceBy(200);
  assert.ok(v2, 'Expected v2 mounted');
  assert.equal(v2.muted, true, 'v2 should be muted promptly after switch');
  assert.equal(v2.paused, true, 'v2 should wait for session/start settle window before fallback play()');
  await env.clock.advanceBy(1600);
  assert.equal(v2.paused, false, 'v2 should start playing after startup settle window');
  hook.destroy();
});

await test('Regression: NEVER calls play() while readyState === 0 / duration NaN (prevents stale durationSeconds bug)', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=101',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '第3讲 葛昌纯-两弹一星精神02',
    treeSpec: [{ kind: 'video', title: '第3讲 葛昌纯-两弹一星精神02', status: 'unstarted' }],
  });
  const v = scene.initialEl;
  // Simulate freshly-mounted Chromium <video> before loadedmetadata fires
  v.readyState = 0;
  v.duration = NaN;

  const hook = loadUserscript(env);
  await env.clock.advanceBy(5000);
  assert.equal(v.muted, true, 'Must still mute early so native autoplay succeeds');
  assert.equal(v.playCalls.length, 0, 'Must NEVER call play() before loadedmetadata (readyState === 0)');

  // Now simulate browser firing loadedmetadata with real 440s (07:20) duration
  v.simulateLoadedMetadata(440);
  await env.clock.advanceBy(500);
  assert.equal(v.playCalls.length, 0, 'Must still give site session/start settle window before fallback play()');
  await env.clock.advanceBy(1300);
  assert.equal(v.playCalls.length, 1, 'Expected fallback play() after loadedmetadata + settle');
  assert.equal(v.paused, false);
  hook.destroy();
});

await test('Regression: ended does NOT trust optimistic client-side 100% — waits for drawer .is-completed + 1.2s finish settle', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=102',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '当前视频',
    effectivePercent: 100, // client-side optimistic 100%!
    recordPoint: '02:00',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '当前视频', status: 'progress', progressPct: 91 }, // server NOT yet completedFlag="1"
      { kind: 'video', title: '下一节视频', status: 'unstarted' },
    ],
    onSelectNode(rec, { renderMiddle }) {
      renderMiddle({ mode: 'video', title: rec.spec.title });
    },
  });
  const v = scene.initialEl;
  // Move past 5s so maybeJumpFromCompletedVideo does not fire
  v._currentTime = 119;
  const hook = loadUserscript(env);
  await env.clock.advanceBy(400);

  v.simulateEnded();
  // Even after 3.5s grace + 2s (5.5s total), server drawer badge is STILL 进度 91% -> MUST NOT switch!
  await env.clock.advanceBy(5500);
  assert.equal(scene.clicks.length, 0, 'Must NOT trust optimistic 100% effectivePercent before server marks .is-completed');
  assert.equal(scene.isDrawerOpen(), true, 'Must open drawer to poll .is-completed');

  // Now server heartbeat returns completedFlag="1" -> drawer becomes .is-completed
  scene.setNodeStatus('当前视频', 'completed');
  // 500ms after poll sees .is-completed, still within 1.2s POST_COMPLETE_SETTLE_MS -> must still wait for session/finish("ended")
  await env.clock.advanceBy(1100);
  assert.equal(scene.clicks.length, 0, 'Must allow 1.2s post-complete settle for session/finish("ended")');

  // After 1.2s settle completes -> advances cleanly
  await env.clock.advanceBy(2000);
  assert.equal(scene.clicks.length, 1, 'Expected advance after server .is-completed + finish settle');
  assert.equal(scene.clicks[0].title, '下一节视频');
  hook.destroy();
});

await test('Regression: transient "当前视频链接无效" during resourceInfo load (<6s) does NOT warn or skip once <video> mounts', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=103',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'invalid',
    initialTitle: '正常加载的视频',
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '正常加载的视频', status: 'unstarted' },
      { kind: 'video', title: '下一节', status: 'unstarted' },
    ],
  });
  const hook = loadUserscript(env);
  // Wait 2.5s (< 6s grace) while getResourceInfo() is still in flight
  await env.clock.advanceBy(2500);
  assert.equal(scene.clicks.length, 0, 'Must NOT skip transient invalid text within 6s');
  assert.equal(hook.getState().skippedKeys.length, 0, 'Must NOT blacklist lesson during loading');
  assert.notEqual(hook.getState().notice?.key, 'video:invalid', 'Must NOT show scary yellow invalid notice during brief load');

  // Now getResourceInfo() returns and <video> mounts!
  const v = scene.renderMiddle({ mode: 'video', title: '正常加载的视频', src: 'https://yhxt.swjtu.edu.cn/mock/ok.mp4' });
  await env.clock.advanceBy(2000);
  assert.equal(scene.clicks.length, 0, 'Must NOT skip after <video> mounted');
  assert.equal(v.muted, true);
  assert.equal(v.paused, false);
  hook.destroy();
});

await test('Regression: detects scale duration vs video.duration mismatch (08:05 vs 07:20) and reports in diagnostics', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=104',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '时长不一致视频',
    effectivePercent: 91,
    recordPoint: '07:20',
    treeSpec: [{ kind: 'video', title: '时长不一致视频', status: 'progress', progressPct: 91 }],
  });
  scene.initialEl.duration = 440; // 07:20
  const rec = env.document.querySelector('.video-learning-record');
  const scale = env.document.createElement('div');
  scale.className = 'video-learning-record__scale';
  const s1 = env.document.createElement('span');
  s1.textContent = '00:00';
  const s2 = env.document.createElement('span');
  s2.textContent = '08:05'; // 485s stale scale!
  scale.appendChild(s1);
  scale.appendChild(s2);
  rec.appendChild(scale);

  const hook = loadUserscript(env);
  await env.clock.advanceBy(500);
  assert.ok(hook.getLogs().some((l) => l.level === 'warn' && l.message.includes('08:05') && l.message.includes('07:20')));
  const { shadow } = getShadowPanel(env);
  const diagBtn = findButtonByText(shadow, '复制 DOM 诊断信息');
  assert.ok(diagBtn);
  diagBtn.click();
  await env.clock.flushMicrotasks();
  assert.equal(env.clipboardWrites.length, 1);
  const diag = JSON.parse(env.clipboardWrites[0]);
  assert.equal(diag.learningRecord.scaleDuration, 485);
  assert.equal(diag.learningRecord.durationMismatch, true);
  hook.destroy();
});

await test('Regression: course-chapter guards against "--" status API failure and warns on 参数错误/课程不存在', async () => {
  // Case A: all statuses are "--" -> must NOT auto-click
  const envA = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/course-chapter?lessonId=105',
  });
  const clickedA = [];
  envA.document.body.innerHTML = `
    <div class="chapter-list">
      <div class="resource-item" id="u1">
        <span class="resource-label"><div class="resource-icon video-icon"></div><div class="line-clamp-1 fs14">视频1</div></span>
        <span class="learning-status">--</span>
      </div>
    </div>`;
  envA.document.getElementById('u1').addEventListener('click', () => clickedA.push('u1'));
  const hookA = loadUserscript(envA);
  await envA.clock.advanceBy(3500);
  assert.deepEqual(clickedA, [], 'Must NOT auto-click when status API failed ("--")');
  assert.equal(hookA.getState().chapterStats.unknown, 1);
  assert.equal(hookA.getState().chapterStats.unfinished, 0);
  hookA.destroy();

  // Case B: 0 items + "课程不存在" toast -> shows actionable reload-from-lobby guidance
  const envB = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/course-chapter?lessonId=bad_DES',
  });
  envB.document.body.innerHTML = `
    <div class="chapter-list"></div>
    <div class="el-message el-message--error">课程不存在</div>`;
  const hookB = loadUserscript(envB);
  await envB.clock.advanceBy(300);
  assert.equal(hookB.getState().notice?.key, 'course:load-error');
  assert.ok(hookB.getState().notice?.text.includes('课程不存在'));
  assert.ok(hookB.getState().notice?.text.includes('进入课堂'));
  hookB.destroy();
});

await test('Regression: does NOT falsely auto-jump on rounded 100% effectivePercent when recordPoint < duration - 2', async () => {
  const env = createBrowserEnv({
    url: 'https://yhxt.swjtu.edu.cn/study/webcourse/viewResource?type=video&lessonId=106',
  });
  const scene = setupViewResourceShell(env, {
    initialMode: 'video',
    initialTitle: '接近完成但未满',
    effectivePercent: 100, // e.g. 99.6% rounded to 100%
    recordPoint: '01:54', // 114s < 120 - 2
    initialSelectedIndex: 0,
    treeSpec: [
      { kind: 'video', title: '接近完成但未满', status: 'progress', progressPct: 99 },
      { kind: 'video', title: '下一节', status: 'unstarted' },
    ],
  });
  const hook = loadUserscript(env);
  await env.clock.advanceBy(2000);
  assert.equal(scene.clicks.length, 0, 'Must NOT skip video whose recordPoint is still short of duration');
  hook.destroy();
});

// Summary
const passed = results.filter((r) => r.ok).length;
const failed = results.filter((r) => !r.ok).length;
console.log(`\nSummary: ${passed}/${results.length} passed, ${failed} failed.`);
if (failed > 0) {
  process.exitCode = 1;
}
