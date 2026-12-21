import vm from 'node:vm';

const VOID_TAGS = new Set([
  'area', 'base', 'br', 'col', 'embed', 'hr', 'img', 'input',
  'link', 'meta', 'param', 'source', 'track', 'wbr',
]);

const RAW_TEXT_TAGS = new Set(['style', 'script']);

function decodeHtmlEntities(str) {
  return String(str)
    .replace(/&nbsp;/g, '\u00a0')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-fA-F]+);/g, (_, hex) => String.fromCodePoint(parseInt(hex, 16)))
    .replace(/&#(\d+);/g, (_, dec) => String.fromCodePoint(parseInt(dec, 10)))
    .replace(/&amp;/g, '&');
}

function escapeHtml(str) {
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;');
}

function escapeAttr(str) {
  return escapeHtml(str).replace(/"/g, '&quot;');
}

function camelToKebab(name) {
  return name.startsWith('--') ? name : name.replace(/[A-Z]/g, (m) => `-${m.toLowerCase()}`);
}

function kebabToCamel(name) {
  return name.startsWith('--') ? name : name.replace(/-([a-z])/g, (_, c) => c.toUpperCase());
}

export class FakeClock {
  constructor(startMs = 1_700_000_000_000) {
    this._now = startMs;
    this._nextId = 1;
    this._timers = new Map();
    this._raf = new Map();
    this._origDateNow = Date.now;
  }

  now() {
    return this._now;
  }

  setTimeout(fn, delay = 0, ...args) {
    const id = this._nextId++;
    const ms = Math.max(0, Number(delay) || 0);
    this._timers.set(id, {
      id,
      fn,
      args,
      time: this._now + ms,
      interval: null,
      seq: id,
    });
    return id;
  }

  clearTimeout(id) {
    this._timers.delete(Number(id));
  }

  setInterval(fn, delay = 0, ...args) {
    const id = this._nextId++;
    const ms = Math.max(1, Number(delay) || 1);
    this._timers.set(id, {
      id,
      fn,
      args,
      time: this._now + ms,
      interval: ms,
      seq: id,
    });
    return id;
  }

  clearInterval(id) {
    this._timers.delete(Number(id));
  }

  requestAnimationFrame(fn) {
    const id = this._nextId++;
    this._raf.set(id, fn);
    return id;
  }

  cancelAnimationFrame(id) {
    this._raf.delete(Number(id));
  }

  get activeTimerCount() {
    return this._timers.size + this._raf.size;
  }

  async flushMicrotasks(rounds = 8) {
    for (let i = 0; i < rounds; i++) {
      await Promise.resolve();
    }
  }

  async advanceBy(ms, { maxSteps = 5000 } = {}) {
    const target = this._now + Math.max(0, Number(ms) || 0);
    let steps = 0;
    await this.flushMicrotasks();

    while (steps < maxSteps) {
      let next = null;
      for (const timer of this._timers.values()) {
        if (timer.time <= target) {
          if (!next || timer.time < next.time || (timer.time === next.time && timer.seq < next.seq)) {
            next = timer;
          }
        }
      }
      if (!next) break;
      steps++;
      this._now = next.time;
      if (next.interval !== null) {
        next.time = this._now + next.interval;
        next.seq = this._nextId++;
      } else {
        this._timers.delete(next.id);
      }
      if (typeof next.fn === 'function') {
        next.fn(...next.args);
      }
      await this.flushMicrotasks();
    }

    if (steps >= maxSteps) {
      throw new Error(`FakeClock exceeded maxSteps (${maxSteps}) while advancing ${ms}ms`);
    }

    this._now = target;
    if (this._raf.size > 0) {
      const callbacks = [...this._raf.values()];
      this._raf.clear();
      for (const cb of callbacks) {
        cb(this._now);
      }
      await this.flushMicrotasks();
    }
  }
}

export class SimEvent {
  constructor(type, init = {}) {
    this.type = String(type);
    this.bubbles = Boolean(init.bubbles);
    this.cancelable = Boolean(init.cancelable);
    this.composed = Boolean(init.composed);
    this.defaultPrevented = false;
    this.cancelBubble = false;
    this._stopImmediate = false;
    this.target = null;
    this.currentTarget = null;
    this.eventPhase = 0;
    this.timeStamp = Date.now();
    this.isTrusted = init.isTrusted ?? false;
  }

  preventDefault() {
    if (this.cancelable) this.defaultPrevented = true;
  }

  stopPropagation() {
    this.cancelBubble = true;
  }

  stopImmediatePropagation() {
    this.cancelBubble = true;
    this._stopImmediate = true;
  }
}

export class SimCustomEvent extends SimEvent {
  constructor(type, init = {}) {
    super(type, init);
    this.detail = init.detail ?? null;
  }
}

export class SimMouseEvent extends SimEvent {
  constructor(type, init = {}) {
    super(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true, composed: init.composed ?? true });
    this.button = init.button ?? 0;
    this.buttons = init.buttons ?? 0;
    this.clientX = init.clientX ?? 0;
    this.clientY = init.clientY ?? 0;
    this.pageX = init.pageX ?? this.clientX;
    this.pageY = init.pageY ?? this.clientY;
    this.screenX = init.screenX ?? this.clientX;
    this.screenY = init.screenY ?? this.clientY;
    this.pointerId = init.pointerId ?? 1;
    this.pointerType = init.pointerType ?? 'mouse';
    this.ctrlKey = Boolean(init.ctrlKey);
    this.shiftKey = Boolean(init.shiftKey);
    this.altKey = Boolean(init.altKey);
    this.metaKey = Boolean(init.metaKey);
  }
}

export class SimKeyboardEvent extends SimEvent {
  constructor(type, init = {}) {
    super(type, { bubbles: init.bubbles ?? true, cancelable: init.cancelable ?? true, composed: init.composed ?? true });
    this.key = init.key ?? '';
    this.code = init.code ?? '';
    this.ctrlKey = Boolean(init.ctrlKey);
    this.shiftKey = Boolean(init.shiftKey);
    this.altKey = Boolean(init.altKey);
    this.metaKey = Boolean(init.metaKey);
  }
}

class EventTargetMixin {
  constructor() {
    this._listeners = new Map();
  }

  addEventListener(type, listener, options) {
    if (!listener) return;
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const once = typeof options === 'object' && options !== null ? Boolean(options.once) : false;
    const list = this._listeners.get(type) || [];
    const exists = list.some((item) => item.listener === listener && item.capture === capture);
    if (!exists) {
      list.push({ listener, capture, once });
      this._listeners.set(type, list);
    }
  }

  removeEventListener(type, listener, options) {
    const capture = typeof options === 'boolean' ? options : Boolean(options?.capture);
    const list = this._listeners.get(type);
    if (!list) return;
    const next = list.filter((item) => !(item.listener === listener && item.capture === capture));
    if (next.length === 0) this._listeners.delete(type);
    else this._listeners.set(type, next);
  }

  _invokeListeners(event, capturePhase) {
    const list = this._listeners.get(event.type);
    if (!list || list.length === 0) return;
    const snapshot = [...list];
    for (const entry of snapshot) {
      if (event._stopImmediate) break;
      if (capturePhase !== null && entry.capture !== capturePhase) continue;
      if (entry.once) {
        this.removeEventListener(event.type, entry.listener, { capture: entry.capture });
      }
      if (typeof entry.listener === 'function') {
        entry.listener.call(this, event);
      } else if (entry.listener && typeof entry.listener.handleEvent === 'function') {
        entry.listener.handleEvent(event);
      }
    }
  }

  _getEventParent(event) {
    if (this.parentNode) return this.parentNode;
    if (this.nodeType === 11 && this.host && event.composed) return this.host;
    if (this.nodeType === 9 && this.defaultView) return this.defaultView;
    return null;
  }

  dispatchEvent(event) {
    if (!event || !event.type) return true;
    event.target = this;

    const path = [];
    let cur = this;
    while (cur) {
      path.push(cur);
      cur = typeof cur._getEventParent === 'function' ? cur._getEventParent(event) : null;
    }

    // Capture phase (from root down to parent)
    for (let i = path.length - 1; i >= 1; i--) {
      if (event.cancelBubble) break;
      event.eventPhase = 1;
      event.currentTarget = path[i];
      path[i]._invokeListeners(event, true);
    }

    // Target phase
    if (!event.cancelBubble) {
      event.eventPhase = 2;
      event.currentTarget = this;
      this._invokeListeners(event, null);
    }

    // Bubble phase
    if (event.bubbles) {
      for (let i = 1; i < path.length; i++) {
        if (event.cancelBubble) break;
        event.eventPhase = 3;
        event.currentTarget = path[i];
        path[i]._invokeListeners(event, false);
      }
    }

    event.eventPhase = 0;
    event.currentTarget = null;
    return !event.defaultPrevented;
  }

  listenerCount(type) {
    if (type) return (this._listeners.get(type) || []).length;
    let total = 0;
    for (const list of this._listeners.values()) total += list.length;
    return total;
  }
}

function splitTopLevel(input, delimiter) {
  const parts = [];
  let buf = '';
  let depthParen = 0;
  let depthBracket = 0;
  let quote = null;
  for (let i = 0; i < input.length; i++) {
    const ch = input[i];
    if (quote) {
      buf += ch;
      if (ch === '\\' && i + 1 < input.length) {
        buf += input[++i];
      } else if (ch === quote) {
        quote = null;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      buf += ch;
    } else if (ch === '(') {
      depthParen++;
      buf += ch;
    } else if (ch === ')') {
      depthParen = Math.max(0, depthParen - 1);
      buf += ch;
    } else if (ch === '[') {
      depthBracket++;
      buf += ch;
    } else if (ch === ']') {
      depthBracket = Math.max(0, depthBracket - 1);
      buf += ch;
    } else if (ch === delimiter && depthParen === 0 && depthBracket === 0) {
      if (buf.trim()) parts.push(buf.trim());
      buf = '';
    } else {
      buf += ch;
    }
  }
  if (buf.trim()) parts.push(buf.trim());
  return parts;
}

function parseComplexSelector(selector) {
  const tokens = [];
  let i = 0;
  const s = selector.trim();
  while (i < s.length) {
    while (i < s.length && /\s/.test(s[i])) i++;
    if (i >= s.length) break;
    if (s[i] === '>' || s[i] === '+' || s[i] === '~') {
      tokens.push({ type: 'comb', value: s[i] });
      i++;
      continue;
    }
    let compound = '';
    let depthParen = 0;
    let depthBracket = 0;
    let quote = null;
    while (i < s.length) {
      const ch = s[i];
      if (quote) {
        compound += ch;
        if (ch === '\\' && i + 1 < s.length) compound += s[++i];
        else if (ch === quote) quote = null;
        i++;
        continue;
      }
      if (ch === '"' || ch === "'") {
        quote = ch;
        compound += ch;
        i++;
      } else if (ch === '(') {
        depthParen++;
        compound += ch;
        i++;
      } else if (ch === ')') {
        depthParen = Math.max(0, depthParen - 1);
        compound += ch;
        i++;
      } else if (ch === '[') {
        depthBracket++;
        compound += ch;
        i++;
      } else if (ch === ']') {
        depthBracket = Math.max(0, depthBracket - 1);
        compound += ch;
        i++;
      } else if (depthParen === 0 && depthBracket === 0 && (/\s/.test(ch) || ch === '>' || ch === '+' || ch === '~')) {
        break;
      } else {
        compound += ch;
        i++;
      }
    }
    if (compound) {
      if (tokens.length > 0 && tokens[tokens.length - 1].type === 'compound') {
        tokens.push({ type: 'comb', value: ' ' });
      }
      tokens.push({ type: 'compound', value: compound });
    }
  }
  return tokens;
}

function matchesCompound(el, compound) {
  if (!el || el.nodeType !== 1) return false;
  let i = 0;
  let tagSeen = false;
  while (i < compound.length) {
    const ch = compound[i];
    if (ch === '*') {
      tagSeen = true;
      i++;
    } else if (ch === '#') {
      i++;
      const start = i;
      while (i < compound.length && /[a-zA-Z0-9_-]/.test(compound[i])) i++;
      const id = compound.slice(start, i);
      if (el.getAttribute('id') !== id) return false;
    } else if (ch === '.') {
      i++;
      const start = i;
      while (i < compound.length && /[a-zA-Z0-9_-]/.test(compound[i])) i++;
      const cls = compound.slice(start, i);
      if (!el.classList.contains(cls)) return false;
    } else if (ch === '[') {
      const end = findClosing(compound, i, '[', ']');
      if (end === -1) return false;
      const expr = compound.slice(i + 1, end).trim();
      if (!matchesAttr(el, expr)) return false;
      i = end + 1;
    } else if (ch === ':') {
      i++;
      const start = i;
      while (i < compound.length && /[a-zA-Z0-9_-]/.test(compound[i])) i++;
      const pseudo = compound.slice(start, i).toLowerCase();
      let arg = null;
      if (compound[i] === '(') {
        const end = findClosing(compound, i, '(', ')');
        if (end === -1) return false;
        arg = compound.slice(i + 1, end).trim();
        i = end + 1;
      }
      if (!matchesPseudo(el, pseudo, arg)) return false;
    } else if (/[a-zA-Z]/.test(ch) && !tagSeen) {
      const start = i;
      while (i < compound.length && /[a-zA-Z0-9_-]/.test(compound[i])) i++;
      const tag = compound.slice(start, i).toUpperCase();
      if (el.tagName !== tag) return false;
      tagSeen = true;
    } else {
      i++;
    }
  }
  return true;
}

function findClosing(str, start, openCh, closeCh) {
  let depth = 0;
  let quote = null;
  for (let i = start; i < str.length; i++) {
    const ch = str[i];
    if (quote) {
      if (ch === '\\' && i + 1 < str.length) i++;
      else if (ch === quote) quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") quote = ch;
    else if (ch === openCh) depth++;
    else if (ch === closeCh) {
      depth--;
      if (depth === 0) return i;
    }
  }
  return -1;
}

function matchesAttr(el, expr) {
  const m = expr.match(/^([a-zA-Z_:][a-zA-Z0-9_:\-]*)\s*(?:([*^$~|]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?(?:\s+([iIsS]))?$/);
  if (!m) return false;
  const [, rawName, op, dq, sq, bare, flag] = m;
  const name = rawName.toLowerCase();
  if (!op) {
    return el.hasAttribute(name) || (name === 'checked' && Boolean(el.checked)) || (name === 'disabled' && Boolean(el.disabled));
  }
  const expectedRaw = dq ?? sq ?? bare ?? '';
  let actual = el.getAttribute(name);
  if (actual === null) return false;
  let expected = expectedRaw;
  if (flag && flag.toLowerCase() === 'i') {
    actual = actual.toLowerCase();
    expected = expected.toLowerCase();
  }
  switch (op) {
    case '=': return actual === expected;
    case '*=': return expected !== '' && actual.includes(expected);
    case '^=': return expected !== '' && actual.startsWith(expected);
    case '$=': return expected !== '' && actual.endsWith(expected);
    case '~=': return actual.split(/\s+/).includes(expected);
    case '|=': return actual === expected || actual.startsWith(`${expected}-`);
    default: return false;
  }
}

function matchesPseudo(el, pseudo, arg) {
  switch (pseudo) {
    case 'not':
      return arg ? !matchesSelector(el, arg) : true;
    case 'is':
    case 'where':
      return arg ? matchesSelector(el, arg) : false;
    case 'first-child':
      return el.parentNode ? el.parentNode.children[0] === el : false;
    case 'last-child':
      return el.parentNode ? el.parentNode.children[el.parentNode.children.length - 1] === el : false;
    case 'only-child':
      return el.parentNode ? el.parentNode.children.length === 1 : false;
    case 'checked':
      return Boolean(el.checked);
    case 'disabled':
      return Boolean(el.disabled) || el.hasAttribute('disabled');
    case 'empty':
      return el.childNodes.length === 0;
    default:
      return false;
  }
}

function matchesComplexTokens(el, tokens, idx) {
  if (!el || el.nodeType !== 1 || idx < 0) return false;
  if (!matchesCompound(el, tokens[idx].value)) return false;
  if (idx === 0) return true;
  const comb = tokens[idx - 1].value;
  const nextIdx = idx - 2;
  if (comb === ' ') {
    let p = el.parentNode;
    while (p && p.nodeType === 1) {
      if (matchesComplexTokens(p, tokens, nextIdx)) return true;
      p = p.parentNode;
    }
    return false;
  }
  if (comb === '>') {
    return el.parentNode && el.parentNode.nodeType === 1
      ? matchesComplexTokens(el.parentNode, tokens, nextIdx)
      : false;
  }
  if (comb === '+') {
    const prev = el.previousElementSibling;
    return prev ? matchesComplexTokens(prev, tokens, nextIdx) : false;
  }
  if (comb === '~') {
    let prev = el.previousElementSibling;
    while (prev) {
      if (matchesComplexTokens(prev, tokens, nextIdx)) return true;
      prev = prev.previousElementSibling;
    }
    return false;
  }
  return false;
}

export function matchesSelector(el, selector) {
  if (!el || el.nodeType !== 1 || !selector) return false;
  const parts = splitTopLevel(String(selector), ',');
  for (const part of parts) {
    const tokens = parseComplexSelector(part);
    if (tokens.length > 0 && matchesComplexTokens(el, tokens, tokens.length - 1)) {
      return true;
    }
  }
  return false;
}

function queryAllInRoot(root, selector) {
  const results = [];
  const parts = splitTopLevel(String(selector), ',').map(parseComplexSelector).filter((t) => t.length > 0);
  if (parts.length === 0) return results;

  const walk = (node) => {
    for (const child of node.childNodes) {
      if (child.nodeType === 1) {
        for (const tokens of parts) {
          if (matchesComplexTokens(child, tokens, tokens.length - 1)) {
            results.push(child);
            break;
          }
        }
        walk(child);
      }
    }
  };
  walk(root);
  return results;
}

function notifyObservers(target, record) {
  const doc = target.ownerDocument || (target.nodeType === 9 ? target : null);
  if (!doc || !doc._observers || doc._observers.size === 0) return;

  for (const obs of doc._observers) {
    for (const reg of obs._registrations) {
      const isSame = reg.target === target;
      const isDescendant = reg.options.subtree && isNodeWithin(target, reg.target);
      if (!isSame && !isDescendant) continue;
      if (record.type === 'childList' && !reg.options.childList) continue;
      if (record.type === 'characterData' && !reg.options.characterData) continue;
      if (record.type === 'attributes') {
        if (!reg.options.attributes) continue;
        if (Array.isArray(reg.options.attributeFilter) && !reg.options.attributeFilter.includes(record.attributeName)) {
          continue;
        }
      }
      obs._queueRecord(record);
      break;
    }
  }
}

function isNodeWithin(node, ancestor) {
  let cur = node;
  while (cur) {
    if (cur === ancestor) return true;
    cur = cur.parentNode;
  }
  return false;
}

export class SimMutationObserver {
  constructor(callback, doc) {
    this._callback = callback;
    this._doc = doc;
    this._registrations = [];
    this._records = [];
    this._scheduled = false;
  }

  observe(target, options = {}) {
    if (!target) throw new TypeError('MutationObserver.observe requires a target node');
    const doc = target.ownerDocument || (target.nodeType === 9 ? target : this._doc);
    if (doc) {
      this._doc = doc;
      doc._observers.add(this);
    }
    const existing = this._registrations.find((r) => r.target === target);
    if (existing) existing.options = { ...options };
    else this._registrations.push({ target, options: { ...options } });
  }

  disconnect() {
    this._registrations = [];
    this._records = [];
    if (this._doc) this._doc._observers.delete(this);
  }

  takeRecords() {
    const out = this._records;
    this._records = [];
    return out;
  }

  _queueRecord(record) {
    this._records.push(record);
    if (!this._scheduled) {
      this._scheduled = true;
      queueMicrotask(() => {
        this._scheduled = false;
        if (this._records.length === 0) return;
        const batch = this._records;
        this._records = [];
        this._callback(batch, this);
      });
    }
  }
}

class SimClassList {
  constructor(el) {
    this._el = el;
  }

  _getList() {
    const raw = this._el._attrs.get('class') || '';
    return raw.trim() ? raw.trim().split(/\s+/) : [];
  }

  _setList(list) {
    const unique = [...new Set(list.filter(Boolean))];
    this._el.setAttribute('class', unique.join(' '));
  }

  add(...names) {
    const list = this._getList();
    for (const n of names) {
      if (n && !list.includes(n)) list.push(n);
    }
    this._setList(list);
  }

  remove(...names) {
    const removeSet = new Set(names);
    this._setList(this._getList().filter((n) => !removeSet.has(n)));
  }

  toggle(name, force) {
    const list = this._getList();
    const has = list.includes(name);
    const shouldHave = force !== undefined ? Boolean(force) : !has;
    if (shouldHave && !has) list.push(name);
    else if (!shouldHave && has) list.splice(list.indexOf(name), 1);
    this._setList(list);
    return shouldHave;
  }

  contains(name) {
    return this._getList().includes(name);
  }

  replace(oldName, newName) {
    const list = this._getList();
    const idx = list.indexOf(oldName);
    if (idx === -1) return false;
    list[idx] = newName;
    this._setList(list);
    return true;
  }

  get length() {
    return this._getList().length;
  }

  item(i) {
    return this._getList()[i] ?? null;
  }

  toString() {
    return this._el._attrs.get('class') || '';
  }

  [Symbol.iterator]() {
    return this._getList()[Symbol.iterator]();
  }
}

function createStyleObject(el) {
  const map = new Map();
  let syncing = false;

  const parseCssText = (text) => {
    map.clear();
    for (const part of String(text || '').split(';')) {
      const idx = part.indexOf(':');
      if (idx === -1) continue;
      const k = part.slice(0, idx).trim().toLowerCase();
      const v = part.slice(idx + 1).trim();
      if (k && v) map.set(k, v);
    }
  };

  const serialize = () => {
    const parts = [];
    for (const [k, v] of map.entries()) parts.push(`${k}: ${v}`);
    return parts.join('; ');
  };

  const syncAttr = () => {
    if (syncing) return;
    syncing = true;
    const text = serialize();
    if (text) el._setAttrInternal('style', text);
    else el._removeAttrInternal('style');
    syncing = false;
  };

  const target = {
    get cssText() {
      return serialize();
    },
    set cssText(val) {
      parseCssText(val);
      syncAttr();
    },
    setProperty(name, value) {
      const k = String(name).trim().toLowerCase();
      const v = value === null || value === undefined ? '' : String(value).trim();
      if (!v) map.delete(k);
      else map.set(k, v);
      syncAttr();
    },
    getPropertyValue(name) {
      return map.get(String(name).trim().toLowerCase()) || '';
    },
    removeProperty(name) {
      const k = String(name).trim().toLowerCase();
      const prev = map.get(k) || '';
      map.delete(k);
      syncAttr();
      return prev;
    },
    _syncFromAttr(val) {
      if (syncing) return;
      parseCssText(val);
    },
  };

  return new Proxy(target, {
    get(obj, prop) {
      if (prop in obj) return obj[prop];
      if (typeof prop === 'string') {
        return map.get(camelToKebab(prop).toLowerCase()) || '';
      }
      return undefined;
    },
    set(obj, prop, val) {
      if (prop === 'cssText') {
        obj.cssText = val;
        return true;
      }
      if (typeof prop === 'string') {
        obj.setProperty(camelToKebab(prop), val);
        return true;
      }
      return false;
    },
  });
}

function createDatasetProxy(el) {
  return new Proxy({}, {
    get(_, prop) {
      if (typeof prop !== 'string') return undefined;
      return el.getAttribute(`data-${camelToKebab(prop)}`) ?? undefined;
    },
    set(_, prop, value) {
      if (typeof prop !== 'string') return false;
      el.setAttribute(`data-${camelToKebab(prop)}`, String(value));
      return true;
    },
    deleteProperty(_, prop) {
      if (typeof prop !== 'string') return false;
      el.removeAttribute(`data-${camelToKebab(prop)}`);
      return true;
    },
    has(_, prop) {
      if (typeof prop !== 'string') return false;
      return el.hasAttribute(`data-${camelToKebab(prop)}`);
    },
  });
}

export class SimNode extends EventTargetMixin {
  constructor(nodeType, ownerDocument) {
    super();
    this.nodeType = nodeType;
    this.ownerDocument = ownerDocument;
    this.parentNode = null;
    this.childNodes = [];
  }

  get parentElement() {
    return this.parentNode && this.parentNode.nodeType === 1 ? this.parentNode : null;
  }

  get firstChild() {
    return this.childNodes[0] || null;
  }

  get lastChild() {
    return this.childNodes[this.childNodes.length - 1] || null;
  }

  get previousSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx > 0 ? this.parentNode.childNodes[idx - 1] : null;
  }

  get nextSibling() {
    if (!this.parentNode) return null;
    const idx = this.parentNode.childNodes.indexOf(this);
    return idx >= 0 && idx < this.parentNode.childNodes.length - 1 ? this.parentNode.childNodes[idx + 1] : null;
  }

  get children() {
    return this.childNodes.filter((n) => n.nodeType === 1);
  }

  get firstElementChild() {
    return this.children[0] || null;
  }

  get lastElementChild() {
    const c = this.children;
    return c[c.length - 1] || null;
  }

  get previousElementSibling() {
    let n = this.previousSibling;
    while (n) {
      if (n.nodeType === 1) return n;
      n = n.previousSibling;
    }
    return null;
  }

  get nextElementSibling() {
    let n = this.nextSibling;
    while (n) {
      if (n.nodeType === 1) return n;
      n = n.nextSibling;
    }
    return null;
  }

  get isConnected() {
    let cur = this;
    while (cur) {
      if (cur.nodeType === 9) return true;
      if (cur.nodeType === 11 && cur.host) {
        cur = cur.host;
        continue;
      }
      cur = cur.parentNode;
    }
    return false;
  }

  contains(other) {
    let cur = other;
    while (cur) {
      if (cur === this) return true;
      cur = cur.parentNode;
    }
    return false;
  }

  getRootNode() {
    let cur = this;
    while (cur.parentNode) cur = cur.parentNode;
    return cur;
  }

  appendChild(node) {
    return this.insertBefore(node, null);
  }

  insertBefore(node, refNode) {
    if (node.nodeType === 11) {
      const moved = [...node.childNodes];
      for (const child of moved) {
        this.insertBefore(child, refNode);
      }
      return node;
    }
    if (node.parentNode) {
      node.parentNode.removeChild(node);
    }
    const idx = refNode ? this.childNodes.indexOf(refNode) : -1;
    if (idx >= 0) this.childNodes.splice(idx, 0, node);
    else this.childNodes.push(node);
    node.parentNode = this;
    if (!node.ownerDocument && this.ownerDocument) node.ownerDocument = this.ownerDocument;
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: [node],
      removedNodes: [],
      previousSibling: node.previousSibling,
      nextSibling: node.nextSibling,
    });
    return node;
  }

  removeChild(node) {
    const idx = this.childNodes.indexOf(node);
    if (idx === -1) return node;
    const prev = idx > 0 ? this.childNodes[idx - 1] : null;
    const next = idx < this.childNodes.length - 1 ? this.childNodes[idx + 1] : null;
    this.childNodes.splice(idx, 1);
    node.parentNode = null;
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: [],
      removedNodes: [node],
      previousSibling: prev,
      nextSibling: next,
    });
    return node;
  }

  replaceChild(newNode, oldNode) {
    const idx = this.childNodes.indexOf(oldNode);
    if (idx === -1) return oldNode;
    this.insertBefore(newNode, oldNode);
    this.removeChild(oldNode);
    return oldNode;
  }

  append(...nodes) {
    for (const n of nodes) {
      this.appendChild(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n);
    }
  }

  prepend(...nodes) {
    const first = this.firstChild;
    for (const n of nodes) {
      this.insertBefore(typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n, first);
    }
  }

  replaceChildren(...nodes) {
    const removed = [...this.childNodes];
    for (const child of removed) child.parentNode = null;
    this.childNodes = [];
    const added = [];
    for (const n of nodes) {
      const node = typeof n === 'string' ? this.ownerDocument.createTextNode(n) : n;
      if (node.parentNode) node.parentNode.removeChild(node);
      node.parentNode = this;
      this.childNodes.push(node);
      added.push(node);
    }
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: added,
      removedNodes: removed,
      previousSibling: null,
      nextSibling: null,
    });
  }

  remove() {
    if (this.parentNode) this.parentNode.removeChild(this);
  }

  get textContent() {
    if (this.nodeType === 3 || this.nodeType === 8) return this._data;
    return this.childNodes.map((n) => (n.nodeType === 8 ? '' : n.textContent)).join('');
  }

  set textContent(val) {
    const str = val === null || val === undefined ? '' : String(val);
    if (this.nodeType === 3 || this.nodeType === 8) {
      const oldValue = this._data;
      this._data = str;
      notifyObservers(this, { type: 'characterData', target: this, oldValue });
      return;
    }
    const removed = [...this.childNodes];
    for (const c of removed) c.parentNode = null;
    this.childNodes = [];
    const added = [];
    if (str) {
      const textNode = this.ownerDocument.createTextNode(str);
      textNode.parentNode = this;
      this.childNodes.push(textNode);
      added.push(textNode);
    }
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: added,
      removedNodes: removed,
      previousSibling: null,
      nextSibling: null,
    });
  }

  cloneNode(deep = false) {
    if (this.nodeType === 3) return this.ownerDocument.createTextNode(this._data);
    if (this.nodeType === 8) return this.ownerDocument.createComment(this._data);
    if (this.nodeType === 11) {
      const frag = this.ownerDocument.createDocumentFragment();
      if (deep) {
        for (const c of this.childNodes) frag.appendChild(c.cloneNode(true));
      }
      return frag;
    }
    const el = this.ownerDocument.createElement(this.tagName.toLowerCase());
    for (const [k, v] of this._attrs.entries()) el.setAttribute(k, v);
    if (deep) {
      for (const c of this.childNodes) el.appendChild(c.cloneNode(true));
    }
    return el;
  }
}

export class SimText extends SimNode {
  constructor(data, ownerDocument) {
    super(3, ownerDocument);
    this.nodeName = '#text';
    this._data = String(data);
  }
  get data() { return this._data; }
  set data(v) { this.textContent = v; }
  get nodeValue() { return this._data; }
  set nodeValue(v) { this.textContent = v; }
}

export class SimComment extends SimNode {
  constructor(data, ownerDocument) {
    super(8, ownerDocument);
    this.nodeName = '#comment';
    this._data = String(data);
  }
  get data() { return this._data; }
  set data(v) { this.textContent = v; }
}

function parseHtmlInto(parent, html, doc) {
  const src = String(html || '');
  const stack = [parent];
  let i = 0;

  while (i < src.length) {
    const lt = src.indexOf('<', i);
    if (lt === -1) {
      const text = decodeHtmlEntities(src.slice(i));
      if (text) appendParsedChild(stack[stack.length - 1], doc.createTextNode(text));
      break;
    }
    if (lt > i) {
      const text = decodeHtmlEntities(src.slice(i, lt));
      if (text) appendParsedChild(stack[stack.length - 1], doc.createTextNode(text));
    }

    if (src.startsWith('<!--', lt)) {
      const end = src.indexOf('-->', lt + 4);
      const commentEnd = end === -1 ? src.length : end;
      appendParsedChild(stack[stack.length - 1], doc.createComment(src.slice(lt + 4, commentEnd)));
      i = end === -1 ? src.length : end + 3;
      continue;
    }

    if (src.startsWith('<!', lt)) {
      const gt = src.indexOf('>', lt + 2);
      i = gt === -1 ? src.length : gt + 1;
      continue;
    }

    if (src[lt + 1] === '/') {
      const gt = src.indexOf('>', lt + 2);
      const closeTag = (gt === -1 ? src.slice(lt + 2) : src.slice(lt + 2, gt)).trim().toLowerCase();
      for (let s = stack.length - 1; s >= 1; s--) {
        if (stack[s].tagName.toLowerCase() === closeTag) {
          stack.length = s;
          break;
        }
      }
      i = gt === -1 ? src.length : gt + 1;
      continue;
    }

    let j = lt + 1;
    while (j < src.length && /[a-zA-Z0-9:-]/.test(src[j])) j++;
    const tagName = src.slice(lt + 1, j).toLowerCase();
    if (!tagName) {
      appendParsedChild(stack[stack.length - 1], doc.createTextNode('<'));
      i = lt + 1;
      continue;
    }

    const el = doc.createElement(tagName);
    let selfClosing = false;

    while (j < src.length) {
      while (j < src.length && /\s/.test(src[j])) j++;
      if (src[j] === '/' && src[j + 1] === '>') {
        selfClosing = true;
        j += 2;
        break;
      }
      if (src[j] === '>') {
        j++;
        break;
      }
      const nameStart = j;
      while (j < src.length && !/[\s=/>]/.test(src[j])) j++;
      const attrName = src.slice(nameStart, j);
      if (!attrName) {
        j++;
        continue;
      }
      while (j < src.length && /\s/.test(src[j])) j++;
      let attrVal = '';
      if (src[j] === '=') {
        j++;
        while (j < src.length && /\s/.test(src[j])) j++;
        if (src[j] === '"' || src[j] === "'") {
          const q = src[j++];
          const valStart = j;
          while (j < src.length && src[j] !== q) j++;
          attrVal = decodeHtmlEntities(src.slice(valStart, j));
          if (src[j] === q) j++;
        } else {
          const valStart = j;
          while (j < src.length && !/[\s>]/.test(src[j])) j++;
          attrVal = decodeHtmlEntities(src.slice(valStart, j));
        }
      }
      el._setAttrInternal(attrName.toLowerCase(), attrVal);
      if (attrName.toLowerCase() === 'checked') el._checked = true;
      if (attrName.toLowerCase() === 'disabled') el._disabled = true;
      if (attrName.toLowerCase() === 'value') el._value = attrVal;
      if (attrName.toLowerCase() === 'style') el.style._syncFromAttr(attrVal);
    }

    appendParsedChild(stack[stack.length - 1], el);
    i = j;

    if (RAW_TEXT_TAGS.has(tagName) && !selfClosing) {
      const re = new RegExp(`</${tagName}\\s*>`, 'i');
      const rest = src.slice(i);
      const m = re.exec(rest);
      const rawEnd = m ? i + m.index : src.length;
      const rawText = src.slice(i, rawEnd);
      if (rawText) appendParsedChild(el, doc.createTextNode(rawText));
      i = m ? i + m.index + m[0].length : src.length;
      continue;
    }

    if (!selfClosing && !VOID_TAGS.has(tagName)) {
      stack.push(el);
    }
  }
}

function appendParsedChild(parent, child) {
  child.parentNode = parent;
  parent.childNodes.push(child);
}

function serializeChildHtml(node) {
  if (node.nodeType === 3) return escapeHtml(node._data);
  if (node.nodeType === 8) return `<!--${node._data}-->`;
  if (node.nodeType !== 1) return '';
  const tag = node.tagName.toLowerCase();
  const attrs = [];
  for (const [k, v] of node._attrs.entries()) {
    attrs.push(`${k}="${escapeAttr(v)}"`);
  }
  const open = attrs.length ? `<${tag} ${attrs.join(' ')}>` : `<${tag}>`;
  if (VOID_TAGS.has(tag)) return open;
  const inner = node.childNodes.map(serializeChildHtml).join('');
  return `${open}${inner}</${tag}>`;
}

export class SimDocumentFragment extends SimNode {
  constructor(ownerDocument) {
    super(11, ownerDocument);
    this.nodeName = '#document-fragment';
  }

  get innerHTML() {
    return this.childNodes.map(serializeChildHtml).join('');
  }

  set innerHTML(html) {
    const removed = [...this.childNodes];
    for (const c of removed) c.parentNode = null;
    this.childNodes = [];
    parseHtmlInto(this, html, this.ownerDocument);
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: [...this.childNodes],
      removedNodes: removed,
      previousSibling: null,
      nextSibling: null,
    });
  }

  getElementById(id) {
    const target = String(id);
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          if (c.getAttribute('id') === target) return c;
          const found = walk(c);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(this);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    return queryAllInRoot(this, selector);
  }
}

export class SimShadowRoot extends SimDocumentFragment {
  constructor(host, mode = 'open') {
    super(host.ownerDocument);
    this.host = host;
    this.mode = mode;
    this.adoptedStyleSheets = [];
  }
}

export class SimElement extends SimNode {
  constructor(tagName, ownerDocument) {
    super(1, ownerDocument);
    this.tagName = String(tagName).toUpperCase();
    this.nodeName = this.tagName;
    this._attrs = new Map();
    this.classList = new SimClassList(this);
    this.style = createStyleObject(this);
    this.dataset = createDatasetProxy(this);
    this.shadowRoot = null;
    this._checked = false;
    this._disabled = false;
    this._value = '';
    this._rect = { left: 0, top: 0, width: 280, height: 220 };
    this.scrollTop = 0;
    this.scrollHeight = 0;
    this.clientWidth = 280;
    this.clientHeight = 220;
    this.offsetWidth = 280;
    this.offsetHeight = 220;
  }

  _setAttrInternal(name, value) {
    this._attrs.set(String(name).toLowerCase(), String(value));
  }

  _removeAttrInternal(name) {
    this._attrs.delete(String(name).toLowerCase());
  }

  getAttribute(name) {
    const val = this._attrs.get(String(name).toLowerCase());
    return val === undefined ? null : val;
  }

  setAttribute(name, value) {
    const k = String(name).toLowerCase();
    const v = String(value);
    const oldValue = this._attrs.get(k) ?? null;
    this._attrs.set(k, v);
    if (k === 'style') this.style._syncFromAttr(v);
    if (k === 'disabled') this._disabled = true;
    if (k === 'checked') this._checked = true;
    if (k === 'value') this._value = v;
    notifyObservers(this, { type: 'attributes', target: this, attributeName: k, oldValue });
  }

  removeAttribute(name) {
    const k = String(name).toLowerCase();
    const oldValue = this._attrs.get(k) ?? null;
    this._attrs.delete(k);
    if (k === 'style') this.style._syncFromAttr('');
    if (k === 'disabled') this._disabled = false;
    if (k === 'checked') this._checked = false;
    notifyObservers(this, { type: 'attributes', target: this, attributeName: k, oldValue });
  }

  hasAttribute(name) {
    return this._attrs.has(String(name).toLowerCase());
  }

  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }

  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }

  get title() { return this.getAttribute('title') || ''; }
  set title(v) { this.setAttribute('title', v); }

  get src() { return this.getAttribute('src') || ''; }
  set src(v) { this.setAttribute('src', v); }

  get href() { return this.getAttribute('href') || ''; }
  set href(v) { this.setAttribute('href', v); }

  get type() { return this.getAttribute('type') || ''; }
  set type(v) { this.setAttribute('type', v); }

  get disabled() { return this._disabled; }
  set disabled(v) {
    this._disabled = Boolean(v);
    if (this._disabled) this._setAttrInternal('disabled', '');
    else this._removeAttrInternal('disabled');
  }

  get checked() { return this._checked; }
  set checked(v) { this._checked = Boolean(v); }

  get value() {
    if (this.tagName === 'SELECT') {
      if (this._value !== '') return this._value;
      const opt = this.querySelector('option[selected]') || this.querySelector('option');
      return opt ? (opt.getAttribute('value') ?? opt.textContent) : '';
    }
    return this._value;
  }
  set value(v) { this._value = String(v ?? ''); }

  get hidden() { return this.hasAttribute('hidden'); }
  set hidden(v) {
    if (v) this.setAttribute('hidden', '');
    else this.removeAttribute('hidden');
  }

  get innerText() {
    const collect = (node) => {
      if (node.nodeType === 3) return node._data;
      if (node.nodeType !== 1) return '';
      if (RAW_TEXT_TAGS.has(node.tagName.toLowerCase())) return '';
      if (node.hidden || node.style.display === 'none') return '';
      return node.childNodes.map(collect).join('');
    };
    return collect(this);
  }

  set innerText(val) {
    this.textContent = val;
  }

  get innerHTML() {
    return this.childNodes.map(serializeChildHtml).join('');
  }

  set innerHTML(html) {
    const removed = [...this.childNodes];
    for (const c of removed) c.parentNode = null;
    this.childNodes = [];
    parseHtmlInto(this, html, this.ownerDocument);
    notifyObservers(this, {
      type: 'childList',
      target: this,
      addedNodes: [...this.childNodes],
      removedNodes: removed,
      previousSibling: null,
      nextSibling: null,
    });
  }

  get outerHTML() {
    return serializeChildHtml(this);
  }

  attachShadow({ mode = 'open' } = {}) {
    if (this.shadowRoot) throw new Error('Shadow root already attached');
    const root = new SimShadowRoot(this, mode);
    if (mode === 'open') this.shadowRoot = root;
    this._shadowRootInternal = root;
    return root;
  }

  matches(selector) {
    return matchesSelector(this, selector);
  }

  closest(selector) {
    let cur = this;
    while (cur && cur.nodeType === 1) {
      if (matchesSelector(cur, selector)) return cur;
      cur = cur.parentNode;
    }
    return null;
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    return queryAllInRoot(this, selector);
  }

  getElementsByClassName(cls) {
    return this.querySelectorAll(`.${cls.trim().split(/\s+/).join('.')}`);
  }

  getElementsByTagName(tag) {
    return this.querySelectorAll(tag);
  }

  getBoundingClientRect() {
    const win = this.ownerDocument?.defaultView;
    const vw = win?.innerWidth ?? 1280;
    const vh = win?.innerHeight ?? 800;
    const width = this._rect.width;
    const height = this._rect.height;
    let left = this._rect.left;
    let top = this._rect.top;
    if (Number.isFinite(parseFloat(this.style.left))) {
      left = parseFloat(this.style.left);
    } else if (Number.isFinite(parseFloat(this.style.right))) {
      left = vw - parseFloat(this.style.right) - width;
    }
    if (Number.isFinite(parseFloat(this.style.top))) {
      top = parseFloat(this.style.top);
    } else if (Number.isFinite(parseFloat(this.style.bottom))) {
      top = vh - parseFloat(this.style.bottom) - height;
    }
    return {
      left,
      top,
      width,
      height,
      right: left + width,
      bottom: top + height,
      x: left,
      y: top,
    };
  }

  setPointerCapture() {}
  releasePointerCapture() {}
  scrollIntoView() {}
  focus() {
    if (this.ownerDocument) this.ownerDocument.activeElement = this;
    this.dispatchEvent(new SimEvent('focus', { bubbles: false }));
  }
  blur() {
    if (this.ownerDocument && this.ownerDocument.activeElement === this) {
      this.ownerDocument.activeElement = this.ownerDocument.body;
    }
    this.dispatchEvent(new SimEvent('blur', { bubbles: false }));
  }

  click() {
    if (this._disabled) return;
    if (this.tagName === 'INPUT' && (this.type === 'checkbox' || this.type === 'radio')) {
      this._checked = this.type === 'radio' ? true : !this._checked;
    }
    const ev = new SimMouseEvent('click', { bubbles: true, cancelable: true });
    this.dispatchEvent(ev);
    if (this.tagName === 'INPUT' && (this.type === 'checkbox' || this.type === 'radio')) {
      this.dispatchEvent(new SimEvent('change', { bubbles: true }));
    }
  }
}

export class SimVideoElement extends SimElement {
  constructor(ownerDocument) {
    super('video', ownerDocument);
    this.muted = false;
    this.defaultMuted = false;
    this.volume = 1;
    this.paused = true;
    this.ended = false;
    this._currentTime = 0;
    this.duration = 120;
    this.playbackRate = 1;
    this.readyState = 4;
    this.networkState = 1;
    this.error = null;
    this.playCalls = [];
    this.pauseCalls = 0;
    this.seekWrites = [];
    this._playHandler = null;
  }

  get currentTime() {
    return this._currentTime;
  }

  set currentTime(val) {
    this.seekWrites.push({ from: this._currentTime, to: val, stack: new Error().stack });
    this._currentTime = Number(val);
  }

  get currentSrc() {
    return this.src || 'https://yhxt.swjtu.edu.cn/mock/video.mp4';
  }

  play() {
    this.playCalls.push({ muted: this.muted, playbackRate: this.playbackRate, time: Date.now() });
    if (typeof this._playHandler === 'function') {
      return this._playHandler(this);
    }
    this.paused = false;
    this.ended = false;
    this.dispatchEvent(new SimEvent('play', { bubbles: false }));
    this.dispatchEvent(new SimEvent('playing', { bubbles: false }));
    return Promise.resolve();
  }

  pause() {
    this.pauseCalls++;
    if (!this.paused) {
      this.paused = true;
      this.dispatchEvent(new SimEvent('pause', { bubbles: false }));
    }
  }

  load() {}
  canPlayType() { return 'probably'; }

  simulateEnded() {
    this._currentTime = this.duration;
    this.paused = true;
    this.ended = true;
    this.dispatchEvent(new SimEvent('ended', { bubbles: false }));
  }

  simulateTimeUpdate(t) {
    this._currentTime = t;
    this.dispatchEvent(new SimEvent('timeupdate', { bubbles: false }));
  }

  simulateLoadedMetadata(duration = 120) {
    this.duration = duration;
    this.readyState = 4;
    this.dispatchEvent(new SimEvent('loadedmetadata', { bubbles: false }));
  }
}

export class SimDocument extends SimNode {
  constructor() {
    super(9, null);
    this.ownerDocument = this;
    this.nodeName = '#document';
    this._observers = new Set();
    this.defaultView = null;
    this.title = '扬华学堂';
    this.readyState = 'complete';
    this.hidden = false;
    this.visibilityState = 'visible';
    this._hasFocus = true;
    this.fullscreenElement = null;
    this.webkitFullscreenElement = null;
    this.cookie = '';
    this.documentElement = this.createElement('html');
    this.documentElement.clientWidth = 1280;
    this.documentElement.clientHeight = 800;
    this.head = this.createElement('head');
    this.body = this.createElement('body');
    this.documentElement.appendChild(this.head);
    this.documentElement.appendChild(this.body);
    this.appendChild(this.documentElement);
    this.activeElement = this.body;
  }

  hasFocus() {
    return this._hasFocus;
  }

  createElement(tag) {
    const t = String(tag).toLowerCase();
    if (t === 'video') return new SimVideoElement(this);
    return new SimElement(t, this);
  }

  createElementNS(_ns, tag) {
    return this.createElement(tag);
  }

  createTextNode(data) {
    return new SimText(data, this);
  }

  createComment(data) {
    return new SimComment(data, this);
  }

  createDocumentFragment() {
    return new SimDocumentFragment(this);
  }

  getElementById(id) {
    const target = String(id);
    const walk = (node) => {
      for (const c of node.childNodes) {
        if (c.nodeType === 1) {
          if (c.getAttribute('id') === target) return c;
          const found = walk(c);
          if (found) return found;
        }
      }
      return null;
    };
    return walk(this.documentElement);
  }

  querySelector(selector) {
    return this.querySelectorAll(selector)[0] || null;
  }

  querySelectorAll(selector) {
    return queryAllInRoot(this.documentElement, selector);
  }

  getElementsByClassName(cls) {
    return this.documentElement.getElementsByClassName(cls);
  }

  getElementsByTagName(tag) {
    return this.documentElement.getElementsByTagName(tag);
  }

  execCommand() {
    return false;
  }
}

class MemoryStorage {
  constructor() {
    this._map = new Map();
  }
  get length() { return this._map.size; }
  getItem(k) { return this._map.has(String(k)) ? this._map.get(String(k)) : null; }
  setItem(k, v) { this._map.set(String(k), String(v)); }
  removeItem(k) { this._map.delete(String(k)); }
  clear() { this._map.clear(); }
  key(i) { return [...this._map.keys()][i] ?? null; }
}

function makeLocation(initialUrl) {
  let current = new URL(initialUrl);
  const loc = {
    get href() { return current.href; },
    set href(val) { current = new URL(val, current.href); },
    get origin() { return current.origin; },
    get protocol() { return current.protocol; },
    get host() { return current.host; },
    get hostname() { return current.hostname; },
    get port() { return current.port; },
    get pathname() { return current.pathname; },
    get search() { return current.search; },
    get hash() { return current.hash; },
    assign(val) { current = new URL(val, current.href); },
    replace(val) { current = new URL(val, current.href); },
    reload() {},
    toString() { return current.href; },
    _setUrl(val) { current = new URL(val, current.href); },
  };
  return loc;
}

export function createBrowserEnv({
  url = 'https://yhxt.swjtu.edu.cn/study/teaching-classroom',
  inIframe = false,
  innerWidth = 1280,
  innerHeight = 800,
  initialGMStore = {},
  provideGM = true,
  throwOnNativeDialog = false,
} = {}) {
  const clock = new FakeClock();
  const doc = new SimDocument();
  const location = makeLocation(url);
  const localStorage = new MemoryStorage();
  const sessionStorage = new MemoryStorage();
  const gmStore = new Map(Object.entries(initialGMStore));
  const menuCommands = [];
  const notifications = [];
  const nativeDialogs = [];
  const clipboardWrites = [];
  const logs = [];
  const openCalls = [];

  const winTarget = new EventTargetMixin();
  const windowObj = Object.assign(winTarget, {
    document: doc,
    location,
    localStorage,
    sessionStorage,
    innerWidth,
    innerHeight,
    devicePixelRatio: 1,
    navigator: {
      userAgent: 'Mozilla/5.0 Chrome/136.0.0.0',
      language: 'zh-CN',
      clipboard: {
        writeText: async (text) => {
          clipboardWrites.push(String(text));
        },
      },
    },
    history: {
      length: 1,
      state: null,
      pushState(state, _title, nextUrl) {
        this.state = state;
        if (nextUrl !== undefined && nextUrl !== null) {
          location._setUrl(String(nextUrl));
        }
      },
      replaceState(state, _title, nextUrl) {
        this.state = state;
        if (nextUrl !== undefined && nextUrl !== null) {
          location._setUrl(String(nextUrl));
        }
      },
      back() {},
      forward() {},
      go() {},
    },
    getComputedStyle(el) {
      return {
        display: el.style.display || 'block',
        visibility: el.style.visibility || 'visible',
        position: el.style.position || 'static',
        zIndex: el.style.zIndex || 'auto',
        getPropertyValue: (prop) => el.style.getPropertyValue(prop),
      };
    },
    matchMedia(query) {
      return {
        matches: false,
        media: query,
        addEventListener() {},
        removeEventListener() {},
        addListener() {},
        removeListener() {},
      };
    },
    open(targetUrl, target, features) {
      openCalls.push({ url: targetUrl, target, features });
      return null;
    },
    alert(msg) {
      nativeDialogs.push({ type: 'alert', message: String(msg ?? '') });
      if (throwOnNativeDialog) throw new Error(`Forbidden native alert(): ${msg}`);
    },
    confirm(msg) {
      nativeDialogs.push({ type: 'confirm', message: String(msg ?? '') });
      if (throwOnNativeDialog) throw new Error(`Forbidden native confirm(): ${msg}`);
      return true;
    },
    prompt(msg, def) {
      nativeDialogs.push({ type: 'prompt', message: String(msg ?? ''), defaultValue: def });
      if (throwOnNativeDialog) throw new Error(`Forbidden native prompt(): ${msg}`);
      return def ?? '';
    },
    setTimeout: (...args) => clock.setTimeout(...args),
    clearTimeout: (id) => clock.clearTimeout(id),
    setInterval: (...args) => clock.setInterval(...args),
    clearInterval: (id) => clock.clearInterval(id),
    requestAnimationFrame: (fn) => clock.requestAnimationFrame(fn),
    cancelAnimationFrame: (id) => clock.cancelAnimationFrame(id),
    Event: SimEvent,
    CustomEvent: SimCustomEvent,
    MouseEvent: SimMouseEvent,
    PointerEvent: SimMouseEvent,
    KeyboardEvent: SimKeyboardEvent,
    Node: SimNode,
    Element: SimElement,
    HTMLElement: SimElement,
    HTMLVideoElement: SimVideoElement,
    MutationObserver: class BoundMutationObserver extends SimMutationObserver {
      constructor(cb) {
        super(cb, doc);
      }
    },
    URL,
    URLSearchParams,
    DOMException,
    getSelection() {
      return { removeAllRanges() {}, addRange() {} };
    },
  });

  doc.defaultView = windowObj;
  windowObj.window = windowObj;
  windowObj.self = windowObj;
  windowObj.globalThis = windowObj;
  windowObj.top = inIframe ? { mockedTop: true } : windowObj;
  windowObj.parent = windowObj.top;
  windowObj.addEventListener = windowObj.addEventListener.bind(windowObj);
  windowObj.removeEventListener = windowObj.removeEventListener.bind(windowObj);
  windowObj.dispatchEvent = windowObj.dispatchEvent.bind(windowObj);

  const mockConsole = {
    log: (...a) => logs.push({ level: 'log', args: a }),
    info: (...a) => logs.push({ level: 'info', args: a }),
    warn: (...a) => logs.push({ level: 'warn', args: a }),
    error: (...a) => logs.push({ level: 'error', args: a }),
    debug: (...a) => logs.push({ level: 'debug', args: a }),
  };

  class FakeDate extends Date {
    constructor(...args) {
      if (args.length === 0) super(clock.now());
      else super(...args);
    }
    static now() {
      return clock.now();
    }
  }

  const sandbox = {
    window: windowObj,
    self: windowObj,
    top: windowObj.top,
    parent: windowObj.parent,
    document: doc,
    location,
    history: windowObj.history,
    navigator: windowObj.navigator,
    localStorage,
    sessionStorage,
    getComputedStyle: windowObj.getComputedStyle,
    matchMedia: windowObj.matchMedia,
    open: windowObj.open,
    alert: windowObj.alert,
    confirm: windowObj.confirm,
    prompt: windowObj.prompt,
    setTimeout: windowObj.setTimeout,
    clearTimeout: windowObj.clearTimeout,
    setInterval: windowObj.setInterval,
    clearInterval: windowObj.clearInterval,
    requestAnimationFrame: windowObj.requestAnimationFrame,
    cancelAnimationFrame: windowObj.cancelAnimationFrame,
    Event: SimEvent,
    CustomEvent: SimCustomEvent,
    MouseEvent: SimMouseEvent,
    PointerEvent: SimMouseEvent,
    KeyboardEvent: SimKeyboardEvent,
    Node: SimNode,
    Element: SimElement,
    HTMLElement: SimElement,
    HTMLVideoElement: SimVideoElement,
    MutationObserver: windowObj.MutationObserver,
    URL,
    URLSearchParams,
    DOMException,
    Date: FakeDate,
    performance: { now: () => clock.now() },
    console: mockConsole,
    queueMicrotask,
    Promise,
    JSON,
    Math,
    Object,
    Array,
    Number,
    String,
    Boolean,
    RegExp,
    Error,
    TypeError,
    Map,
    Set,
    WeakMap,
    WeakSet,
    Symbol,
    parseInt,
    parseFloat,
    isNaN,
    isFinite,
    encodeURIComponent,
    decodeURIComponent,
  };

  if (provideGM) {
    sandbox.GM_getValue = (key, defaultValue) => (gmStore.has(key) ? gmStore.get(key) : defaultValue);
    sandbox.GM_setValue = (key, value) => { gmStore.set(key, value); };
    sandbox.GM_deleteValue = (key) => { gmStore.delete(key); };
    sandbox.GM_listValues = () => [...gmStore.keys()];
    sandbox.GM_registerMenuCommand = (name, fn) => { menuCommands.push({ name, fn }); return menuCommands.length; };
    sandbox.GM_notification = (optsOrText) => { notifications.push(optsOrText); };
    sandbox.GM_addStyle = (css) => {
      const style = doc.createElement('style');
      style.textContent = css;
      doc.head.appendChild(style);
      return style;
    };
    sandbox.GM_info = { script: { name: 'test', version: '1.0.0' }, scriptHandler: 'ScriptCat', version: '1.5.1' };
  }

  sandbox.globalThis = sandbox;
  // Also mirror GM_* onto window in case script probes window.GM_*
  if (provideGM) {
    windowObj.GM_getValue = sandbox.GM_getValue;
    windowObj.GM_setValue = sandbox.GM_setValue;
    windowObj.GM_registerMenuCommand = sandbox.GM_registerMenuCommand;
    windowObj.GM_notification = sandbox.GM_notification;
    windowObj.GM_info = sandbox.GM_info;
  }

  const context = vm.createContext(sandbox);

  function loadScript(code, filename = 'swjtu-yhxt-helper.user.js') {
    const script = new vm.Script(code, { filename });
    return script.runInContext(context);
  }

  function navigate(nextUrl, { firePopstate = true, fireHashchange = false } = {}) {
    const oldHref = location.href;
    location._setUrl(nextUrl);
    if (fireHashchange) {
      const ev = new SimEvent('hashchange', { bubbles: false });
      ev.oldURL = oldHref;
      ev.newURL = location.href;
      windowObj.dispatchEvent(ev);
    }
    if (firePopstate) {
      windowObj.dispatchEvent(new SimEvent('popstate', { bubbles: false }));
    }
  }

  function setHidden(hidden) {
    doc.hidden = Boolean(hidden);
    doc.visibilityState = hidden ? 'hidden' : 'visible';
    doc.dispatchEvent(new SimEvent('visibilitychange', { bubbles: true }));
  }

  function setFullscreen(el) {
    doc.fullscreenElement = el || null;
    doc.dispatchEvent(new SimEvent('fullscreenchange', { bubbles: true }));
  }

  return {
    clock,
    document: doc,
    window: windowObj,
    location,
    localStorage,
    sessionStorage,
    gmStore,
    menuCommands,
    notifications,
    nativeDialogs,
    clipboardWrites,
    logs,
    openCalls,
    sandbox,
    loadScript,
    navigate,
    setHidden,
    setFullscreen,
  };
}
