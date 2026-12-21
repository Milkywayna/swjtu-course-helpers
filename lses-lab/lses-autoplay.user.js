// ==UserScript==
// @name         西南交大实验室课程自动续播
// @namespace    local.lses.autoplay
// @version      1.4.1
// @author       Milkywayna
// @license      LicenseRef-MITNC-1.0
// @description  课程续播、快速处理播放进度，以及按必学清单正常播放补足实际时长。
// @match        https://lses.swjtu.edu.cn/lab-study-front/*
// @run-at       document-idle
// @grant        none
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const PANEL_ID = 'lses-autoplay-panel';
  if (document.getElementById(PANEL_ID)) return;

  const RATE = 2;
  const TICK_MS = 750;
  // 留出时间让平台的 ended 回调上报进度，再操作下一课时。
  const FINISH_DELAY_MS = 2500;
  const LOAD_TIMEOUT_MS = 30000;
  // 等待正常播放和平台创建学习会话；完成与否仍由刷新后的平台记录判定。
  const QUICK_WARMUP_MS = 5000;
  const QUICK_END_MARGIN = 1.5;
  const RUN_KEY = 'lses-autoplay-run-v1';
  const CATALOG_PATH = '/lab-study-front/course';
  const RETRY_DELAYS = [5000, 15000, 30000, 60000];
  const TIME_UPLOAD_MARGIN = 20;
  const TIME_VERIFY_MS = 5 * 60 * 1000;
  // 保存当前所选范围和策略，包括仅播放本门课的模式。
  let allRun = null;
  try {
    const saved = JSON.parse(sessionStorage.getItem(RUN_KEY));
    if (['all', 'current', 'time'].includes(saved?.mode) && ['catalog', 'detail', 'player', 'verify', 'time-list', 'time-player', 'time-return', 'time-wait'].includes(saved.phase) &&
        ['play', 'seek'].includes(saved.strategy)) allRun = saved;
    if (allRun?.mode === 'time' && (!/^\/lab-study-front\/examTask\/\d+$/.test(allRun.taskPath) ||
        !Array.isArray(allRun.awaiting) || allRun.strategy !== 'play')) allRun = null;
  } catch { /* 无可恢复的本标签页任务。 */ }
  const played = new Set();
  let running = Boolean(allRun);
  let media = null;
  let mediaIndex = -1;
  let pending = null;
  let finishing = null;
  let generation = 0;
  let playAttempt = null;
  let routeDeadline = Date.now() + LOAD_TIMEOUT_MS;
  let playerStarted = false;
  let quickSeek = null;
  let recovery = allRun?.recoverAt ? { due: allRun.recoverAt } : null;
  let timePlayer = null;
  let timePagePending = null;
  let timeNavigating = false;
  let timeScanMissing = false;

  const panel = document.createElement('section');
  panel.id = PANEL_ID;
  panel.setAttribute('aria-label', '课程自动续播');
  panel.style.cssText = 'position:fixed;right:20px;bottom:20px;z-index:10000;width:290px;padding:16px;background:#fff;color:#243047;border:1px solid #ccd5e2;border-radius:12px;box-shadow:0 4px 24px #0002;font:14px/1.6 system-ui,sans-serif;text-align:left';
  panel.innerHTML = '<strong data-heading>课程自动续播</strong><p data-status role="status" aria-live="polite" style="margin:8px 0">单独保留一个学习标签页，再启动自动续播。</p><p data-progress style="font-size:12px;margin:8px 0"></p><button type="button" data-start>播放本门剩余课时</button> <button type="button" data-stop disabled>停止</button><br><button type="button" data-all>一键播放全部课程</button><br><button type="button" data-quick>快速处理全部课程进度</button><br><button type="button" data-time>按必学清单补足时长</button><p data-help style="font-size:12px;margin:8px 0 0"></p>';
  document.body.appendChild(panel);
  const status = panel.querySelector('[data-status]');
  const progress = panel.querySelector('[data-progress]');
  const startButton = panel.querySelector('[data-start]');
  const stopButton = panel.querySelector('[data-stop]');
  const allButton = panel.querySelector('[data-all]');
  const quickButton = panel.querySelector('[data-quick]');
  const timeButton = panel.querySelector('[data-time]');
  for (const button of [startButton, stopButton, allButton, quickButton, timeButton]) {
    button.style.cssText = 'padding:7px 10px;border:1px solid #bcc8d8;border-radius:6px;cursor:pointer;background:#edf4ff;color:#183b6b';
  }

  function say(text) {
    if (status.textContent !== text) status.textContent = text;
  }

  function isCoursePage() {
    const path = location.pathname;
    return path === CATALOG_PATH || /^\/lab-study-front\/course\/list\/[^/]+$/.test(path) ||
      path === '/lab-study-front/coursePlayer';
  }

  function isTaskList() {
    return /^\/lab-study-front\/examTask\/\d+$/.test(location.pathname);
  }

  function isRequestError(element) {
    const body = element.querySelector('.ivu-modal-body') || element;
    const text = body.textContent.replace(/\s+/g, '');
    return text === '请求错误' || text === '系统提示请求错误确定' || text === '请求错误确定';
  }

  function scheduleRecovery(reason = '请求错误', waitForTimeUpdate = true) {
    if (recovery || !allRun) return;
    generation += 1;
    pending = null;
    finishing = null;
    playAttempt = null;
    currentMedia()?.pause();
    detach();
    played.clear();
    playerStarted = false;
    timePagePending = null;
    timeNavigating = false;
    const attempts = (Number.isSafeInteger(allRun.retryCount) ? allRun.retryCount : 0) + 1;
    allRun.retryCount = attempts;
    allRun.recoveryReason = reason;
    allRun.recoveryWaitForTimeUpdate = waitForTimeUpdate;
    if (allRun.mode !== 'time') allRun.title = null;
    allRun.recoverAt = Date.now() + RETRY_DELAYS[Math.min(attempts - 1, RETRY_DELAYS.length - 1)];
    recovery = { due: allRun.recoverAt };
    saveRun(allRun.mode === 'time' ? 'time-list' : allRun.mode === 'all' ? 'catalog' : 'player');
  }

  function recover() {
    if (recovery.navigating) {
      if (Date.now() > routeDeadline) {
        if (allRun.mode === 'time' && location.pathname === allRun.taskPath) {
          recovery = null;
          scheduleRecovery('必学清单刷新超时', false);
        } else stop('恢复时页面跳转超时，请检查页面提示。');
      }
      return;
    }
    const seconds = Math.max(0, Math.ceil((recovery.due - Date.now()) / 1000));
    const mode = allRun.mode === 'time' ? '补足必学时长' : allRun.mode === 'current' ? '本门课续播' : allRun.strategy === 'seek' ? '快速处理课程进度' : '全部课程续播';
    say(`${allRun.recoveryReason || '请求错误'}，${seconds} 秒后按“${mode}”恢复（第 ${allRun.retryCount} 次）。可点停止取消。`);
    if (seconds > 0) return;
    const waitForTimeUpdate = allRun.recoveryWaitForTimeUpdate !== false;
    delete allRun.recoverAt;
    delete allRun.recoveryReason;
    delete allRun.recoveryWaitForTimeUpdate;
    saveRun(allRun.mode === 'time' ? 'time-list' : allRun.mode === 'all' ? 'catalog' : 'player');
    recovery.navigating = true;
    // 重新读取平台记录，不点错误弹窗的回调，也不把失败的课时记作完成。
    if (allRun.mode === 'time') {
      // 播放请求错误保留更新窗口；清单加载超时只重新读取，不额外等待5分钟。
      if (waitForTimeUpdate) allRun.waitUntil = Date.now() + TIME_VERIFY_MS;
      allRun.target = null;
      saveRun(allRun.waitUntil > Date.now() ? 'time-wait' : 'time-list');
      location.assign(allRun.taskPath);
    } else if (allRun.mode === 'all') location.assign(CATALOG_PATH);
    else location.reload();
  }

  function lessons() {
    return Array.from(document.querySelectorAll('li.classItem')).map((row, index) => ({
      row,
      index,
      title: row.querySelector('p.chapteritem_title')?.textContent.trim() || `课时 ${index + 1}`,
      done: Boolean(row.querySelector('.chapterfinshed')),
      active: Boolean(row.querySelector('.chapteractive')),
      button: row.querySelector('button.studybtn'),
    }));
  }

  function currentMedia() {
    return document.querySelector('#J_prismPlayer video, #J_prismPlayer audio');
  }

  function visible(element) {
    const style = getComputedStyle(element);
    return element.getClientRects().length > 0 && style.visibility !== 'hidden' && style.display !== 'none';
  }

  function dialogs() {
    // iView 的确认对话框有独立内容容器；不点击通用的“确定”。
    return Array.from(document.querySelectorAll('.ivu-modal-content')).filter(visible);
  }

  function dismissKnownDialog(message, label) {
    const dialog = dialogs().find(element => element.textContent.includes(message));
    if (!dialog) return true;
    const button = Array.from(dialog.querySelectorAll('button')).find(element => element.textContent.trim() === label);
    if (!button) return false;
    button.click();
    return true;
  }

  function detach() {
    if (media) media.removeEventListener('ended', onEnded);
    media = null;
    mediaIndex = -1;
    quickSeek = null;
  }

  function stop(message, pause = true) {
    running = false;
    generation += 1;
    pending = null;
    finishing = null;
    playAttempt = null;
    allRun = null;
    recovery = null;
    timePlayer = null;
    timePagePending = null;
    timeNavigating = false;
    timeScanMissing = false;
    sessionStorage.removeItem(RUN_KEY);
    if (pause) currentMedia()?.pause();
    detach();
    startButton.disabled = false;
    stopButton.disabled = true;
    allButton.disabled = false;
    quickButton.disabled = false;
    timeButton.disabled = false;
    say(message);
  }

  function applyRate(video) {
    const rate = allRun?.mode === 'time' ? 1 : RATE;
    if (video.playbackRate !== rate) video.playbackRate = rate;
    if (video.defaultPlaybackRate !== rate) video.defaultPlaybackRate = rate;
  }

  function requestPlay(video) {
    const token = generation;
    applyRate(video);
    if (!video.paused || playAttempt === video) return;
    playAttempt = video;
    Promise.resolve().then(() => {
      if (running && token === generation && currentMedia() === video) return video.play();
    }).catch(error => {
      if (!running || token !== generation || currentMedia() !== video) return;
      stop(error.name === 'NotAllowedError'
        ? '浏览器阻止自动播放。请先点视频的播放按钮，再点一键播放。'
        : '播放失败，请检查播放器提示后重新开始。');
    }).finally(() => {
      if (playAttempt === video) playAttempt = null;
    });
  }

  function bind(video, index) {
    if (media === video && mediaIndex === index) return;
    detach();
    media = video;
    mediaIndex = index;
    if (allRun?.strategy === 'seek') {
      quickSeek = { due: Date.now() + QUICK_WARMUP_MS, initialTime: video.currentTime, target: null, attemptedAt: null };
    }
    media.addEventListener('ended', onEnded);
    requestPlay(media);
  }

  function advanceQuickly(video) {
    if (!quickSeek || video.paused || video.ended) return;
    if (quickSeek.attemptedAt !== null) {
      if (Date.now() - quickSeek.attemptedAt > LOAD_TIMEOUT_MS) {
        stop('跳到末尾后未正常结束，已停止。请检查播放器或改用正常续播。');
      }
      return;
    }
    // 要看到真实播放进度变化，再执行一次原生跳转；不反复覆盖平台限制。
    if (Date.now() < quickSeek.due) return;
    if (video.readyState < 2 || !Number.isFinite(video.duration) || video.duration <= 0 ||
        video.currentTime <= quickSeek.initialTime) {
      if (Date.now() > quickSeek.due + LOAD_TIMEOUT_MS) stop('视频未正常开始播放，快速模式已停止。');
      return;
    }
    const target = Math.max(0, video.duration - QUICK_END_MARGIN);
    let seekable = false;
    for (let i = 0; i < video.seekable.length; i++) {
      if (video.seekable.start(i) <= target && video.seekable.end(i) >= target) seekable = true;
    }
    if (!seekable) {
      stop('播放器当前不支持跳到末尾，已停止。可改用正常续播。');
      return;
    }
    quickSeek.target = target;
    quickSeek.attemptedAt = Date.now();
    if (video.currentTime < target) video.currentTime = target;
    say('已跳到末尾，等待正常结束并由平台保存…');
  }

  function onEnded(event) {
    if (!running || pending || finishing || event.target !== media || !media.ended) return;
    finishing = { video: media, index: mediaIndex, due: Date.now() + FINISH_DELAY_MS };
    say('本节已播完，等待平台处理进度…');
  }

  function choose(lesson) {
    if (!lesson.button || lesson.button.disabled) {
      stop('没有找到可用的“开始学习”按钮，请检查课程目录。');
      return;
    }
    generation += 1;
    pending = { index: lesson.index, previous: currentMedia(), deadline: Date.now() + LOAD_TIMEOUT_MS };
    finishing = null;
    detach();
    say(`正在加载：${lesson.title}`);
    lesson.button.click();
  }

  function nextLesson(items, afterIndex) {
    const remaining = items.filter(item => !item.done && !played.has(item.index));
    // 跨章节继续；从中间启动时，最后补播前面遗漏的课时。
    return remaining.find(item => item.index > afterIndex) || remaining[0];
  }

  function saveRun(phase) {
    allRun.phase = phase;
    sessionStorage.setItem(RUN_KEY, JSON.stringify(allRun));
    routeDeadline = Date.now() + LOAD_TIMEOUT_MS;
  }

  function returnToCatalog() {
    saveRun('verify');
    detach();
    played.clear();
    playerStarted = false;
    location.assign(CATALOG_PATH);
  }

  function courseCards() {
    return Array.from(document.querySelectorAll('.ivu-card-body')).map(row => {
      const title = row.querySelector('.title_name')?.textContent.trim();
      const match = row.querySelector('.courseProgress')?.textContent.match(/(\d+)\s*\/\s*(\d+)/);
      const button = Array.from(row.querySelectorAll('button')).find(element => ['开始学习', '继续学习'].includes(element.textContent.trim()));
      return { title, done: match ? Number(match[1]) : null, total: match ? Number(match[2]) : null, button };
    }).filter(item => item.title);
  }

  function navigateCourses() {
    const path = location.pathname;
    if ((path === CATALOG_PATH && allRun.phase === 'detail') ||
        (/\/course\/list\/[^/]+$/.test(path) && allRun.phase === 'player') ||
        (path.endsWith('/coursePlayer') && allRun.phase === 'verify')) {
      if (Date.now() > routeDeadline) stop('页面跳转超时，请检查页面提示。');
      return true;
    }
    if (path === CATALOG_PATH) {
      const cards = courseCards();
      if (cards.length && cards.every(item => item.total !== null)) {
        if (allRun.phase === 'verify') {
          const previous = cards.find(item => item.title === allRun.title);
          if (!previous || previous.done < previous.total) {
            stop(`“${allRun.title}”尚未被平台确认全部完成，已停止。请检查学习时间和上传提示。`, false);
            return true;
          }
          allRun.retryCount = 0;
        }
        const next = cards.find(item => item.total > 0 && item.done < item.total);
        if (!next) {
          // 当前站点为一页8门课；若以后出现额外分页，明确停止而非宣称全站完成。
          const more = document.querySelector('.ivu-page-next:not(.ivu-page-disabled)');
          stop(more ? '本页课程已完成。还有其他分页，请打开下一页后再次启动。' : '课程列表中的全部课程均已被平台标记完成。', false);
          return true;
        }
        if (!next.button || next.button.disabled) {
          stop('课程入口不可用，请检查课程列表。', false);
          return true;
        }
        allRun.title = next.title;
        saveRun('detail');
        say(`进入课程：${next.title}`);
        next.button.click();
      }
    } else if (/\/course\/list\/[^/]+$/.test(path)) {
      const rows = Array.from(document.querySelectorAll('li.classItem'));
      if (rows.length) {
        const row = rows.find(item => !item.querySelector('.chapteritem_right')?.textContent.includes('已学完'));
        if (!row) returnToCatalog();
        else {
          const button = row.querySelector('button.studybtn');
          if (!button || button.disabled) stop('未找到课时入口，请检查课程目录。', false);
          else { played.clear(); playerStarted = false; saveRun('player'); button.click(); }
        }
      }
    } else if (path.endsWith('/coursePlayer')) {
      // 入口计时只用于首次进入。后续切课由 pending.deadline 独立计时，
      // 否则课程运行超过30秒后，新视频短暂没有元数据就会被误判超时。
      if (playerStarted) return false;
      const entryVideo = currentMedia();
      if (!lessons().length || !entryVideo || entryVideo.readyState < 1) {
        if (Date.now() > routeDeadline) stop('播放器加载超时，请检查页面提示。');
        return true;
      }
      playerStarted = true;
      startCurrentCourse();
      return false;
    } else {
      stop('已离开课程页面或需要重新登录，自动续播停止。');
      return true;
    }
    if (running && Date.now() > routeDeadline) stop('课程页面加载超时，请检查页面提示。', false);
    return true;
  }

  function clockSeconds(text) {
    const match = text.match(/(\d+):(\d{2}):(\d{2})/);
    return match ? Number(match[1]) * 3600 + Number(match[2]) * 60 + Number(match[3]) : null;
  }

  function formatSeconds(seconds) {
    const value = Math.max(0, Math.ceil(seconds));
    return `${Math.floor(value / 60)}分${value % 60}秒`;
  }

  function timeRows() {
    return Array.from(document.querySelectorAll('.ivu-table-body tr')).filter(visible).map(row => {
      const cells = row.querySelectorAll('td');
      const times = cells[2]?.textContent.match(/\d+:\d{2}:\d{2}/g) || [];
      return {
        title: row.querySelector('.ppp')?.textContent.trim(),
        must: row.querySelector('.must')?.textContent.trim() === '必学',
        module: cells[1]?.textContent.trim(),
        learned: times.length === 2 ? clockSeconds(times[0]) : null,
        required: times.length === 2 ? clockSeconds(times[1]) : null,
        button: Array.from(row.querySelectorAll('button')).find(button => button.textContent.trim() === '去学习'),
      };
    });
  }

  function taskTotals() {
    const block = Array.from(document.querySelectorAll('.m-center')).find(element =>
      element.querySelector('.risk-name')?.textContent.trim() === '必学时长');
    const times = block?.querySelector('.time')?.textContent.match(/\d+:\d{2}:\d{2}/g) || [];
    return times.length === 2 ? { learned: clockSeconds(times[0]), required: clockSeconds(times[1]) } : null;
  }

  function reloadTimeList() {
    if (timeNavigating) return;
    timeNavigating = true;
    timePlayer = null;
    timePagePending = null;
    saveRun('time-list');
    location.replace(allRun.taskPath);
  }

  function returnFromTimePlayer() {
    const back = Array.from(document.querySelectorAll('.player_bg .back')).find(element =>
      visible(element) && element.textContent.trim() === '返回课程主页');
    if (!back) { stop('未找到播放器返回按钮，已停止。请手动返回必学清单核对时长。'); return; }
    const target = allRun.target;
    allRun.awaiting = allRun.awaiting.filter(item => item.title !== target.title);
    allRun.awaiting.push({ title: target.title, before: target.learned, required: target.required, verifyAfter: Date.now() + TIME_VERIFY_MS });
    allRun.refreshAfter = Date.now() + FINISH_DELAY_MS;
    saveRun('time-return');
    currentMedia()?.pause();
    say('本项已正常播放，返回清单核对平台时长…');
    // 使用站点返回按钮触发原有播放器销毁/时长上报流程。
    back.click();
  }

  function tickTimeList() {
    if (timeNavigating) {
      if (Date.now() > routeDeadline) scheduleRecovery('必学清单刷新超时', false);
      return;
    }
    if (allRun.phase === 'time-player') {
      if (Date.now() > routeDeadline) stop('学习入口跳转超时，已停止。', false);
      return;
    }
    if (allRun.phase === 'time-return') {
      if (Date.now() >= allRun.refreshAfter) { delete allRun.refreshAfter; reloadTimeList(); }
      return;
    }
    if (allRun.phase === 'time-wait') {
      const seconds = (allRun.waitUntil - Date.now()) / 1000;
      if (seconds > 0) { say(`等待平台更新时长，${formatSeconds(seconds)}后重新核对。可点停止取消。`); return; }
      delete allRun.waitUntil;
      reloadTimeList();
      return;
    }
    const selectedTab = document.querySelector('.ivu-tabs-tab-active');
    if (!selectedTab) {
      if (Date.now() > routeDeadline) scheduleRecovery('必学清单标签加载超时', false);
      return;
    }
    const totals = taskTotals();
    const rows = timeRows();
    const empty = Array.from(document.querySelectorAll('.ivu-table-tip')).some(element => visible(element) && /暂无数据|暂无筛选结果/.test(element.textContent));
    const waitingFor = [];
    if (!totals) waitingFor.push('总时长未就绪');
    if (!rows.length && !empty) waitingFor.push('列表未就绪');
    if (Array.from(document.querySelectorAll('.ivu-spin-fix')).some(visible)) waitingFor.push('加载提示未消失');
    if (waitingFor.length) {
      say(`等待必学清单：${waitingFor.join('、')}。`);
      if (Date.now() > routeDeadline) scheduleRecovery(`必学清单加载超时（${waitingFor.join('、')}）`, false);
      return;
    }
    const fingerprint = rows.map(row => `${row.title}:${row.learned}/${row.required}`).join('|');
    const page = document.querySelector('.ivu-page-item-active')?.textContent.trim() || '1';
    if (timePagePending) {
      if (page === timePagePending.page || fingerprint === timePagePending.fingerprint) {
        if (Date.now() > routeDeadline) scheduleRecovery('必学清单翻页超时', false);
        return;
      }
      timePagePending = null;
    }
    progress.textContent = `平台必学时长 ${formatSeconds(totals.learned)} / ${formatSeconds(totals.required)} · 当前第 ${page} 页`;
    for (const row of rows.filter(item => item.must)) {
      if (!row.title || row.learned === null || row.required === null) { stop('无法读取某项必学时长，已停止。', false); return; }
      const pendingCheck = allRun.awaiting.find(item => item.title === row.title);
      if (row.learned >= row.required) {
        if (pendingCheck) allRun.awaiting = allRun.awaiting.filter(item => item !== pendingCheck);
        continue;
      }
      timeScanMissing = true;
      if (pendingCheck) {
        if (Date.now() < pendingCheck.verifyAfter) continue;
        if (row.learned <= pendingCheck.before) {
          stop(`“${row.title}”播放后仍未记录新增时长，已停止。请检查平台上传提示。`, false);
          return;
        }
        allRun.awaiting = allRun.awaiting.filter(item => item !== pendingCheck);
        allRun.retryCount = 0;
      }
      if (row.module !== '微课堂') { stop(`“${row.title}”不是音视频课时，请手动完成这一必学项。`, false); return; }
      if (!row.button || row.button.disabled) { stop('必学项目的“去学习”按钮不可用，已停止。', false); return; }
      allRun.target = { title: row.title, learned: row.learned, required: row.required, periodId: null };
      timePlayer = null;
      saveRun('time-player');
      say(`进入必学项目：${row.title}`);
      row.button.click();
      return;
    }
    const next = document.querySelector('.ivu-page-next:not(.ivu-page-disabled)');
    if (next && visible(next)) {
      timePagePending = { page, fingerprint };
      routeDeadline = Date.now() + LOAD_TIMEOUT_MS;
      say('检查下一页必学项目…');
      next.click();
      return;
    }
    if (!timeScanMissing && totals.learned >= totals.required) {
      stop('平台必学清单与总时长已达标，补学结束。考试请自行操作。', false);
      return;
    }
    const futureChecks = allRun.awaiting.map(item => item.verifyAfter).filter(time => time > Date.now());
    if (futureChecks.length) {
      allRun.waitUntil = Math.min(...futureChecks);
      saveRun('time-wait');
      return;
    }
    stop('未找到可继续播放的必学项目，但总时长尚未达标。请检查筛选条件或平台更新状态。', false);
  }

  function tickTimePlayer() {
    if (allRun.phase === 'time-return') {
      if (Date.now() > routeDeadline) stop('返回必学清单超时，已停止。');
      return;
    }
    if (allRun.phase !== 'time-player' || !allRun.target) { stop('当前播放器不属于待补学项目，已停止。'); return; }
    const query = new URLSearchParams(location.search);
    const target = allRun.target;
    if (query.get('examId') !== allRun.taskPath.split('/').pop() || !query.get('periodId') ||
        Number(query.get('requireStudyLength')) !== target.required ||
        (target.periodId && query.get('periodId') !== target.periodId)) {
      stop('当前播放器与必学项目不一致，已停止。');
      return;
    }
    const video = currentMedia();
    if (!video || video.readyState < 1) {
      if (timePlayer ? Date.now() - timePlayer.lastProgress > LOAD_TIMEOUT_MS : Date.now() > routeDeadline) stop('必学视频加载超时，已停止。');
      return;
    }
    if (video.error) { stop('必学播放器报告错误，已停止。'); return; }
    if (timePlayer && timePlayer.video !== video) { stop('播放器已被切换，补学停止。'); return; }
    if (!timePlayer) {
      target.periodId = query.get('periodId');
      saveRun('time-player');
      video.pause();
      // 从头正常重播；“播放完成”标记不代表必学时长已达标。
      video.currentTime = 0;
      timePlayer = { video, lessonIndex: lessons().find(item => item.active)?.index, seconds: 0, lastAt: Date.now(), lastProgress: Date.now(), lastTime: 0, lastPlaying: false, startAt: Date.now() + 2000, started: false, endAt: null };
    }
    applyRate(video);
    if (!dismissKnownDialog('视频已经学习完，是否重新学习!', '确定')) { stop('无法关闭重学提示，已停止。'); return; }
    const state = timePlayer;
    const now = Date.now();
    const delta = (now - state.lastAt) / 1000;
    const movement = video.currentTime - state.lastTime;
    const playing = !video.paused && !video.ended && !video.seeking && video.readyState >= 3;
    // 只用正常推进的实际播放估算何时返回核对；不将估算写成服务器学习记录。
    if (state.lastPlaying && playing && delta > 0 && delta <= 2 && movement > 0 && movement <= delta + 0.5) {
      state.seconds += Math.min(delta, movement);
    }
    if (movement > 0 || video.paused) state.lastProgress = now;
    if (!video.paused && now - state.lastProgress > LOAD_TIMEOUT_MS) { stop('视频长时间未正常推进，补学停止。'); return; }
    state.lastAt = now;
    state.lastTime = video.currentTime;
    state.lastPlaying = playing;
    const goal = Math.max(0, target.required - target.learned) + TIME_UPLOAD_MARGIN;
    progress.textContent = `本次正常播放约 ${formatSeconds(state.seconds)} / ${formatSeconds(goal)}（含上报余量）`;
    if (state.seconds >= goal) { returnFromTimePlayer(); return; }
    if (video.ended) {
      state.endAt ??= now + FINISH_DELAY_MS;
      if (now < state.endAt) { say('本段播放结束，等待平台上报后继续重播…'); return; }
      if (!dismissKnownDialog('视频已经播放完毕，请选择其他视频!', '确定')) { stop('无法关闭结束提示，已停止。'); return; }
      video.currentTime = 0;
      state.lastTime = 0;
      state.lastPlaying = false;
      state.endAt = null;
      requestPlay(video);
      return;
    }
    if (!state.started && now >= state.startAt) { state.started = true; requestPlay(video); }
    say(video.paused && state.started ? '视频已暂停；手动继续播放后再补足时长。' : `1 倍速补学：${target.title}`);
  }

  function tickTime() {
    if (location.pathname === allRun.taskPath) tickTimeList();
    else if (location.pathname === '/lab-study-front/coursePlayer') tickTimePlayer();
    else stop('已离开本次必学清单或播放器，补学停止。', false);
  }

  function startTimeStudy() {
    if (!isTaskList()) return;
    stop('正在重新读取必学清单…', false);
    allRun = { mode: 'time', strategy: 'play', phase: 'time-list', taskPath: location.pathname, awaiting: [], target: null, retryCount: 0 };
    running = true;
    stopButton.disabled = false;
    timeButton.disabled = true;
    reloadTimeList();
  }

  function tick() {
    panel.hidden = !isCoursePage() && !isTaskList();
    if (panel.hidden) {
      if (running) stop('已离开课程页面，自动续播停止。', false);
      return;
    }
    const catalog = location.pathname === CATALOG_PATH;
    const timeMode = allRun?.mode === 'time';
    if (running && timeMode && location.pathname === allRun.taskPath) {
      // 手动切换清单或筛选时，即使正处于恢复倒计时，也不得自动拉回。
      if (document.querySelector('.search-box .ivu-select-selected-value')) {
        stop('学习模块筛选已改变，补学停止。重新启动会读取完整必学清单。', false);
        return;
      }
      const selectedTab = document.querySelector('.ivu-tabs-tab-active');
      if (selectedTab && selectedTab.textContent.trim() !== '未学') {
        stop('必学补时长仅在“未学”清单运行；切换列表后已停止。', false);
        return;
      }
    }
    if (running && timeMode && location.pathname !== allRun.taskPath &&
        !(location.pathname === '/lab-study-front/coursePlayer' && new URLSearchParams(location.search).get('examId') === allRun.taskPath.split('/').pop() &&
          (!allRun.target?.periodId || new URLSearchParams(location.search).get('periodId') === allRun.target.periodId))) {
      stop('已离开本次必学清单或播放器，补学停止。', false);
      return;
    }
    if (running && timeMode && timePlayer && allRun.phase !== 'time-return' && location.pathname === '/lab-study-front/coursePlayer') {
      const video = currentMedia();
      const activeIndex = lessons().find(item => item.active)?.index;
      // 站点侧栏切课不一定改 URL；先检查播放器/课时身份，再处理错误恢复。
      if ((video && video !== timePlayer.video) || (activeIndex !== undefined && activeIndex !== timePlayer.lessonIndex)) {
        stop('播放器或当前课时已被切换，补学停止。', false);
        return;
      }
    }
    if (running && !timeMode && isTaskList()) stop('已离开课程页面，自动续播停止。', false);
    const showTime = timeMode || isTaskList();
    startButton.hidden = showTime || !location.pathname.endsWith('/coursePlayer');
    allButton.hidden = showTime;
    quickButton.hidden = showTime;
    timeButton.hidden = !isTaskList();
    panel.querySelector('[data-heading]').textContent = showTime ? '必学时长 · 1 倍速正常播放' : '课程自动续播 · 2 倍速';
    panel.querySelector('[data-help]').textContent = showTime ? '逐项补学并核对平台时长；不会点击考试按钮。' : '快速模式只处理播放进度，不补足考试要求的学习时长。';
    if (!running && isTaskList()) {
      const totals = taskTotals();
      if (totals) progress.textContent = `平台必学时长 ${formatSeconds(totals.learned)} / ${formatSeconds(totals.required)}`;
      return;
    }
    if (catalog) {
      const cards = courseCards();
      progress.textContent = `${cards.length} 门课程 · 平台标记完成 ${cards.filter(item => item.total > 0 && item.done >= item.total).length} 门`;
    }
    if (running) {
      const notices = Array.from(document.querySelectorAll('.ivu-message-notice-content')).filter(visible);
      const openDialogs = dialogs();
      const otherError = notices.some(element => !isRequestError(element) && /学习进度上传失败|初始化失败|重新登录|登录失效/.test(element.textContent));
      const unknownDialog = openDialogs.some(element => !isRequestError(element) &&
        !element.textContent.includes('视频已经播放完毕，请选择其他视频!') &&
        !element.textContent.includes('视频已经学习完，是否重新学习!'));
      if (otherError || unknownDialog) {
        stop('页面有其他错误或需要处理的提示，自动续播已停止。');
        return;
      }
      if ([...notices, ...openDialogs].some(isRequestError)) scheduleRecovery();
      if (recovery) { recover(); return; }
      if (timeMode) { tickTime(); return; }
      if (allRun?.mode === 'all' && navigateCourses()) return;
      if (allRun?.mode === 'current' && !playerStarted) {
        if (currentMedia()?.readyState >= 1 && lessons().length) startCurrentCourse();
        else if (Date.now() > routeDeadline) stop('播放器加载超时，请检查页面提示。');
        return;
      }
    }
    const items = lessons();
    const summary = `平台标记完成 ${items.filter(item => item.done).length}/${items.length} · 本次播完 ${played.size} 节`;
    if (!catalog && progress.textContent !== summary) progress.textContent = summary;
    if (!running) return;
    if (!location.pathname.endsWith('/coursePlayer') || !items.length) {
      stop('已离开课程播放器，自动续播停止。');
      return;
    }

    const active = items.find(item => item.active);
    const video = currentMedia();
    if (pending) {
      if (active?.index === pending.index && video && video !== pending.previous && video.readyState >= 1) {
        const index = pending.index;
        pending = null;
        bind(video, index);
      } else if (Date.now() > pending.deadline) {
        stop('课时加载超时，请处理页面上的网络、登录或播放提示后重试。');
      }
      return;
    }

    if (!active || !video) {
      stop('当前课时没有可用的音视频播放器，请手动检查。');
      return;
    }
    // 用户手动切课时，丢弃上一节尚未执行的自动切课操作。
    if (finishing && (video !== finishing.video || active.index !== finishing.index)) finishing = null;
    if (video.error) {
      stop('播放器报告加载错误，自动续播已停止。');
      return;
    }
    if (finishing) {
      if (Date.now() < finishing.due) return;
      if (!dismissKnownDialog('视频已经播放完毕，请选择其他视频!', '确定')) {
        stop('无法关闭播放结束提示，请手动处理。');
        return;
      }
      // 只记录本次确实收到 ended 的课时，不把它当作服务器完成状态。
      played.add(finishing.index);
      const next = nextLesson(items, finishing.index);
      finishing = null;
      if (next) choose(next);
      else if (allRun?.mode === 'all') returnToCatalog();
      else stop('剩余课时已依次播完。请刷新课程主页核对平台完成记录。', false);
      return;
    }

    bind(video, active.index);
    applyRate(video);
    if (video.ended) onEnded({ target: video });
    else {
      say(video.paused ? '视频已暂停；手动继续播放后仍会自动切课。' :
        (allRun?.strategy === 'seek' ? `快速模式：${active.title}` : `2 倍速播放：${active.title}`));
      advanceQuickly(video);
    }
  }

  function startCurrentCourse() {
    if (!isCoursePage() || !location.pathname.endsWith('/coursePlayer')) return;
    const items = lessons();
    if (!items.length) return say('尚未找到课程目录，请等待页面加载后重试。');
    if (dialogs().some(isRequestError)) {
      running = true;
      startButton.disabled = true;
      allButton.disabled = true;
      quickButton.disabled = true;
      stopButton.disabled = false;
      scheduleRecovery();
      recover();
      return;
    }
    const first = items.find(item => !item.done && !played.has(item.index));
    if (!first) {
      if (allRun?.mode === 'all') returnToCatalog();
      else stop('没有待播放课时。请刷新课程主页核对平台记录。', false);
      return;
    }
    // 刚打开已完成的课时可能出现重学提示，取消它后选未完成课时。
    if (!dismissKnownDialog('视频已经学习完，是否重新学习!', '取消')) {
      return say('请先手动关闭重学提示。');
    }
    if (dialogs().some(element => !element.textContent.includes('视频已经学习完，是否重新学习!'))) {
      stop('请先处理页面上的提示，再启动自动续播。');
      return;
    }
    running = true;
    playerStarted = true;
    generation += 1;
    startButton.disabled = true;
    stopButton.disabled = false;
    allButton.disabled = true;
    quickButton.disabled = true;
    const active = items.find(item => item.active);
    if (active && !active.done && !played.has(active.index) && currentMedia()) {
      bind(currentMedia(), active.index);
      say(`开始续播：${active.title}`);
    } else choose(first);
  }

  startButton.addEventListener('click', () => {
    if (!isCoursePage() || !location.pathname.endsWith('/coursePlayer')) return;
    allRun = { mode: 'current', phase: 'player', strategy: 'play', retryCount: 0 };
    recovery = null;
    saveRun('player');
    startCurrentCourse();
  });
  function startAllCourses(strategy) {
    if (!isCoursePage()) return;
    currentMedia()?.pause();
    detach();
    pending = null;
    finishing = null;
    generation += 1;
    played.clear();
    playerStarted = false;
    recovery = null;
    allRun = { mode: 'all', phase: 'catalog', title: null, strategy, retryCount: 0 };
    running = true;
    startButton.disabled = true;
    allButton.disabled = true;
    quickButton.disabled = true;
    stopButton.disabled = false;
    saveRun('catalog');
    if (location.pathname !== CATALOG_PATH) location.assign(CATALOG_PATH);
    else tick();
  }
  allButton.addEventListener('click', () => startAllCourses('play'));
  quickButton.addEventListener('click', () => startAllCourses('seek'));
  timeButton.addEventListener('click', startTimeStudy);

  stopButton.addEventListener('click', () => stop('已停止，当前视频已暂停。'));
  const interval = setInterval(() => {
    try { tick(); }
    catch (error) {
      stop('页面结构或播放器发生变化，自动续播已停止。');
      console.error('[课程自动续播]', error);
    }
  }, TICK_MS);
  window.addEventListener('pagehide', () => { clearInterval(interval); detach(); }, { once: true });
  if (running) {
    startButton.disabled = true;
    allButton.disabled = true;
    quickButton.disabled = true;
    timeButton.disabled = true;
    stopButton.disabled = false;
  }
  tick();
})();
