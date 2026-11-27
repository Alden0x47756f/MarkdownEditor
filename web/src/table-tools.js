import './table-tools.css';

const icons = {
  resize: '<path d="M3 3h7v7H3zM14 3h7v7h-7zM3 14h7v7H3zM14 14h7v7h-7z"/>',
  left: '<path d="M3 5h18M3 10h12M3 15h18M3 20h10"/>',
  center: '<path d="M3 5h18M6 10h12M3 15h18M7 20h10"/>',
  right: '<path d="M3 5h18M9 10h12M3 15h18M11 20h10"/>',
  more: '<circle cx="12" cy="5" r="1"/><circle cx="12" cy="12" r="1"/><circle cx="12" cy="19" r="1"/>',
  deleteTable: '<path d="M3 6h18M9 6V3h6v3M5 6l1 15h12l1-15M10 10v7M14 10v7"/>',
};
const groups = [
  [['above', '上方插入行'], ['below', '下方插入行', 'Ctrl+Enter'], ['before', '左侧插入列'], ['after', '右侧插入列']],
  [['up', '上移该行', 'Alt+↑'], ['down', '下移该行', 'Alt+↓'], ['moveLeft', '左移该列', 'Alt+←'], ['moveRight', '右移该列', 'Alt+→']],
  [['deleteRow', '删除行'], ['deleteColumn', '删除列']],
  [['copy', '复制表格'], ['format', '格式化表格源码']],
  [['deleteTable', '删除表格']],
];

function button(id, label, toolbar) {
  const el = document.createElement('button');
  el.type = 'button';
  el.dataset.action = id;
  el.setAttribute('aria-label', label);
  if (toolbar) {
    el.title = label;
    if (id === 'more') el.append('更多操作');
    const icon = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    icon.setAttribute('viewBox', '0 0 24 24');
    icon.setAttribute('aria-hidden', 'true');
    icon.innerHTML = icons[id];
    el.append(icon);
  } else {
    el.setAttribute('role', 'menuitem');
    el.tabIndex = -1;
    el.textContent = label;
  }
  return el;
}

const cellSelector = 'tr[data-table-line] > :is(th,td)';

// One toolbar per editor, even when a document contains hundreds of tables.
export class TableTools {
  constructor(paper, allowed, run) {
    this.paper = paper;
    this.allowed = allowed;
    this.run = run;
    this.bar = document.createElement('div');
    this.bar.className = 'table-tools';
    this.bar.setAttribute('role', 'toolbar');
    this.bar.setAttribute('aria-label', '表格工具');
    this.menu = document.createElement('div');
    this.menu.className = 'table-actions';
    this.menu.setAttribute('role', 'menu');
    this.menu.setAttribute('aria-label', '表格操作');
    this.menu.hidden = true;
    for (const [id, label] of [['resize','调整表格大小'], ['left','左对齐'], ['center','居中对齐'], ['right','右对齐'],
      ['more','更多操作'], ['deleteTable','删除表格']]) this.bar.append(button(id, label, true));
    this.more = this.bar.querySelector('[data-action="more"]');
    this.more.setAttribute('aria-haspopup', 'menu');
    this.more.setAttribute('aria-expanded', 'false');
    for (const group of groups) {
      const section = document.createElement('div');
      section.setAttribute('role', 'group');
      for (const [id, label, shortcut] of group) {
        const el = button(id, label, false);
        if (shortcut) { const key = document.createElement('kbd'); key.textContent = shortcut; el.append(key); }
        section.append(el);
      }
      this.menu.append(section);
    }
    this.bar.append(this.menu);
    this.bar.addEventListener('click', e => {
      e.stopPropagation();
      const action = e.target.closest('button')?.dataset.action;
      if (action === 'more') this.toggleMenu(e.detail === 0);
      else if (action && this.cell) {
        const cell = this.cell;
        if (this.menu.contains(e.target)) this.more.focus({ preventScroll: true });
        this.closeMenu();
        this.run(action, cell);
      }
    });
    this.bar.addEventListener('keydown', e => this.barKey(e));
    // Focus is set by the rendered cell editor, or by tabbing to the table itself.
    paper.addEventListener('focusin', e => {
      if (this.bar.contains(e.target)) return;
      const cell = e.target.closest(cellSelector) ?? (e.target.contains(this.cell) ? this.cell : null) ??
        e.target.querySelector?.(':scope > .table-scroll > table > thead > tr > th');
      if (cell) this.show(cell);
      else this.clear();
    });
    paper.addEventListener('pointerover', e => {
      const cell = e.target.closest(cellSelector);
      const editing = document.activeElement?.closest(cellSelector);
      if (cell && this.menu.hidden && (!editing || editing.closest('table') !== cell.closest('table'))) this.show(cell);
    });
    paper.addEventListener('pointerout', e => {
      const shell = this.cell?.closest('.table-shell');
      if (shell && this.menu.hidden && !shell.contains(e.relatedTarget) && !shell.contains(document.activeElement)) this.clear();
    });
    document.addEventListener('pointerdown', e => {
      if (this.cell && !this.cell.closest('.table-shell').contains(e.target)) this.clear();
      else if (!this.menu.hidden && !this.bar.contains(e.target)) this.closeMenu();
    }, true);
    paper.addEventListener('focusout', () => queueMicrotask(() => {
      const shell = this.cell?.closest('.table-shell');
      if (shell && !shell.contains(document.activeElement) && !shell.matches(':hover')) this.clear();
    }));
    window.addEventListener('resize', () => { if (!this.menu.hidden) this.positionMenu(); });
    document.addEventListener('scroll', e => { if (!this.menu.hidden && !this.menu.contains(e.target)) this.positionMenu(); }, true);
  }

  clear() {
    this.closeMenu();
    this.cell?.classList.remove('table-target');
    this.cell = null;
    this.bar.remove();
  }

  show(cell) {
    const shell = cell.closest('.table-shell');
    if (!shell || !this.allowed(cell.closest('table'))) { this.clear(); return; }
    if (this.cell === cell) return;
    this.cell?.classList.remove('table-target');
    this.cell = cell;
    cell.classList.add('table-target');
    if (this.bar.parentElement !== shell) { this.closeMenu(); shell.prepend(this.bar); }
    const table = cell.closest('table'), row = cell.parentElement.rowIndex, col = cell.cellIndex;
    const rows = table.rows.length, cols = table.rows[0].cells.length;
    const align = cell.style.textAlign || 'left';
    for (const id of ['left','center','right'])
      this.bar.querySelector('[data-action="' + id + '"]').setAttribute('aria-pressed', String(align === id));
    for (const [id, unavailable] of Object.entries({ up: row === 0, down: row === rows - 1, moveLeft: col === 0,
      moveRight: col === cols - 1, deleteRow: rows === 1, deleteColumn: cols === 1 }))
      this.menu.querySelector('[data-action="' + id + '"]').disabled = unavailable;
    this.bar.setAttribute('aria-label', '表格工具，第 ' + (row + 1) + ' 行第 ' + (col + 1) + ' 列');
  }

  closeMenu() { this.menu.hidden = true; this.more.setAttribute('aria-expanded', 'false'); }
  toggleMenu(byKeyboard) {
    if (!this.menu.hidden) { this.closeMenu(); return; }
    this.menu.hidden = false;
    this.more.setAttribute('aria-expanded', 'true');
    this.positionMenu();
    if (byKeyboard) this.menu.querySelector('button:enabled').focus({ preventScroll: true });
  }

  positionMenu() {
    const b = this.more.getBoundingClientRect(), m = this.menu.getBoundingClientRect();
    this.menu.style.left = Math.max(4, Math.min(innerWidth - m.width - 4, b.right - m.width)) + 'px';
    this.menu.style.top = Math.max(4, Math.min(innerHeight - m.height - 4, b.bottom + 2)) + 'px';
  }

  barKey(e) {
    if (e.ctrlKey || e.metaKey || e.altKey) return;
    const inMenu = this.menu.contains(e.target);
    const buttons = [...(inMenu ? this.menu.querySelectorAll('button:enabled') : this.bar.querySelectorAll(':scope > button'))];
    const index = buttons.indexOf(e.target);
    if (e.key === 'Escape') {
      if (!this.menu.hidden) { this.closeMenu(); this.more.focus(); }
      else this.cell?.closest('.table-shell').focus();
    } else if (['ArrowRight','ArrowLeft','ArrowDown','ArrowUp','Home','End'].includes(e.key)) {
      const next = e.key === 'Home' ? 0 : e.key === 'End' ? buttons.length - 1 :
        (index + (['ArrowLeft','ArrowUp'].includes(e.key) ? -1 : 1) + buttons.length) % buttons.length;
      buttons[next]?.focus();
    } else { if (e.key === 'Tab') this.closeMenu(); e.stopPropagation(); return; }
    e.preventDefault();
    e.stopPropagation();
  }

  setDeleteKey(label) {
    const item = this.menu.querySelector('[data-action="deleteRow"]');
    item.querySelector('kbd')?.remove();
    if (label) {
      const key = document.createElement('kbd');
      key.textContent = label;
      item.append(key);
    }
  }

  focusedCell(selected) {
    return selected ?? (this.cell?.closest('.table-shell')?.contains(document.activeElement) ? this.cell : null);
  }

  shortcut(e, selected) {
    const cell = this.focusedCell(selected);
    if (!cell || !this.allowed(cell.closest('table'))) return false;
    if (e.altKey && !e.shiftKey && !e.ctrlKey && !e.metaKey && e.key === 'F10') {
      this.show(cell); this.bar.querySelector('button').focus(); return true;
    }
    const moves = { ArrowUp: 'up', ArrowDown: 'down', ArrowLeft: 'moveLeft', ArrowRight: 'moveRight' };
    const action = !e.shiftKey && !e.altKey && (e.ctrlKey || e.metaKey) && e.key === 'Enter' ? 'below' :
      e.altKey && !e.ctrlKey && !e.metaKey && !e.shiftKey ? moves[e.key] : null;
    if (!action) return false;
    this.run(action, cell);
    return true;
  }
}
