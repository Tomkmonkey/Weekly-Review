/* dom.js — 20 行原语。不依赖任何其它模块。 */

export const qs = (sel, root = document) => root.querySelector(sel);

/** el('div', {class:'a', text:'b', attrs:{...}, on:{click:fn}}, [children]) */
export function el(tag, props = {}, children = []) {
  const node = document.createElement(tag);
  if (props.class) node.className = props.class;
  if (props.text !== undefined && props.text !== null) node.textContent = String(props.text);
  if (props.attrs) for (const [k, v] of Object.entries(props.attrs)) {
    if (v !== null && v !== undefined && v !== false) node.setAttribute(k, v === true ? '' : String(v));
  }
  if (props.on) for (const [k, fn] of Object.entries(props.on)) node.addEventListener(k, fn);
  for (const child of [].concat(children)) {
    if (child === null || child === undefined || child === false) continue;
    node.append(child.nodeType ? child : document.createTextNode(String(child)));
  }
  return node;
}

export function text(value) {
  return document.createTextNode(value === null || value === undefined ? '' : String(value));
}

export function clear(node) {
  while (node && node.firstChild) node.removeChild(node.firstChild);
  return node;
}

export function mount(node, ...children) {
  clear(node);
  for (const child of children) if (child) node.append(child);
  return node;
}

export function on(node, type, fn, opts) {
  node.addEventListener(type, fn, opts);
  return () => node.removeEventListener(type, fn, opts);
}

/** 给一组同类节点做单选（role=radio）：翻 aria-checked，只有激活项进 Tab 序列。 */
export function setRadioGroup(group, activeIndex) {
  const items = Array.from(group.querySelectorAll('[role="radio"]'));
  items.forEach((item, i) => {
    const active = i === activeIndex;
    item.setAttribute('aria-checked', active ? 'true' : 'false');
    item.tabIndex = active || (activeIndex < 0 && i === 0) ? 0 : -1;
  });
}

/**
 * Toast：挂在 <body>，比任何页面块活得久（面板卸载后失败原因仍可见）。
 * 同一时刻只留一条，避免叠在一起。
 */
export function toast(message, kind = 'info') {
  document.querySelectorAll('.toast').forEach((n) => n.remove());
  const node = el('div', { class: 'toast', text: message, attrs: { role: 'status', 'data-kind': kind } });
  document.body.append(node);
  setTimeout(() => node.remove(), 4200);
  return node;
}
