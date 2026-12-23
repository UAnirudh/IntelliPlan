'use strict';

function paintSkillMemory(container, record) {
  container.replaceChildren();
  const recent = record?.recent;
  container.hidden = typeof recent !== 'string' || !/^[01]{1,5}$/.test(recent);
  if (container.hidden) return;
  const filtered = Array.from(recent);
  const independentCount = filtered.filter(m => m === '1').length;
  const totalCount = filtered.length;

  const summary = document.createElement('span');
  summary.textContent = `Independent on ${independentCount} of ${totalCount} practice day${totalCount === 1 ? '' : 's'}`;
  container.appendChild(summary);

  const row = document.createElement('div');
  row.className = 'skill-days';
  row.setAttribute('aria-hidden', 'true');

  filtered.forEach(match => {
    const circle = document.createElement('span');
    circle.className = 'circle ' + (match === '1' ? 'independent' : '');
    row.appendChild(circle);
  });

  container.appendChild(row);
}

function paintHistory(list, result, requestForget, practice) {
  list.replaceChildren();

  result.records.forEach(record => {
    const li = document.createElement('li');

    const row = document.createElement('div');
    row.className = 'history-row';

    const strong = document.createElement('strong');
    strong.textContent = skillNames[record.level] || 'Unknown';

    const small = document.createElement('small');
    const days = record.due - result.today;
    small.textContent = days <= 0 ? 'Due now' : days === 1 ? 'Tomorrow' : 'In ' + days + ' days';

    row.appendChild(strong);
    if (days <= 0) {
      const start = document.createElement('button');
      start.type = 'button';
      start.className = 'history-start';
      start.textContent = 'Review';
      start.setAttribute('aria-label', 'Review ' + skillNames[record.level] + ' now');
      start.addEventListener('click', event => {
        if (event.isTrusted) practice(record.level);
      });
      row.appendChild(start);
    } else {
      row.appendChild(small);
    }
    li.appendChild(row);

    const progressDiv = document.createElement('div');
    progressDiv.className = 'history-progress';

    paintSkillMemory(progressDiv, record);
    li.appendChild(progressDiv);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'quiet text-button history-forget';
    btn.textContent = 'Forget';
    btn.setAttribute('aria-label', `Forget ${skillNames[record.level]}`);

    btn.addEventListener('click', (e) => {
      e.preventDefault();
      if (e.isTrusted) {
        requestForget(record);
      }
    });

    row.appendChild(btn);
    list.appendChild(li);
  });
}

function setupPracticeHistory($, assistant, entry, openPractice) {
  const history = $('practice-history');
  const list = $('skill-list');
  const message = $('history-message');
  const confirm = $('history-confirmation');
  let generation = 0;
  let selected;

  function reset() {
    selected = null;
    list.hidden = false;
    confirm.hidden = true;
    $('history-copy').hidden = false;
    message.textContent = '';
  }

  async function refresh(forget, practiceLevel) {
    const request = ++generation;
    reset();
    list.replaceChildren();
    message.textContent = forget ? 'Removing skill…' : 'Checking saved skills…';
    const result = await assistant.skillReviews(forget ? { forget } : undefined).catch(() => null);
    if (request !== generation || !history.open) return;
    if (!result || result.error || (forget && !result.records)) {
      message.textContent = result?.error || 'Could not check your history. Reopen it to try again.';
      return;
    }
    entry.show(result);
    if (!result.records?.length) {
      message.textContent = 'No skills saved. Schedule a review after solving a circled equation.';
      return;
    }
    message.textContent = '';
    paintHistory(list, result, record => {
      if (!history.open || !document.hasFocus() || selected) return;
      selected = record;
      list.hidden = $('history-copy').hidden = true;
      confirm.hidden = false;
      message.textContent = 'Remove the practice history and review date for ' + skillNames[record.level] + ' on this device?';
      $('keep-skill').focus();
    }, level => {
      if (history.open && document.hasFocus() && !selected) void refresh(null, level);
    });
    if (practiceLevel && document.hasFocus()) openPractice(practiceLevel, result);
  }

  $('open-history').addEventListener('click', event => {
    if (!event.isTrusted || history.open || !$('recall').open) return;
    history.showModal();
    void refresh();
  });
  $('keep-skill').addEventListener('click', () => {
    reset();
    $('close-history').focus();
  });
  $('forget-skill').addEventListener('click', event => {
    if (!event.isTrusted || !history.open || !selected || !document.hasFocus()) return;
    void refresh(selected);
    $('close-history').focus();
  });
  $('close-history').addEventListener('click', () => history.close());
  history.addEventListener('close', () => {
    generation++;
    reset();
    list.replaceChildren();
    if (!$('skill-dialog').open) void entry.refresh();
  });
}

function setupSkillReview($, assistant) {
  const dialog = $('skill-dialog');
  const launch = $('skill-launch');
  const input = $('skill-input');
  const check = $('skill-check');
  const save = $('skill-save');
  const skillAgain = $('skill-again');
  const next = $('skill-next');
  const status = $('skill-feedback');
  const equationEl = $('skill-equation');
  const form = $('skill-form');
  const closeBtn = $('skill-close');
  const hintBtn = $('skill-hint');
  const progress = $('skill-progress');

  let game = null;
  let round = null;
  let saving = false;

  const recallBtn = $('recall-skill');
  const recallContainer = $('recall');
  let offerEnabled = false;
  let offerGeneration = 0;
  let suggested = null;

  let reason = '';
  function paintOffer(level, detail) {
    reason = detail;
    suggested = level;
    recallBtn.hidden = !offerEnabled || !level;
    $('recall-skill-name').textContent = recallBtn.hidden ? '' : 'Practice ' + skillNames[level];
    $('recall-skill-reason').textContent = recallBtn.hidden ? '' : reason;
  }

  function setSkillOffer(enabled) {
    offerGeneration++;
    offerEnabled = enabled;
    paintOffer(suggested, reason);
  }

  recallBtn.addEventListener('click', async event => {
    if (!event.isTrusted || !document.hasFocus() || !recallContainer.open ||
        recallBtn.hidden || recallBtn.disabled || saving || launch.disabled) return;
    const request = offerGeneration;
    recallBtn.disabled = true;
    try {
      await entry.refresh(suggested, (level, result) => {
        if (request !== offerGeneration || !recallContainer.open || !document.hasFocus() ||
            dialog.open || $('practice-history').open || saving) return;
        round = skillRound(level, result);
        if (round) startLevel(level, result);
      });
    } finally {
      recallBtn.disabled = false;
    }
  });

  const entry = createReviewEntry(launch, { reviews: () => assistant.skillReviews() }, (level, result) => {
    if (dialog.open || saving || !document.hasFocus() || document.querySelector('dialog[open]') ||
        $('empty-chat').hidden || !launch.getClientRects().length) return;
    round = skillRound(level, result);
    if (round) startLevel(level, result);
  }, null, paintOffer);

  setupPracticeHistory($, assistant, entry, (level, result) => {
    if (dialog.open || saving) return;
    round = skillRound(level, result);
    if (!round) return;
    $('practice-history').close();
    startLevel(level, result);
  });

  function startLevel(level, result) {
    const record = result.records.find(item => item.level === level);
    paintSkillMemory($('skill-memory'), record);
    game = makeEquationPractice(Math.random, level);
    $('skill-heading').textContent = 'Review ' + skillNames[level];
    progress.textContent = '';
    if (round.total > 1) {
      progress.append('Skill ' + round.position + ' of ' + round.total);
      for (let index = 1; index <= round.total; index++) {
        const segment = document.createElement('span');
        segment.className = index === round.position ? 'current' : index < round.position ? 'complete' : '';
        progress.append(segment);
      }
    }
    const question = reflectionQuestion(record);
    present(question ? question + ' Then solve for x.' : 'Solve for x. Your answer stays on this device.');
  }

  function present(message) {
    equationEl.textContent = game.current().equation;
    input.value = '';
    input.disabled = false;
    check.hidden = false;
    save.hidden = true;
    skillAgain.hidden = true;
    next.hidden = true;
    hintBtn.hidden = false;
    status.textContent = message;
    if (!dialog.open) dialog.showModal();
    input.focus();
  }

  const handleSave = async (e) => {
    const attempt = game;
    const isRetry = e.currentTarget === skillAgain;
    const isNext = e.currentTarget === next;

    if (!e.isTrusted || saving || !dialog.open || !attempt?.current().solved) return;

    saving = save.disabled = skillAgain.disabled = next.disabled = true;
    try {
      const result = await assistant.skillReviews({
        level: attempt.current().level,
        independent: attempt.independent()
      });
      if (!result?.records) throw new Error();
      entry.show(result);
      if (attempt !== game || !dialog.open) return;

      if (isRetry) {
        paintSkillMemory($('skill-memory'), result.records.find(item => item.level === round.level));
        game.retry();
        present('Same skill, new numbers. Try it without a hint.');
      } else if (isNext) {
        const level = round.advance(result);
        if (!level) return dialog.close();
        startLevel(level, result);
      } else {
        dialog.close();
      }
    } catch {
      if (attempt === game) status.textContent = 'Could not save this review. Check your account and try again.';
    } finally {
      saving = save.disabled = skillAgain.disabled = next.disabled = false;
    }
  };

  form.addEventListener('submit', e => {
    e.preventDefault();
    if (!e.isTrusted || !dialog.open || !game || game.current().solved) return;

    const result = game.check(input.value);
    status.textContent = result.message;
    hintBtn.hidden = !game.canHint();

    if (result.correct) {
      input.disabled = true;
      check.hidden = true;
      const independent = game.independent();
      save.hidden = false;
      skillAgain.hidden = independent;

      if (round && round.nextLevel !== null) {
        next.hidden = false;
        next.textContent = `Save & review ${skillNames[round.nextLevel]}`;
      } else {
        next.hidden = true;
      }

      save.textContent = independent && next.hidden ? 'Schedule review' : 'Save & finish';
      (independent ? (next.hidden ? save : next) : skillAgain).focus();
    } else {
      input.focus();
      input.select();
    }
  });

  hintBtn.addEventListener('click', (e) => {
    e.preventDefault();
    if (!e.isTrusted || !dialog.open || !document.hasFocus() || !game?.canHint()) return;
    status.textContent = game.hint();
    hintBtn.hidden = !game.canHint();
    input.focus();
  });

  save.addEventListener('click', handleSave);
  skillAgain.addEventListener('click', handleSave);
  next.addEventListener('click', handleSave);

  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    game = null;
    round = null;
    paintSkillMemory($('skill-memory'));
    progress.textContent = '';
    equationEl.textContent = '';
    input.value = '';
    status.textContent = '';
    next.hidden = true;
  });

  window.addEventListener('focus', () => {
    if (!dialog.open && !$('practice-history').open && !saving && !launch.disabled) void entry.refresh();
  });
  void entry.refresh();
  return setSkillOffer;
}
