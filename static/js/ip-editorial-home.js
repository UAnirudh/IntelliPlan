(() => {
  'use strict';
  const root = document.querySelector('[data-workspace-demo]');
  if (!root) return;
  const tabs = root.querySelector('#sample-workspace-tabs');
  const dialog = root.querySelector('[data-task-dialog]');
  const taskButtons = [...root.querySelectorAll('[data-task-id]')];
  const checkboxes = [...root.querySelectorAll('[data-complete-task]')];
  const completed = new Set();
  const undoButton = root.querySelector('[data-demo-undo]');
  const dayButtons = [...root.querySelectorAll('[data-demo-day]')];
  let previousCompletion = null;
  let selected = null;
  function rememberCompletion() {
    previousCompletion = new Set(completed);
    undoButton.hidden = false;
  }
  function sync() {
    taskButtons.forEach(button => {
      const done = completed.has(button.dataset.taskId);
      button.classList.toggle('is-complete', done);
      button.setAttribute('aria-label', `${done ? 'Completed. ' : ''}View ${button.dataset.taskTitle}, ${button.dataset.taskDay}, ${button.dataset.taskTime}`);
    });
    checkboxes.forEach(input => { input.checked = completed.has(input.dataset.completeTask); });
    root.querySelector('[data-demo-progress]').textContent = completed.size ? `${completed.size} of ${taskButtons.length} sample tasks complete.` : `${taskButtons.length} study blocks. One sample week.`;
    root.querySelector('[data-demo-meter]').value = completed.size;
  }
  taskButtons.forEach(button => button.addEventListener('click', () => {
    selected = button;
    dialog.querySelector('#sample-task-title').textContent = button.dataset.taskTitle;
    dialog.querySelector('[data-task-subject-label]').textContent = button.dataset.taskSubject;
    dialog.querySelector('[data-task-schedule]').textContent = `${button.dataset.taskDay}, ${button.dataset.taskTime}. ${button.dataset.taskDuration} minutes.`;
    dialog.querySelector('[data-dialog-complete]').textContent = completed.has(button.dataset.taskId) ? 'Mark incomplete' : 'Mark complete';
    dialog.showModal();
  }));
  dialog.querySelector('[data-dialog-complete]').addEventListener('click', () => {
    if (!selected) return;
    rememberCompletion();
    const id = selected.dataset.taskId;
    completed.has(id) ? completed.delete(id) : completed.add(id);
    sync(); dialog.close(); selected.focus();
  });
  dialog.addEventListener('click', event => {
    if (event.target !== dialog) return;
    const rect = dialog.getBoundingClientRect();
    if (event.clientX < rect.left || event.clientX > rect.right || event.clientY < rect.top || event.clientY > rect.bottom) dialog.close();
  });
  checkboxes.forEach(input => input.addEventListener('change', () => {
    rememberCompletion();
    input.checked ? completed.add(input.dataset.completeTask) : completed.delete(input.dataset.completeTask); sync();
  }));
  undoButton.addEventListener('click', () => {
    if (!previousCompletion) return;
    completed.clear();
    previousCompletion.forEach(id => completed.add(id));
    previousCompletion = null;
    undoButton.hidden = true;
    sync();
    root.querySelector('[data-demo-reset]').focus();
  });
  root.querySelector('[data-demo-reset]').addEventListener('click', () => {
    completed.clear(); previousCompletion = null; undoButton.hidden = true; sync();
  });
  dayButtons.forEach(button => button.addEventListener('click', () => {
    dayButtons.forEach(day => day.setAttribute('aria-pressed', String(day === button)));
    root.querySelectorAll('[data-calendar-day]').forEach(day => day.classList.toggle('is-selected', day.dataset.calendarDay === button.dataset.demoDay));
  }));
  function syncNavigation() {
    const weekSelected = root.querySelector('#sample-week-tab').getAttribute('aria-selected') === 'true';
    [[root.querySelector('[data-demo-week-link]'), weekSelected], [root.querySelector('[data-demo-list-link]'), !weekSelected]].forEach(([link, active]) => {
      link.classList.toggle('is-current', active);
      if (active) link.setAttribute('aria-current', 'page'); else link.removeAttribute('aria-current');
    });
  }
  new MutationObserver(syncNavigation).observe(tabs.querySelector('[role="tablist"]'), { subtree: true, attributes: true, attributeFilter: ['aria-selected'] });
  function showTab(event, id) {
    if (!tabs.select) return;
    event.preventDefault(); tabs.select(root.querySelector(id), true);
  }
  root.querySelector('[data-demo-week-link]').addEventListener('click', event => showTab(event, '#sample-week-tab'));
  root.querySelector('[data-demo-list-link]').addEventListener('click', event => showTab(event, '#sample-list-tab'));
})();
