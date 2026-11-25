/* icons.js — 全项目唯一图标来源（SPEC §2.4）。
   规格：viewBox 0 0 24 24、fill none、stroke currentColor、stroke-width 1.5、
   stroke-linecap round、不写 width/height（尺寸由外层 .ico / .ico-20 控制）。
   几何参考 RemixIcon（MIT，见 icons.LICENSE），6 个 key 为闭集：
     check          勾，判断题选中
     close          叉，只表示关闭（弹层关闭按钮）
     error-warning  感叹号三角/圆，只表示错误
     chevron-down   折叠箭头（select 与「查看更多」）
     restart        需重启标记
     dot            实心状态点，行首状态信号（非图表数据点，图表用 <circle>）
   关闭只用 close、错误只用 error-warning、折叠只用 chevron-down；
   任何旧别名均已禁止（见 SPEC §2.4 门禁⑥），不要再引入同字形的第二个名字。
   不许引入第三方图标库、不许 emoji、不许 background-image。 */

const A = 'viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5"'
  + ' stroke-linecap="round" stroke-linejoin="round"';

export const ICONS = {
  check: `<svg ${A}><path d="M5 12.5 10 17.5 19 7"/></svg>`,
  close: `<svg ${A}><path d="M6 6 18 18"/><path d="M18 6 6 18"/></svg>`,
  'chevron-down': `<svg ${A}><path d="M6 9.5 12 15.5 18 9.5"/></svg>`,
  dot: `<svg viewBox="0 0 24 24" fill="currentColor" stroke="none"><circle cx="12" cy="12" r="2.5"/></svg>`,
  'error-warning': `<svg ${A}><circle cx="12" cy="12" r="9"/><path d="M12 7.5v5.5"/><path d="M12 16.5h.01"/></svg>`,
  restart: `<svg ${A}><path d="M20 12a8 8 0 1 1-2.34-5.66"/><path d="M20 4.5v5h-5"/></svg>`,
};

/** 生成一个图标元素。装饰性图标对读屏隐藏；语义图标由调用方补 aria-label。 */
export function icon(name, size = 16) {
  const span = document.createElement('span');
  span.className = size === 20 ? 'ico ico-20' : 'ico';
  span.setAttribute('aria-hidden', 'true');
  // 只写入本文件内的静态字面量，不接受任何外部字符串。
  const svg = ICONS[name];
  if (!svg) {
    // 拼错不许静默降级：降级成圆点会让人以为"这里本来就是个点"，永远查不出来。
    console.warn('[icons] 未知图标名：' + name);
    return span;
  }
  span.innerHTML = svg;
  return span;
}
