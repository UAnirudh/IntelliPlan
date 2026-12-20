'use strict';

function setupSkillReview($, assistant) {
  const dialog = $('skill-dialog');
  const launch = $('skill-launch');
  const input = $('skill-input');
  const check = $('skill-check');
  const save = $('skill-save');
  const skillAgain = $('skill-again');
  const status = $('skill-feedback');
  const equationEl = $('skill-equation');
  const form = $('skill-form');
  const closeBtn = $('skill-close');
  const hintBtn = $('skill-hint');

  let game = null;
  let saving = false;

  const entry = createReviewEntry(launch, { reviews: () => assistant.skillReviews() }, level => {
    if (dialog.open || saving || !document.hasFocus() || document.querySelector('dialog[open]') ||
        $('empty-chat').hidden || !launch.getClientRects().length) return;
    game = makeEquationPractice(Math.random, level);
    $('skill-heading').textContent = 'Review ' + skillNames[level];
    present('Solve for x. Your answer stays on this device.');
  });

  function present(message) {
    equationEl.textContent = game.current().equation;
    input.value = '';
    input.disabled = false;
    check.hidden = false;
    save.hidden = true;
    skillAgain.hidden = true;
    hintBtn.hidden = false;
    status.textContent = message;
    if (!dialog.open) dialog.showModal();
    input.focus();
  }

  const handleSave = async (e) => {
    const attempt = game;
    const retry = e.currentTarget === skillAgain;
    if (!e.isTrusted || saving || !dialog.open || !attempt?.current().solved) return;
    saving = save.disabled = skillAgain.disabled = true;
    try {
      const result = await assistant.skillReviews({
        level: attempt.current().level,
        independent: attempt.independent()
      });
      if (!result?.records) throw new Error();
      entry.show(result);
      if (attempt !== game || !dialog.open) return;
      if (!retry) return dialog.close();
      game.retry();
      present('Same skill, new numbers. Try it without a hint.');
    } catch {
      if (attempt === game) status.textContent = 'Could not save this review. Check your account and try again.';
    } finally {
      saving = save.disabled = skillAgain.disabled = false;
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
      save.textContent = independent ? 'Schedule review' : 'Save & finish';
      (independent ? save : skillAgain).focus();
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

  closeBtn.addEventListener('click', () => dialog.close());
  dialog.addEventListener('close', () => {
    if (dialog.open) return;
    game = null;
    equationEl.textContent = '';
    input.value = '';
    status.textContent = '';
  });

  window.addEventListener('focus', () => {
    if (!dialog.open && !saving && !launch.disabled) void entry.refresh();
  });
  void entry.refresh();
}
