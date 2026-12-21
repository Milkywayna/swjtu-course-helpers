// ==UserScript==
// @name         西南交大划词查询 DeepSeek
// @namespace    local.lses.deepseek-selection
// @version      1.0.0
// @author       Milkywayna
// @license      LicenseRef-MITNC-1.0
// @description  在学习平台划词后自动打开 DeepSeek，启用智能搜索并发送所选文字。
// @match        https://lses.swjtu.edu.cn/lab-study-front/*
// @match        https://chat.deepseek.com/*
// @run-at       document-start
// @grant        GM_setValue
// @grant        GM_getValue
// @grant        GM_deleteValue
// @grant        GM_listValues
// @grant        GM_openInTab
// @noframes
// ==/UserScript==

(() => {
  'use strict';

  const PREFIX = 'lses-deepseek-query-';
  const PENDING_KEY = 'lses-deepseek-pending';
  const TTL = 10 * 60 * 1000;
  const TARGET = 'https://chat.deepseek.com/';
  const onDeepSeek = location.hostname === 'chat.deepseek.com';
  // URL 只携带随机任务号，选中文字通过同一用户脚本的本地存储传递。
  const incoming = onDeepSeek && new URLSearchParams(location.hash.slice(1)).get('lses-query');
  if (incoming && /^[a-f0-9-]{36}$/.test(incoming)) sessionStorage.setItem(PENDING_KEY, incoming);

  function visible(element) {
    return element.getClientRects().length > 0 && getComputedStyle(element).visibility !== 'hidden';
  }

  function badge(text) {
    const box = document.createElement('aside');
    box.id = 'lses-deepseek-panel';
    box.style.cssText = 'position:fixed;left:16px;bottom:16px;z-index:2147483647;max-width:340px;padding:10px 14px;background:#fff;color:#183b6b;border:1px solid #b7c7df;border-radius:10px;box-shadow:0 3px 16px #0002;font:14px/1.6 system-ui';
    box.textContent = text;
    document.body.appendChild(box);
    return box;
  }

  function selectionSearch() {
    let enabled = GM_getValue('lses-deepseek-enabled', true);
    let lastText = '', lastAt = 0, debounce;
    const panel = badge('');
    const toggle = document.createElement('button');
    toggle.type = 'button';
    toggle.style.cssText = 'cursor:pointer;border:0;background:transparent;color:inherit;font:inherit';
    const tip = document.createElement('div');
    tip.style.cssText = 'font-size:12px';
    panel.append(toggle, tip);
    const update = () => {
      toggle.textContent = `划词 → DeepSeek：${enabled ? '开' : '关'}`;
      toggle.setAttribute('aria-pressed', String(enabled));
      tip.textContent = enabled ? '选中文字后自动发送。Alt 键临时跳过。' : '已关闭自动查询，点击上方开启。';
    };
    toggle.onclick = () => { enabled = !enabled; clearTimeout(debounce); GM_setValue('lses-deepseek-enabled', enabled); update(); };
    update();

    function selected(event) {
      if (!event.isTrusted) return;
      clearTimeout(debounce);
      if (!enabled || event.altKey || event.target.closest?.('#lses-deepseek-panel,input,textarea,[contenteditable="true"]')) return;
      const selection = window.getSelection();
      const anchor = selection?.anchorNode?.parentElement;
      if (anchor?.closest('input,textarea,[contenteditable="true"],#lses-deepseek-panel')) return;
      const text = selection?.toString().trim();
      if (!text || text.length < 2) { lastText = ''; return; }
      if (text.length > 6000) { tip.textContent = '所选内容超过 6000 字，请缩小选择范围。'; return; }
      debounce = setTimeout(() => {
        if (!enabled || window.getSelection()?.toString().trim() !== text ||
            (lastText === text && Date.now() - lastAt < 3000)) return;
        lastText = text; lastAt = Date.now();
        const id = crypto.randomUUID();
        GM_setValue(PREFIX + id, { text, createdAt: Date.now() });
        try {
          const tab = GM_openInTab(`${TARGET}#lses-query=${id}`, { active: true, insert: true, setParent: true });
          if (!tab) throw new Error('open failed');
          tip.textContent = '已打开 DeepSeek，等待自动搜索。';
        } catch {
          GM_deleteValue(PREFIX + id);
          tip.textContent = '无法打开 DeepSeek，请检查油猴的脚本权限。';
        }
        // 正常情况下到期清理；关闭页面遗留的任务在下次脚本运行时清理。
        setTimeout(() => GM_deleteValue(PREFIX + id), TTL);
      }, 450);
    }
    document.addEventListener('mouseup', selected);
    document.addEventListener('keyup', event => {
      if (event.key === 'Shift' || (event.shiftKey && event.key.startsWith('Arrow'))) selected(event);
    });
  }

  function receiveQuery() {
    const id = sessionStorage.getItem(PENDING_KEY);
    if (!id || !/^[a-f0-9-]{36}$/.test(id)) return;
    const key = PREFIX + id;
    const request = GM_getValue(key, null);
    if (!request || typeof request.text !== 'string' || !Number.isFinite(request.createdAt) ||
        Date.now() - request.createdAt > TTL) {
      GM_deleteValue(key); sessionStorage.removeItem(PENDING_KEY); return;
    }
    const prompt = `请搜索并解释以下内容，给出结论、简要依据和可核实的来源；不确定时请说明：\n\n${request.text}`;
    const panel = badge('划词查询：等待 DeepSeek 输入框；如未登录，请先登录。');
    const message = document.createElement('span'); message.textContent = panel.textContent; panel.replaceChildren(message);
    const cancel = document.createElement('button'); cancel.textContent = '取消'; cancel.style.marginLeft = '8px'; panel.appendChild(cancel);
    let filled = false, submitted = false, submittedAt = 0, searchRequestedAt = null;
    const finish = () => { clearInterval(timer); GM_deleteValue(key); sessionStorage.removeItem(PENDING_KEY); cancel.remove(); };
    cancel.onclick = () => { finish(); message.textContent = '已取消划词查询。'; };
    const timer = setInterval(() => {
      if (Date.now() - request.createdAt > TTL) { finish(); message.textContent = '查询已过期，请重新划词。'; return; }
      const input = Array.from(document.querySelectorAll('textarea')).find(element => visible(element) &&
        (element.getAttribute('placeholder') || '').includes('DeepSeek'));
      if (!input) return;
      if (submitted) {
        if (!input.value.trim()) { finish(); message.textContent = '已发送到 DeepSeek。'; }
        else if (Date.now() - submittedAt > 15000) { finish(); message.textContent = '未确认发送成功，请检查 DeepSeek 提示；不会重复发送。'; }
        return;
      }
      if (!filled) {
        if (input.value.trim()) { finish(); message.textContent = '输入框已有内容，已停止自动填入。请重新划词或手动查询。'; return; }
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(input, prompt);
        input.dispatchEvent(new Event('input', { bubbles: true }));
        filled = true;
        return;
      }
      if (input.value !== prompt) { finish(); message.textContent = '输入内容已改变，自动发送已取消。'; return; }
      const composer = input.parentElement?.parentElement;
      const search = Array.from(composer?.querySelectorAll('[aria-pressed]') || []).find(element =>
        visible(element) && element.textContent.trim() === '智能搜索');
      if (!search) { message.textContent = '未找到智能搜索开关，已填入文字，请手动发送。'; finish(); return; }
      if (search.getAttribute('aria-pressed') !== 'true') {
        if (searchRequestedAt === null) { searchRequestedAt = Date.now(); search.click(); }
        else if (Date.now() - searchRequestedAt > 5000) { finish(); message.textContent = '智能搜索未能开启，已填入文字，请手动发送。'; }
        return;
      }
      const buttons = Array.from(composer.querySelectorAll('[role="button"].ds-button--primary.ds-button--circle')).filter(visible);
      if (buttons.length !== 1) { finish(); message.textContent = '未找到唯一发送按钮，已填入文字，请手动发送。'; return; }
      const send = buttons[0];
      if (send.classList.contains('ds-button--disabled') || send.getAttribute('aria-disabled') === 'true') return;
      // 消费任务后只点击一次；刷新或站内跳转不会再次提交同一段文字。
      GM_deleteValue(key); sessionStorage.removeItem(PENDING_KEY);
      submitted = true; submittedAt = Date.now();
      send.click();
      message.textContent = '已点击发送，正在确认…';
    }, 500);
  }

  function init() {
    if (document.getElementById('lses-deepseek-panel')) return;
    for (const key of GM_listValues().filter(key => key.startsWith(PREFIX))) {
      const value = GM_getValue(key, null);
      if (!Number.isFinite(value?.createdAt) || Date.now() - value.createdAt > TTL) GM_deleteValue(key);
    }
    if (onDeepSeek) receiveQuery(); else selectionSearch();
  }
  if (document.body) init(); else document.addEventListener('DOMContentLoaded', init, { once: true });
})();
