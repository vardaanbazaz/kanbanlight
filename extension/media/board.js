// Renders the state the extension host sends. Text goes in through textContent only, never as HTML.
// Every change is a message to the host, which validates it, applies it and sends the new state back.
(function () {
  const vscode = acquireVsCodeApi();
  const ACTIONS = [
    ['none', 'None'],
    ['start', 'Start work'],
    ['review', 'Review and commit'],
    ['merge', 'Merge into main'],
  ];
  const board = document.getElementById('board');
  const branchEl = document.getElementById('branch');
  const noticeEl = document.getElementById('notice');
  const dialog = document.getElementById('dialog');
  const rail = document.getElementById('rail');
  const railButtons = Array.from(rail.querySelectorAll('button'));
  const views = { overview: document.getElementById('overview'), board: document.getElementById('board-view'), branches: document.getElementById('branches'), activity: document.getElementById('activity'), settings: document.getElementById('settings') };
  const branchesBody = document.getElementById('branches-body');
  const activityBody = document.getElementById('activity-body');
  const overviewBody = document.getElementById('overview-body');
  const mergeEl = document.getElementById('merge');
  const mergeText = document.getElementById('merge-text');
  const reviewEl = document.getElementById('review');
  const reviewTitle = document.getElementById('review-title');
  const reviewInfo = document.getElementById('review-info');
  const reviewFiles = document.getElementById('review-files');
  const reviewForm = document.getElementById('review-form');
  const reviewMessage = document.getElementById('review-message');
  const ticks = new Map(); // Path -> ticked, only for boxes the user changed.
  let reviewCard = null; // Card id the ticks and the typed message belong to.
  let reviewShown = ''; // The file list on screen, so an unrelated refresh does not rebuild it.
  let committing = false;
  let waiting = false;
  let section = null; // Taken from the host on the first state only; the page owns it after that.
  let openMenu = null; // { menu, trigger } of the column menu that is open, if any.
  let refocus = null; // Column id whose menu button gets focus back after the next render.

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  function button(text, onClick, hint) {
    const b = el('button', '', text);
    b.type = 'button';
    if (hint) b.title = hint;
    b.addEventListener('click', (e) => {
      e.stopPropagation();
      onClick();
    });
    return b;
  }

  /** Returns false (the dialog stays open) while the host is still busy with an earlier change. */
  function send(msg) {
    if (waiting) return false;
    waiting = true;
    document.body.classList.add('busy');
    vscode.postMessage(msg);
  }

  /** fields: [{key, label, kind: 'input'|'area'|'select', max, value}]; actions: [[label, fn(values) -> false keeps it open]]. */
  function openDialog(heading, fields, actions) {
    dialog.replaceChildren(el('h3', '', heading));
    const inputs = {};
    for (const f of fields) {
      const label = el('label', '', f.label);
      const input = el(f.kind === 'area' ? 'textarea' : f.kind === 'select' ? 'select' : 'input');
      if (f.kind === 'select') for (const [v, t] of ACTIONS) input.append(Object.assign(el('option', '', t), { value: v }));
      else input.maxLength = f.max;
      input.value = f.value;
      label.append(input);
      dialog.append(label);
      inputs[f.key] = input;
    }
    const row = el('div', 'buttons');
    for (const [text, fn] of actions) {
      row.append(
        button(text, () => {
          const values = {};
          for (const k in inputs) values[k] = inputs[k].value;
          if (fn(values) !== false) dialog.close();
        }),
      );
    }
    row.append(button('Cancel', () => dialog.close()));
    dialog.append(row);
    dialog.showModal(); // Esc closes it (the dialog's own cancel).
  }

  /** Keeps the dialog open on a blank required field. */
  function filled(v) {
    return v.trim() !== '';
  }

  function cardDialog(card, columnId) {
    const fields = [
      { key: 'title', label: 'Title', kind: 'input', max: 200, value: card ? card.title : '' },
      { key: 'description', label: 'Description (optional)', kind: 'area', max: 20000, value: card ? card.description : '' },
    ];
    if (!card) {
      openDialog('New card', fields, [
        ['Add', (v) => filled(v.title) && send({ type: 'addCard', columnId, title: v.title, description: v.description })],
      ]);
      return;
    }
    openDialog('Card', fields, [
      ['Save', (v) => filled(v.title) && send({ type: 'editCard', cardId: card.id, title: v.title, description: v.description })],
      ['Delete…', () => send({ type: 'deleteCard', cardId: card.id })],
    ]);
  }

  function columnDialog(col) {
    const fields = [
      { key: 'name', label: 'Name', kind: 'input', max: 50, value: col ? col.name : '' },
      { key: 'action', label: 'When a card moves here', kind: 'select', value: col ? col.action : 'none' },
    ];
    const save = (v) =>
      filled(v.name) &&
      send(col ? { type: 'editColumn', columnId: col.id, name: v.name, action: v.action } : { type: 'addColumn', name: v.name, action: v.action });
    openDialog(col ? 'Column' : 'New column', fields, [[col ? 'Save' : 'Add', save]]);
  }

  /** Shows one section; `remember` asks the host to save it for this workspace. */
  function show(name, remember) {
    section = name;
    for (const k in views) views[k].hidden = k !== name;
    for (const b of railButtons) b.setAttribute('aria-current', b.dataset.section === name ? 'page' : 'false');
    if (remember) vscode.postMessage({ type: 'section', section: name }); // Not a board change, so not send().
  }

  function closeMenu(focusTrigger) {
    if (!openMenu) return;
    openMenu.menu.remove();
    openMenu.trigger.setAttribute('aria-expanded', 'false');
    if (focusTrigger) openMenu.trigger.focus();
    openMenu = null;
  }

  /** The ⋯ button holding a column's move, edit and delete actions, as a keyboard-operable menu. */
  function columnMenu(colData, i, count, wrap) {
    const id = colData.id;
    const items = [];
    if (i > 0) items.push(['Move left', () => send({ type: 'moveColumn', columnId: id, delta: -1 })]);
    if (i < count - 1) items.push(['Move right', () => send({ type: 'moveColumn', columnId: id, delta: 1 })]);
    items.push(['Edit…', () => columnDialog(colData)]);
    items.push(['Delete', () => send({ type: 'deleteColumn', columnId: id })]);
    const trigger = el('button', 'menu-button', '⋯');
    trigger.type = 'button';
    trigger.dataset.col = id;
    trigger.title = 'Column actions';
    trigger.setAttribute('aria-label', 'Actions for column ' + colData.name);
    trigger.setAttribute('aria-haspopup', 'menu');
    trigger.setAttribute('aria-expanded', 'false');
    trigger.addEventListener('click', (e) => {
      e.stopPropagation();
      const wasOpen = openMenu && openMenu.trigger === trigger;
      closeMenu(wasOpen);
      if (wasOpen) return;
      const menu = el('div', 'menu');
      menu.setAttribute('role', 'menu');
      for (const [label, fn] of items) {
        const b = el('button', '', label);
        b.type = 'button';
        b.tabIndex = -1;
        b.setAttribute('role', 'menuitem');
        b.addEventListener('click', (ev) => {
          ev.stopPropagation();
          closeMenu(true); // Focus goes back to the button, so a dialog returns it there too.
          refocus = id;
          if (fn() === false) refocus = null; // Host busy: nothing will render.
        });
        menu.append(b);
      }
      menu.addEventListener('keydown', (ev) => {
        const all = Array.from(menu.children);
        const at = all.indexOf(document.activeElement);
        const to = { ArrowDown: at + 1, ArrowUp: at - 1, Home: 0, End: all.length - 1 }[ev.key];
        if (to !== undefined) {
          ev.preventDefault();
          all[(to + all.length) % all.length].focus();
        } else if (ev.key === 'Escape') {
          ev.stopPropagation();
          closeMenu(true);
        } else if (ev.key === 'Tab') closeMenu(false);
      });
      wrap.append(menu);
      trigger.setAttribute('aria-expanded', 'true');
      openMenu = { menu, trigger };
      menu.firstChild.focus();
    });
    return trigger;
  }

  function renderOverview(state) {
    const o = state.overview;
    const parts = [];
    if (state.cards.length === 0) {
      const empty = el('div', 'empty');
      const open = button('Open Board', () => {
        show('board', true);
        railButtons[1].focus();
      });
      const start = state.columns.find((c) => c.action === 'start');
      const eg = start ? ', such as ' + start.name : '';
      empty.append(el('p', '', 'No cards yet. Add a card in Board, then drag it into a column that starts work' + eg + '.'), open);
      parts.push(empty);
    }
    const facts = el('dl', 'facts');
    facts.append(el('dt', '', 'Current branch'), el('dd', '', state.currentBranch === null ? state.noBranch : state.currentBranch));
    facts.append(el('dt', '', 'Card'), el('dd', '', o.currentCard === null ? 'No card owns this branch' : o.currentCard));
    parts.push(facts);
    const table = el('table', 'counts');
    const head = el('tr');
    head.append(el('th', '', 'Column'), el('th', 'num', 'Cards'));
    table.append(el('caption', '', 'Cards per column'), el('thead'), el('tbody'));
    table.tHead.append(head);
    for (const row of o.counts) {
      const tr = el('tr');
      tr.append(el('td', '', row.column), el('td', 'num', String(row.count)));
      table.tBodies[0].append(tr);
    }
    parts.push(table, el('h2', '', 'Recent activity'));
    if (o.recent.length === 0) parts.push(el('p', 'muted', 'Nothing recorded yet.'));
    else {
      const list = el('ol', 'events');
      for (const e of o.recent) {
        const li = el('li');
        li.append(el('span', '', e.text), el('span', 'when', e.when));
        list.append(li);
      }
      parts.push(list);
    }
    overviewBody.replaceChildren(...parts);
  }

  function renderBranches(state) {
    const data = state.branches;
    if (!data) {
      branchesBody.replaceChildren(el('p', 'muted', state.noBranch === null ? 'Loading…' : state.noBranch));
      return;
    }
    if (data.rows.length === 0) {
      branchesBody.replaceChildren(el('p', 'muted', 'No kl/ branches yet.'));
      return;
    }
    const list = el('ul', 'branches');
    for (const b of data.rows) {
      const li = el('li');
      const info = el('div');
      const counts = b.ahead === null ? 'No main or master branch' : b.ahead + ' ahead, ' + b.behind + ' behind ' + data.base + ' · ' + (b.ahead === 0 ? 'merged' : 'not merged');
      info.append(
        el('code', '', b.name),
        el('div', '', b.card === null ? 'no card' : b.card),
        el('div', 'muted', counts),
        el('div', 'muted', b.subject + ' · ' + b.when),
      );
      const actions = el('div', 'branch-actions');
      if (b.current) actions.append(el('span', 'here', 'Current branch'));
      else {
        const to = button('Switch', () => send({ type: 'switchBranch', branch: b.name }));
        to.setAttribute('aria-label', 'Switch to ' + b.name);
        actions.append(to);
        if (b.ahead === 0) {
          const onBase = state.currentBranch === data.base;
          const del = button(onBase ? 'Delete' : 'Switch to ' + data.base + ' to delete', () => send({ type: 'deleteBranch', branch: b.name }));
          del.disabled = !onBase;
          del.setAttribute('aria-label', del.textContent + ': ' + b.name);
          actions.append(del);
        }
      }
      li.append(info, actions);
      list.append(li);
    }
    branchesBody.replaceChildren(list);
  }

  function renderActivity(events) {
    if (events.length === 0) {
      activityBody.replaceChildren(el('p', 'muted', 'Nothing recorded yet.'));
      return;
    }
    const list = el('ol', 'events');
    for (const e of events) {
      const li = el('li');
      li.append(el('span', 'what', e.text));
      if (e.result) li.append(el('span', 'result ' + e.result, e.result));
      li.append(el('span', 'when', e.when));
      list.append(li);
    }
    activityBody.replaceChildren(list);
  }

  function renderMerge(m) {
    mergeEl.hidden = !m;
    if (!m) return;
    const n = m.conflicts;
    const what = n === 0 ? 'A merge is not finished yet' : 'Merge conflict in ' + n + (n === 1 ? ' file' : ' files');
    mergeText.textContent = what + (m.card === null ? '' : ': ' + m.card);
  }

  function renderReview(state) {
    const r = state.review;
    const committed = committing && !state.busy && !!state.notice && state.notice.kind === 'ok';
    if (!state.busy) committing = false;
    reviewEl.hidden = !r;
    if (!r) return;
    if (committed || r.cardId !== reviewCard) {
      reviewCard = r.cardId;
      reviewShown = '';
      reviewMessage.value = '';
      ticks.clear();
    }
    reviewTitle.textContent = 'Review: ' + r.title;
    const none = r.files.length === 0;
    const ahead = r.ahead === null ? '' : ' ' + r.branch + ' is ' + r.ahead + (r.ahead === 1 ? ' commit' : ' commits') + ' ahead of ' + r.base + '.';
    const more = r.total > r.files.length ? ' Showing the first ' + r.files.length + ' of ' + r.total + '.' : '';
    reviewInfo.textContent = none ? 'No changes to commit.' + ahead : 'Tick the files to commit to ' + r.branch + '.' + more;
    reviewForm.hidden = none;
    const shown = JSON.stringify(r.files);
    if (shown === reviewShown) return;
    reviewShown = shown;
    reviewFiles.replaceChildren(
      ...r.files.map((f) => {
        const li = el('li');
        const label = el('label');
        const box = el('input');
        box.type = 'checkbox';
        box.dataset.path = f.path;
        box.checked = ticks.has(f.path) ? ticks.get(f.path) : f.tracked;
        box.addEventListener('change', () => ticks.set(f.path, box.checked));
        label.append(box, el('span', '', f.path));
        const open = button(f.tracked ? 'Show changes' : 'Open new file', () => send({ type: 'openFile', path: f.path }));
        open.setAttribute('aria-label', open.textContent + ': ' + f.path);
        li.append(label, open);
        return li;
      }),
    );
  }

  function render(state) {
    waiting = state.busy;
    document.body.classList.toggle('busy', waiting);
    if (section === null) show(state.section, false);
    renderOverview(state);
    renderBranches(state);
    renderActivity(state.activity);
    renderMerge(state.merge);
    renderReview(state);
    openMenu = null; // The board is rebuilt below, menu and all.
    branchEl.textContent = state.currentBranch === null ? state.noBranch : 'On branch: ' + state.currentBranch;
    noticeEl.hidden = !state.notice;
    if (state.notice) {
      noticeEl.textContent = state.notice.text;
      noticeEl.className = state.notice.kind;
    }
    board.replaceChildren();
    state.columns.forEach((colData, i) => {
      const id = colData.id;
      const col = el('section', 'column');
      const head = el('div', 'column-head');
      const tools = el('div', 'tools');
      tools.append(columnMenu(colData, i, state.columns.length, tools));
      head.append(el('h2', '', colData.name), tools);
      col.append(head, el('p', 'action', colData.actionText));
      for (const card of state.cards.filter((c) => c.columnId === id)) {
        const active = card.branch !== null && card.branch === state.currentBranch;
        const c = el('article', active ? 'card active' : 'card');
        c.draggable = true;
        c.tabIndex = 0;
        c.append(el('div', 'title', card.title), el('code', 'branch', card.branch || 'No branch yet'));
        if (active) c.append(el('div', 'here', 'Current branch'));
        c.addEventListener('dragstart', (e) => e.dataTransfer.setData('text/plain', card.id));
        c.addEventListener('click', () => cardDialog(card));
        c.addEventListener('keydown', (e) => {
          if (e.key === 'Enter') cardDialog(card);
        });
        col.append(c);
      }
      col.append(button('Add card', () => cardDialog(null, id)));
      col.addEventListener('dragover', (e) => {
        if (!waiting) e.preventDefault();
      });
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        const cardId = e.dataTransfer.getData('text/plain');
        if (cardId) send({ type: 'move', cardId: cardId, columnId: id });
      });
      board.append(col);
    });
    if (refocus !== null) {
      const t = board.querySelector('[data-col="' + refocus + '"]'); // Ids are [a-z0-9] only.
      if (t) t.focus();
      refocus = null;
    }
  }

  rail.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) show(b.dataset.section, true);
  });
  rail.addEventListener('keydown', (e) => {
    const at = railButtons.indexOf(document.activeElement);
    if (at < 0 || (e.key !== 'ArrowDown' && e.key !== 'ArrowUp')) return;
    e.preventDefault();
    railButtons[(at + (e.key === 'ArrowDown' ? 1 : -1) + railButtons.length) % railButtons.length].focus();
  });
  document.getElementById('merge-finish').addEventListener('click', () => send({ type: 'finishMerge' }));
  document.getElementById('merge-abort').addEventListener('click', () => send({ type: 'abortMerge' }));
  for (const [id, type] of [['export-board', 'exportBoard'], ['import-board', 'importBoard'], ['delete-all', 'deleteAll']]) {
    document.getElementById(id).addEventListener('click', () => send({ type }));
  }
  reviewForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!filled(reviewMessage.value)) return reviewMessage.focus();
    const paths = Array.from(reviewFiles.querySelectorAll('input:checked')).map((b) => b.dataset.path);
    if (send({ type: 'commit', cardId: reviewCard, paths, message: reviewMessage.value }) !== false) committing = true;
  });
  document.addEventListener('click', () => closeMenu(false));
  dialog.addEventListener('close', () => {
    if (!waiting) refocus = null; // Cancelled: no render follows. Save sets waiting first.
  });

  document.getElementById('add-column').addEventListener('click', () => columnDialog(null));
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' && dialog.open) dialog.close();
  });
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') render(e.data);
  });
  vscode.postMessage({ type: 'ready' });
})();
