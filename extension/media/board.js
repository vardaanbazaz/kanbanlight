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
  const dialog = document.getElementById('dialog');
  const titleEl = document.getElementById('title');
  const pages = document.getElementById('pages');
  const pageButtons = Array.from(pages.querySelectorAll('button'));
  const boardTools = document.getElementById('board-tools');
  const views = { board: document.getElementById('board-view'), overview: document.getElementById('overview'), settings: document.getElementById('settings') };
  const toasts = { ok: document.getElementById('toast-ok'), error: document.getElementById('toast-error') };
  const TOAST_MS = 6000;
  const overviewBody = document.getElementById('overview-body');
  const mergeEl = document.getElementById('merge');
  const mergeText = document.getElementById('merge-text');
  const reviewEl = document.getElementById('review');
  const reviewTitle = document.getElementById('review-title');
  const reviewInfo = document.getElementById('review-info');
  const reviewFiles = document.getElementById('review-files');
  const reviewClose = document.getElementById('review-close');
  const reviewForm = document.getElementById('review-form');
  const reviewMessage = document.getElementById('review-message');
  const pushButton = document.getElementById('review-push');
  const pushWhy = document.getElementById('review-push-why');
  const prButton = document.getElementById('review-pr');
  const prWhy = document.getElementById('review-pr-why');
  const stepsEl = document.getElementById('steps');
  const reviewOpen = document.getElementById('review-open');
  const popovers = {
    filter: { toggle: document.getElementById('filter-toggle'), panel: document.getElementById('filters') },
    help: { toggle: document.getElementById('help-toggle'), panel: document.getElementById('help') },
  };
  const sampleEl = document.getElementById('sample');
  // One path per column action, drawn on a 16 by 16 grid.
  const ICONS = {
    none: 'M3 8h10',
    start: 'M5 5v6M5 3a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M11 3a1 1 0 1 0 0 2a1 1 0 1 0 0-2M11 5c0 3-6 2-6 5',
    review: 'M3 8l3 3l7-7',
    merge: 'M5 5v6M5 3a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 11a1 1 0 1 0 0 2a1 1 0 1 0 0-2M5 5c0 3 2 4 5 4M11 8a1 1 0 1 0 0 2a1 1 0 1 0 0-2',
  };
  let dragging = null; // The card being dragged, for the drop hints.
  const COLORS = ['red', 'orange', 'yellow', 'green', 'teal', 'blue', 'purple', 'grey'];
  const labelsBody = document.getElementById('labels-body');
  const filters = { text: document.getElementById('filter-text'), label: document.getElementById('filter-label'), due: document.getElementById('filter-due'), branch: document.getElementById('filter-branch') };
  const filterCount = document.getElementById('filter-count');
  let last = null; // The latest state, so a filter change can redraw without asking the host.
  let picker = null; // The label picker of the open card dialog.
  const ticks = new Map(); // Path -> ticked, only for boxes the user changed.
  let reviewCard = null; // Card id the ticks and the typed message belong to.
  let reviewShown = ''; // The file list on screen, so an unrelated refresh does not rebuild it.
  let waiting = false;
  let section = null; // The page shown. The host's stored one decides on the first state; the page owns it after that.
  let openMenu = null; // { menu, trigger } of the column menu that is open, if any.
  let openerKey; // What opened the dialog, by its data-key: the board may be redrawn while the dialog is open.
  let moving = null; // Card id just dropped on a review column: its Review drawer takes the focus.
  let reviewOpener = null; // Card id that opened the drawer, for the focus once it closes.
  let toastKey = ''; // The notice last looked at, so an unrelated refresh does not touch its toast.
  let toastTimer = 0;
  // Kept by VS Code while another tab hides the page: filters, page, the card whose Review was closed, the notice dismissed,
  // and for the card in review the message typed and the boxes changed (`sent`: the notice id its commit will have).
  const kept = readKept(vscode.getState());

  function el(tag, cls, text) {
    const e = document.createElement(tag);
    if (cls) e.className = cls;
    if (text !== undefined) e.textContent = text;
    return e;
  }

  /** The kept state, with anything of the wrong type left out. The label id is checked once the labels are known. */
  function readKept(raw) {
    const o = raw && typeof raw === 'object' ? raw : {};
    const f = o.filters && typeof o.filters === 'object' ? o.filters : {};
    const id = (v) => (typeof v === 'string' && /^[a-z0-9]{1,16}$/.test(v) ? v : '');
    const option = (select, v) => (Array.from(select.options).some((x) => x.value === v) ? v : '');
    return {
      filters: { text: typeof f.text === 'string' ? f.text.slice(0, 200) : '', label: id(f.label), due: option(filters.due, f.due), branch: option(filters.branch, f.branch) },
      page: typeof o.page === 'string' && Object.hasOwn(views, o.page) ? o.page : null,
      closedReview: id(o.closedReview) || null,
      seen: Number.isSafeInteger(o.seen) ? o.seen : null,
      draft: readDraft(o.draft, id),
    };
  }

  /** Only the shape: renderReview checks the card and the paths against the first state. */
  function readDraft(d, id) {
    if (!d || !id(d.card) || typeof d.message !== 'string' || d.message.length > reviewMessage.maxLength || !Array.isArray(d.ticks)) return null;
    const ticks = d.ticks.filter((t) => Array.isArray(t) && typeof t[0] === 'string' && typeof t[1] === 'boolean');
    return { card: d.card, message: d.message, ticks, sent: Number.isSafeInteger(d.sent) ? d.sent : null };
  }

  function keepDraft(sent) {
    kept.draft = { card: reviewCard, message: reviewMessage.value, ticks: Array.from(ticks), sent };
    vscode.setState(kept);
  }

  /** After an edit. A commit that is still running stays marked as sent. */
  const draftChanged = () => keepDraft(kept.draft && kept.draft.sent);

  function keep() {
    for (const k in filters) kept.filters[k] = filters[k].value;
    vscode.setState(kept);
  }

  /** Focuses the redrawn control with this data-key. False when it is gone. */
  function focusKey(key) {
    const e = key && board.querySelector('[data-key="' + key + '"]'); // Keys are made here, from ids that are [a-z0-9] only.
    if (e) e.focus();
    return !!e;
  }

  /** The icon of a column action. The words beside it say the same, so it is hidden from screen readers. */
  function icon(action) {
    const svg = document.createElementNS('http://www.w3.org/2000/svg', 'svg');
    svg.setAttribute('viewBox', '0 0 16 16');
    svg.setAttribute('class', 'icon ' + action);
    svg.setAttribute('aria-hidden', 'true');
    const path = document.createElementNS('http://www.w3.org/2000/svg', 'path');
    path.setAttribute('d', ICONS[action]);
    svg.append(path);
    return svg;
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

  /** fields: [{key, label, kind: 'input'|'area'|'select'|'date', max, value}]; actions: [[label, fn(values) -> false keeps it open]]. */
  function openDialog(heading, fields, actions, extra) {
    picker = null;
    openerKey = document.activeElement.dataset.key;
    dialog.replaceChildren(el('h3', '', heading));
    const inputs = {};
    for (const f of fields) {
      const label = el('label', '', f.label);
      const input = el(f.kind === 'area' ? 'textarea' : f.kind === 'select' ? 'select' : 'input');
      if (f.kind === 'select') for (const [v, t] of ACTIONS) input.append(Object.assign(el('option', '', t), { value: v }));
      else if (f.kind === 'date') input.type = 'date';
      else input.maxLength = f.max;
      input.value = f.value;
      label.append(input);
      dialog.append(label);
      inputs[f.key] = input;
    }
    if (extra) dialog.append(extra);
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
    row.firstChild.classList.add('primary');
    row.append(button('Cancel', () => dialog.close()));
    dialog.append(row);
    dialog.showModal(); // Esc closes it (the dialog's own cancel).
  }

  /** Keeps the dialog open on a blank required field. */
  function filled(v) {
    return v.trim() !== '';
  }

  /** "PR #12" for a pull request link. */
  function prName(url) {
    return 'PR #' + url.slice(url.lastIndexOf('/') + 1);
  }

  function chip(label) {
    return el('span', 'chip ' + label.color, label.name);
  }

  /** Ticks for the board's labels, and a small form that makes a new one. */
  function labelPicker(chosen) {
    const box = el('fieldset', 'labels');
    const list = el('div', 'label-list');
    const name = el('input');
    name.maxLength = 20;
    name.setAttribute('aria-label', 'New label name');
    name.placeholder = 'New label';
    const colorSelect = el('select');
    colorSelect.setAttribute('aria-label', 'New label colour');
    for (const c of COLORS) colorSelect.append(Object.assign(el('option', '', c), { value: c }));
    const error = el('p', 'error');
    error.setAttribute('role', 'alert');
    const selected = new Set(chosen);
    const limit = () => {
      for (const b of list.querySelectorAll('input')) b.disabled = !b.checked && selected.size >= 5;
    };
    const p = {
      pending: null,
      value: () => Array.from(selected),
      update(labels) {
        list.replaceChildren(
          ...labels.map((l) => {
            const row = el('label');
            const tick = el('input');
            tick.type = 'checkbox';
            tick.value = l.id;
            tick.checked = selected.has(l.id);
            tick.addEventListener('change', () => {
              if (tick.checked) selected.add(l.id);
              else selected.delete(l.id);
              limit();
            });
            row.append(tick, chip(l));
            return row;
          }),
        );
        limit();
      },
      /** After the host answered an Add: tick the new label, or say why there is none. */
      answer(state) {
        const made = state.labels.find((l) => l.name.toLowerCase() === p.pending.toLowerCase() && !p.before.has(l.id));
        p.pending = null;
        if (made) {
          if (selected.size < 5) selected.add(made.id);
          name.value = '';
        }
        error.textContent = !made && state.notice ? state.notice.text : '';
      },
    };
    const add = button('Add label', () => {
      if (!filled(name.value)) return name.focus();
      const before = new Set((last ? last.labels : []).map((l) => l.id));
      if (send({ type: 'addLabel', name: name.value, color: colorSelect.value }) === false) return;
      p.pending = name.value.trim();
      p.before = before;
    });
    const form = el('div', 'new-label');
    form.append(name, colorSelect, add);
    box.append(el('legend', '', 'Labels (at most 5)'), list, form, error);
    p.node = box;
    p.update(last ? last.labels : []);
    return p;
  }

  function cardDialog(card, columnId) {
    const fields = [
      { key: 'title', label: 'Title', kind: 'input', max: 200, value: card ? card.title : '' },
      { key: 'description', label: 'Description (optional)', kind: 'area', max: 20000, value: card ? card.description : '' },
      { key: 'due', label: 'Due date (optional)', kind: 'date', value: card && card.due ? card.due : '' },
    ];
    const p = labelPicker(card ? card.labels : []);
    if (card && card.pr) {
      // The dialog stays open, so nothing typed in it is lost.
      const unlink = button('Remove PR link', () => {
        if (send({ type: 'removePr', cardId: card.id }) === false) return;
        unlink.remove();
        dialog.querySelector('input').focus();
      }, card.pr);
      unlink.classList.add('unlink');
      p.node.append(unlink);
    }
    const values = (v) => ({ title: v.title, description: v.description, labels: p.value(), due: v.due || null });
    if (!card) {
      openDialog('New card', fields, [['Add', (v) => filled(v.title) && send({ type: 'addCard', columnId, ...values(v) })]], p.node);
    } else {
      openDialog(
        'Card',
        fields,
        [
          ['Save', (v) => filled(v.title) && send({ type: 'editCard', cardId: card.id, ...values(v) })],
          ['Delete…', () => send({ type: 'deleteCard', cardId: card.id })],
        ],
        p.node,
      );
    }
    picker = p;
  }

  /** The Settings page's label list. */
  function renderLabels(labels) {
    if (labels.length === 0) {
      labelsBody.replaceChildren(el('p', 'muted', 'No labels yet. Make one in a card.'));
      return;
    }
    const list = el('ul', 'label-rows');
    for (const l of labels) {
      const li = el('li');
      const del = button('Delete', () => send({ type: 'deleteLabel', labelId: l.id }));
      del.setAttribute('aria-label', 'Delete label ' + l.name);
      li.append(chip(l), del);
      list.append(li);
    }
    labelsBody.replaceChildren(list);
  }

  function renderLabelFilter(labels, chosen) {
    filters.label.replaceChildren(
      Object.assign(el('option', '', 'Any label'), { value: '' }),
      ...labels.map((l) => Object.assign(el('option', '', l.name), { value: l.id })),
    );
    filters.label.value = labels.some((l) => l.id === chosen) ? chosen : '';
  }

  function matches(card) {
    const text = filters.text.value.trim().toLowerCase();
    if (text && ![card.title, card.description, card.branch || ''].some((v) => v.toLowerCase().includes(text))) return false;
    if (filters.label.value && !card.labels.includes(filters.label.value)) return false;
    if (filters.due.value === 'overdue' && !card.overdue) return false;
    if (filters.due.value === 'week' && !card.thisWeek) return false;
    return !filters.branch.value || card.branchState === filters.branch.value;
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
    for (const b of pageButtons) {
      b.setAttribute('aria-current', b.dataset.section === name ? 'page' : 'false');
      if (b.dataset.section === name) titleEl.textContent = b.textContent;
    }
    boardTools.hidden = name !== 'board';
    kept.page = name;
    vscode.setState(kept);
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
    trigger.dataset.key = 'menu-' + id;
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
          fn();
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

  /** What dropping `card` on a column would do. */
  function dropHint(card, col, base) {
    if (col.action === 'start') return card.startBranch === null ? col.actionText : 'Drop to start ' + card.startBranch;
    if (col.action === 'review') return 'Drop to review changes';
    if (col.action === 'merge') return card.pr ? 'Drop to check the pull request' : 'Drop to merge into ' + (base || 'main');
    return 'No Git action';
  }

  function setPopover(name, open) {
    popovers[name].panel.hidden = !open;
    popovers[name].toggle.setAttribute('aria-expanded', String(open));
  }

  /** Closes a popover for the user, who has then seen the help and is not shown it again unasked. */
  function closePopover(name) {
    if (popovers[name].panel.hidden) return;
    setPopover(name, false);
    if (name === 'help' && last && !last.stepsCollapsed) vscode.postMessage({ type: 'steps', collapsed: true }); // Not a board change, so not send().
  }

  /** The help opens by itself once, while the steps are new and sample cards are there; the first merge closes it. */
  function renderSteps(state) {
    const samples = state.cards.some((c) => c.sample);
    if (!last && !state.stepsCollapsed && samples) setPopover('help', true);
    if (last && !last.stepsCollapsed && state.stepsCollapsed) setPopover('help', false);
    popovers.help.toggle.textContent = state.stepsCollapsed ? '?' : 'How it works';
    stepsEl.replaceChildren(
      ...[['start', 'In Progress', 'branch'], ['review', 'Review', 'commit'], ['merge', 'Done', 'merge']].map(([action, name, result], i) => {
        const col = state.columns.find((c) => c.action === action);
        const li = el('li');
        li.append(icon(action), el('span', '', i + 1 + ' ' + (col ? col.name : name) + ' = ' + result));
        return li;
      }),
    );
    sampleEl.hidden = !samples;
  }

  /** Overview: every card branch against the default branch, the stale ones, and the cards with a pull request link. */
  function overviewLists(state) {
    const parts = [];
    const add = (heading, items, none) => {
      parts.push(el('h2', '', heading));
      if (items.length === 0) return parts.push(el('p', 'muted', none));
      const list = el('ul', 'events');
      for (const [text, end] of items) {
        const li = el('li');
        li.append(el('span', 'what', text), typeof end === 'string' ? el('span', 'when', end) : end);
        list.append(li);
      }
      parts.push(list);
    };
    const data = state.branches;
    const rows = data ? data.rows : [];
    const missing = data ? null : state.noBranch === null ? 'Loading…' : state.noBranch;
    add('Branches', rows.map((b) => [b.name, compared(b, data.base)]), missing || 'No kl/ branches yet.');
    add('Stale branches', rows.filter((b) => b.stale).map((b) => [b.name, 'last commit ' + b.when]), missing || 'None. A branch is stale when it is not merged and its last commit is older than 14 days.');
    const linked = state.cards.filter((c) => c.pr);
    add('Cards with a PR link', linked.map((c) => [c.title, button('PR link #' + c.pr.slice(c.pr.lastIndexOf('/') + 1), () => send({ type: 'openPr', cardId: c.id }), c.pr)]), 'None.');
    return parts;
  }

  function compared(b, base) {
    return b.ahead === null ? 'No main or master branch' : b.ahead + ' ahead, ' + b.behind + ' behind ' + base + ' · ' + (b.ahead === 0 ? 'merged' : 'not merged');
  }

  function renderOverview(state) {
    const o = state.overview;
    const parts = [];
    const samples = state.cards.some((c) => c.sample);
    if (state.cards.length === 0 || samples) {
      const empty = el('div', 'empty');
      const open = button('Open Board', () => {
        show('board', true);
        pageButtons[0].focus();
      });
      const start = state.columns.find((c) => c.action === 'start');
      const eg = start ? ', such as ' + start.name : '';
      empty.append(el('p', '', samples ? 'Sample cards are waiting in Board. Each title says what to do.' : 'No cards yet. Add a card in Board, then drag it into a column that starts work' + eg + '.'), open);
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
    parts.push(table, ...overviewLists(state), el('h2', '', 'Recent activity'));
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

  function renderMerge(m) {
    mergeEl.hidden = !m;
    if (!m) return;
    const n = m.conflicts;
    const what = n === 0 ? 'A merge is not finished yet' : 'Merge conflict in ' + n + (n === 1 ? ' file' : ' files');
    mergeText.textContent = what + (m.card === null ? '' : ': ' + m.card);
  }

  function hideToast() {
    clearTimeout(toastTimer);
    for (const t of Object.values(toasts)) t.replaceChildren();
  }

  /** An ok toast without a button of its own hides after a while. Errors stay: they often say what to do next. */
  function renderToast(state) {
    const n = state.notice;
    const key = JSON.stringify([state.noticeId, n]);
    if (key === toastKey) return;
    toastKey = key;
    hideToast();
    if (!n || kept.seen === state.noticeId) return;
    const dismiss = () => {
      const inside = toasts[n.kind].contains(document.activeElement);
      hideToast();
      kept.seen = state.noticeId;
      vscode.setState(kept);
      if (inside) pageButtons.find((b) => b.dataset.section === section).focus();
    };
    const box = el('div', 'toast-box ' + n.kind);
    box.append(el('span', 'toast-text', n.text));
    if (n.openPr) box.append(button('Open PR page', () => send({ type: 'openPr', cardId: n.openPr })));
    box.append(button('Dismiss', dismiss));
    toasts[n.kind].append(box);
    if (n.kind !== 'ok' || n.openPr) return;
    const on = { hover: false, focus: false };
    const wait = () => {
      clearTimeout(toastTimer);
      if (!on.hover && !on.focus) toastTimer = setTimeout(dismiss, TOAST_MS);
    };
    for (const [event, what, value] of [['mouseenter', 'hover', true], ['mouseleave', 'hover', false], ['focusin', 'focus', true], ['focusout', 'focus', false]]) {
      box.addEventListener(event, () => {
        on[what] = value;
        wait();
      });
    }
    wait();
  }

  /** Shows the drawer, or the button that brings it back once it was closed for this card. */
  function showReview(r) {
    const open = !!r && kept.closedReview !== r.cardId;
    reviewEl.hidden = !open;
    reviewOpen.hidden = !r || open;
  }

  function focusReview() {
    (reviewForm.hidden ? reviewClose : reviewMessage).focus();
  }

  function closeReview() {
    kept.closedReview = last.review.cardId;
    vscode.setState(kept);
    showReview(last.review);
    if (!focusKey(reviewOpener && 'card-' + reviewOpener)) reviewOpen.focus();
    reviewOpener = null;
  }

  /** Forgets the typed message and the ticks once they are committed, or their card is no longer in review. */
  function checkDraft(state) {
    const d = kept.draft;
    if (!d) return;
    const answered = d.sent !== null && !state.busy && state.noticeId >= d.sent;
    const committed = answered && state.noticeId === d.sent && !!state.notice && state.notice.kind === 'ok';
    // With another branch checked out, or during a merge, there is no Review, but the card can still be in review.
    const inReview = () => state.cards.some((c) => c.id === d.card && state.columns.some((x) => x.id === c.columnId && x.action === 'review'));
    if (committed || (state.review ? state.review.cardId !== d.card : !inReview())) {
      kept.draft = null;
      reviewCard = null; // So the next Review starts empty.
    } else if (answered) d.sent = null;
    else return;
    vscode.setState(kept);
  }

  function renderReview(state) {
    const r = state.review;
    checkDraft(state);
    showReview(r);
    if (!r) return;
    if (r.cardId !== reviewCard) {
      reviewCard = r.cardId;
      reviewShown = '';
      const d = kept.draft;
      reviewMessage.value = d ? d.message : '';
      ticks.clear();
      for (const [path, on] of d ? d.ticks : []) if (r.files.some((f) => f.path === path)) ticks.set(path, on);
    }
    reviewTitle.textContent = 'Review: ' + r.title;
    const none = r.files.length === 0;
    const ahead = r.ahead === null ? '' : ' ' + r.branch + ' is ' + r.ahead + (r.ahead === 1 ? ' commit' : ' commits') + ' ahead of ' + r.base + '.';
    const more = r.total > r.files.length ? ' Showing the first ' + r.files.length + ' of ' + r.total + '.' : '';
    reviewInfo.textContent = none ? 'No changes to commit.' + ahead : 'Tick the files to commit to ' + r.branch + '.' + more;
    reviewForm.hidden = none;
    pushButton.disabled = r.github.push !== null;
    pushWhy.textContent = r.github.push || '';
    prButton.disabled = r.github.pr !== null;
    prButton.textContent = r.github.link ? prName(r.github.link) : 'Open PR…';
    prButton.dataset.linked = r.github.link ? 'yes' : '';
    prWhy.textContent = r.github.pr || '';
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
        box.addEventListener('change', () => {
          ticks.set(f.path, box.checked);
          draftChanged();
        });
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
    if (!last) {
      if (section !== state.section) show(state.section, false);
      for (const k of ['text', 'due', 'branch']) filters[k].value = kept.filters[k];
    }
    renderOverview(state);
    renderMerge(state.merge);
    renderReview(state);
    renderSteps(state); // Before `last` changes: it looks at what the state was.
    renderLabelFilter(state.labels, last ? filters.label.value : kept.filters.label);
    last = state;
    if (picker) {
      if (picker.pending !== null && !state.busy) picker.answer(state);
      picker.update(state.labels);
    }
    renderLabels(state.labels);
    branchEl.textContent = state.currentBranch === null ? state.noBranch : 'On branch: ' + state.currentBranch;
    renderToast(state);
    renderBoard(state);
    if (moving !== null && !state.busy) {
      if (state.review && state.review.cardId === moving && !reviewEl.hidden) {
        reviewOpener = moving;
        focusReview();
      }
      moving = null;
    }
  }

  function renderBoard(state) {
    openMenu = null; // The board is rebuilt below, menu and all. The focus and the scroll positions are put back.
    const focused = board.contains(document.activeElement) ? document.activeElement.dataset.key : '';
    const left = board.scrollLeft;
    const tops = new Map(Array.from(board.querySelectorAll('.cards')).map((l) => [l.dataset.list, l.scrollTop]));
    const active = Object.values(filters).filter((f) => f.value.trim() !== '').length;
    popovers.filter.toggle.textContent = active ? 'Filter (' + active + ')' : 'Filter';
    filterCount.textContent = 'Showing ' + state.cards.filter(matches).length + ' of ' + state.cards.length;
    board.replaceChildren();
    state.columns.forEach((colData, i) => {
      const id = colData.id;
      const col = el('section', 'column');
      const head = el('div', 'column-head');
      const tools = el('div', 'tools');
      tools.append(columnMenu(colData, i, state.columns.length, tools));
      const all = state.cards.filter((c) => c.columnId === id);
      const visible = all.filter(matches);
      const what = el('span', 'action');
      what.title = colData.actionText;
      what.setAttribute('role', 'img');
      what.setAttribute('aria-label', colData.actionText);
      what.append(icon(colData.action));
      head.append(what, el('h2', '', colData.name), el('span', 'count', visible.length === all.length ? String(all.length) : visible.length + ' of ' + all.length), tools);
      const hintLine = el('p', 'hint');
      hintLine.hidden = true;
      const hint = (on) => {
        col.classList.toggle('drop', on);
        hintLine.hidden = !on;
        hintLine.textContent = on ? dropHint(dragging, colData, state.base) : '';
      };
      const list = el('div', 'cards');
      list.dataset.list = id;
      list.append(...visible.map((card) => cardNode(card, state, colData.action)));
      const add = button('Add card', () => cardDialog(null, id));
      add.classList.add('add-card');
      add.dataset.key = 'add-' + id;
      col.append(head, hintLine, list, add);
      col.addEventListener('dragover', (e) => {
        if (waiting) return;
        e.preventDefault();
        if (dragging && dragging.columnId !== id) hint(true);
      });
      col.addEventListener('dragleave', (e) => {
        if (!col.contains(e.relatedTarget)) hint(false);
      });
      col.addEventListener('drop', (e) => {
        e.preventDefault();
        hint(false);
        const cardId = e.dataTransfer.getData('text/plain');
        if (cardId && send({ type: 'move', cardId: cardId, columnId: id }) !== false && colData.action === 'review') moving = cardId;
      });
      board.append(col);
      list.scrollTop = tops.get(id) || 0;
    });
    board.scrollLeft = left;
    focusKey(focused);
  }

  function cardNode(card, state, action) {
    const active = card.branch !== null && card.branch === state.currentBranch;
    const c = el('article', active ? 'card active' : 'card');
    c.draggable = true;
    c.tabIndex = 0;
    c.dataset.key = 'card-' + card.id;
    const chips = el('div', 'chips');
    if (active) chips.append(el('span', 'here', 'Current branch'));
    if (card.branch || action !== 'none') chips.append(el('span', 'branch', card.branch || 'No branch yet'));
    chips.append(...state.labels.filter((l) => card.labels.includes(l.id)).map(chip));
    if (card.due) chips.append(el('span', card.overdue ? 'due overdue' : 'due', (card.overdue ? 'Overdue · due ' : 'Due ') + card.due));
    if (card.pr) {
      const pr = button(prName(card.pr), () => send({ type: 'openPr', cardId: card.id }), card.pr);
      pr.classList.add('pr');
      pr.dataset.key = 'pr-' + card.id;
      chips.append(pr);
    }
    c.append(el('div', 'title', card.title), chips);
    c.addEventListener('dragstart', (e) => {
      e.dataTransfer.setData('text/plain', card.id);
      dragging = card;
    });
    c.addEventListener('dragend', () => (dragging = null));
    c.addEventListener('click', () => cardDialog(card));
    c.addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && e.target === c) cardDialog(card); // Not for a button inside the card.
    });
    return c;
  }

  pages.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) show(b.dataset.section, true);
  });
  for (const [name, other] of [['filter', 'help'], ['help', 'filter']]) {
    popovers[name].toggle.addEventListener('click', () => {
      if (!popovers[name].panel.hidden) return closePopover(name);
      closePopover(other); // They open in the same corner.
      setPopover(name, true);
      if (name === 'filter') filters.text.focus();
    });
  }
  reviewClose.addEventListener('click', closeReview);
  reviewOpen.addEventListener('click', () => {
    kept.closedReview = null;
    vscode.setState(kept);
    reviewOpener = null;
    showReview(last.review);
    focusReview();
  });
  pushButton.addEventListener('click', () => send({ type: 'push', cardId: reviewCard }));
  prButton.addEventListener('click', () => send({ type: prButton.dataset.linked ? 'openPr' : 'createPr', cardId: reviewCard }));
  document.getElementById('merge-finish').addEventListener('click', () => send({ type: 'finishMerge' }));
  document.getElementById('merge-abort').addEventListener('click', () => send({ type: 'abortMerge' }));
  for (const f of Object.values(filters)) {
    f.addEventListener('input', () => {
      if (!last) return;
      keep();
      renderBoard(last);
    });
  }
  document.getElementById('filter-clear').addEventListener('click', () => {
    for (const f of Object.values(filters)) f.value = '';
    keep();
    if (last) renderBoard(last);
  });
  for (const [id, type] of [['sample-dismiss', 'dismissSample'], ['restore-sample', 'restoreSample'], ['export-board', 'exportBoard'], ['import-board', 'importBoard'], ['delete-all', 'deleteAll']]) {
    document.getElementById(id).addEventListener('click', () => send({ type }));
  }
  reviewMessage.addEventListener('input', draftChanged);
  reviewForm.addEventListener('submit', (e) => {
    e.preventDefault();
    if (!filled(reviewMessage.value)) return reviewMessage.focus();
    const paths = Array.from(reviewFiles.querySelectorAll('input:checked')).map((b) => b.dataset.path);
    if (send({ type: 'commit', cardId: reviewCard, paths, message: reviewMessage.value }) !== false) keepDraft(last.noticeId + 1);
  });
  document.addEventListener('click', () => closeMenu(false));
  // On the press, not the click: selecting text in the search box may end outside the panel.
  document.addEventListener('mousedown', (e) => {
    for (const [name, p] of Object.entries(popovers)) if (!p.panel.contains(e.target) && !p.toggle.contains(e.target)) closePopover(name);
  });
  dialog.addEventListener('close', () => {
    picker = null;
    if (!board.contains(document.activeElement)) focusKey(openerKey);
  });

  document.getElementById('add-column').addEventListener('click', () => columnDialog(null));
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;
    if (dialog.open) return dialog.close();
    if (section !== 'board') return;
    const name = Object.keys(popovers).find((k) => !popovers[k].panel.hidden);
    if (!name && reviewEl.hidden) return;
    e.preventDefault(); // Esc would also empty the search box.
    if (!name) return closeReview();
    closePopover(name);
    popovers[name].toggle.focus();
  });
  window.addEventListener('message', (e) => {
    if (e.data && e.data.type === 'state') render(e.data);
    if (e.data && e.data.type === 'show' && Object.hasOwn(views, e.data.section)) show(e.data.section, false); // Opened from the sidebar.
  });
  if (kept.page) show(kept.page, false); // At once, without waiting for the host.
  vscode.postMessage({ type: 'ready' });
})();
