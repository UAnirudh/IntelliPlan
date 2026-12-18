(() => {
  function appendReminderList(section, reminders) {
    if (!reminders.length) return;
    const heading = document.createElement('h3');
    heading.textContent = 'School reminders this week';
    const list = document.createElement('ul');
    for (const reminder of reminders) {
      const item = document.createElement('li');
      item.textContent = [reminder.title, reminder.course, reminder.due_date].filter(Boolean).join(' · ');
      list.append(item);
    }
    section.append(heading, list);
    section.hidden = false;
  }

  async function loadReview(section) {
    const remindersOnly = section.dataset.assignmentReview === 'reminders';
    const status = section.querySelector('[role="status"]');
    try {
      const params = new URLSearchParams({tz: Intl.DateTimeFormat().resolvedOptions().timeZone});
      if (remindersOnly) params.set('reminders_only', '1');
      const response = await fetch('/api/onboarding/assignment-review?' + params);
      if (!response.ok) throw new Error('Assignment review unavailable');
      const data = await response.json();
      if (!remindersOnly) {
        const list = section.querySelector('ul');
        const updateStatus = () => {
          if (data.incomplete) status.textContent = 'Some assignments could not be synced. Refresh to try again.';
          else if (list.children.length) status.textContent = 'Check off anything you have already finished.';
          else status.textContent = 'No overdue assignments to review.';
        };
        for (const row of data.overdue) {
          const item = document.createElement('li');
          item.textContent = [row.title, row.course, row.due_date].filter(Boolean).join(' · ') + ' ';
          if (row.token) {
            const button = document.createElement('button');
            button.type = 'button';
            button.className = 'btn-ghost';
            button.textContent = 'Mark done';
            button.setAttribute('aria-label', 'Mark ' + row.title + ' done');
            button.addEventListener('click', async () => {
              button.disabled = true;
              try {
                const result = await fetch('/tasks/finish/' + encodeURIComponent(row.token), {
                  method: 'POST',
                  headers: {'Content-Type': 'application/json'},
                  body: '{}',
                });
                if (!result.ok || !(await result.json()).ok) throw new Error('Save failed');
                const next = item.nextElementSibling || item.previousElementSibling;
                item.remove();
                updateStatus();
                if (next?.querySelector('button')) next.querySelector('button').focus();
                if (typeof onbLoadPlan === 'function') onbLoadPlan();
              } catch (_error) {
                status.textContent = 'Could not mark this assignment done. Try again.';
                button.disabled = false;
              }
            });
            item.append(button);
          }
          list.append(item);
        }
        updateStatus();
      }
      appendReminderList(section, data.reminders);
    } catch (_error) {
      if (status) status.textContent = 'Could not load assignments. Refresh to try again.';
    }
  }

  document.querySelectorAll('[data-assignment-review]').forEach(loadReview);
})();
