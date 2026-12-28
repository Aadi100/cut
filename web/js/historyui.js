// Edit history: every change you can undo, newest first, by name. Click one to go back to just before it;
// click an undone change to bring it (and the ones before it) back.
const $ = (s) => document.querySelector(s);

/** Rows for the history list: done steps newest first, then undone steps in the order redo would bring them. */
export function historyRows(app) {
  const done = app.undoStack.map((_, i) => ({ kind: 'done', label: app.undoLabels[i] || 'Edit', steps: app.undoStack.length - i }));
  const undone = app.redoStack.map((_, i) => ({ kind: 'undone', label: app.redoLabels[i] || 'Edit', steps: app.redoStack.length - i }));
  return { done: done.reverse(), undone };
}

/** Go back so that the step `steps` from the top is undone (1 = the latest), or forward the same way. */
export function travel(app, kind, steps) {
  for (let i = 0; i < steps; i++) { if (kind === 'done') app.undo(); else app.redo(); }
}

export function renderHistory(app) {
  const box = $('#history-list'); if (!box) return;
  const { done, undone } = historyRows(app);
  const row = (r) => {
    const li = document.createElement('li');
    const b = document.createElement('button');
    b.type = 'button'; b.className = `hist-row ${r.kind}`;
    b.dataset.kind = r.kind; b.dataset.steps = String(r.steps);
    const name = document.createElement('span'); name.textContent = r.label;
    const act = document.createElement('small'); act.textContent = r.kind === 'done' ? (r.steps === 1 ? 'Undo' : `Undo ${r.steps} changes`) : (r.steps === 1 ? 'Redo' : `Redo ${r.steps} changes`);
    b.append(name, act);
    li.append(b);
    return li;
  };
  const head = (text) => { const li = document.createElement('li'); li.className = 'hist-head'; li.textContent = text; return li; };
  box.replaceChildren(
    ...(undone.length ? [head('Undone, can come back'), ...undone.map(row)] : []),
    head(done.length ? 'Changes, newest first' : 'No changes yet in this session'),
    ...done.map(row),
  );
}

export function bindHistory(app) {
  const dlg = $('#history-dialog'); if (!dlg) return;
  app.openHistory = () => { renderHistory(app); dlg.showModal(); };
  $('#btn-history')?.addEventListener('click', () => app.openHistory());
  dlg.querySelector('#history-close')?.addEventListener('click', () => dlg.close());
  dlg.addEventListener('click', (e) => {
    const b = e.target.closest?.('.hist-row');
    if (!b) return;
    travel(app, b.dataset.kind, Number(b.dataset.steps));
    renderHistory(app);
  });
}
