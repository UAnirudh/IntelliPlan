(() => {
  const hero = document.querySelector('.plani-home-hero');
  if (hero) {
    const toggle = hero.querySelector('.feature-switch');
    const [plani, practice] = hero.querySelector('#home-features').children;
    const back = hero.querySelector('.practice-back');
    const launch = practice.querySelector('[data-launch]');
    const fallback = toggle.href;
    practice.hidden = false;
    function show(next) {
      if (next === plani.inert) return;
      const restoreFocus = (next ? plani : practice).contains(document.activeElement)
        || document.activeElement === back || document.activeElement === toggle;
      hero.classList.toggle('show-practice', next);
      plani.inert = next;
      practice.inert = !next;
      back.hidden = !next;
      toggle.href = next ? launch.href : fallback;
      toggle.target = next ? '_blank' : '_self';
      toggle.rel = next ? 'noopener noreferrer' : '';
      if (restoreFocus) (next ? back : toggle).focus({preventScroll:true});
    }
    back.addEventListener('click', () => show(false));
    toggle.addEventListener('click', event => {
      if (plani.inert || event.ctrlKey || event.metaKey || event.shiftKey || event.altKey) return;
      event.preventDefault();
      show(true);
    });
    toggle.addEventListener('keydown', event => {
      if (event.key === ' ' && !plani.inert) {
        event.preventDefault();
        show(true);
      }
    });
    hero.addEventListener('keydown', event => {
      if (event.altKey || event.ctrlKey || event.metaKey) return;
      if (event.key === 'ArrowRight') show(true);
      if (event.key === 'ArrowLeft') show(false);
    });
    let start;
    hero.addEventListener('touchstart', e => { start = e.touches.length === 1 && e.touches[0]; }, {passive:true});
    hero.addEventListener('touchend', e => {
      if (!start) return;
      const dx = e.changedTouches[0].clientX - start.clientX;
      const dy = e.changedTouches[0].clientY - start.clientY;
      if (Math.abs(dx) > Math.max(60, Math.abs(dy)*2)) show(dx < 0);
      start = null;
    }, {passive:true});
  }

  const sample = document.querySelector('.practice-sample');
  sample.hidden = false;
  sample.querySelectorAll('[data-question]').forEach(card => {
    const next = card.querySelector('.sample-next');
    const output = card.querySelector('output');
    const answers = card.querySelectorAll('[data-answer]');
    answers.forEach(button => {
      button.addEventListener('click', () => {
        if (!next.hidden) return;
        const correct = button.hasAttribute('data-correct');
        button.setAttribute('aria-pressed', 'true');
        answers.forEach(choice => { choice.setAttribute('aria-disabled', 'true'); });
        const answer = card.querySelector('[data-correct]').dataset.answer;
        output.textContent = (correct ? 'Correct! ' : 'Answer: ' + answer + '. ') + output.dataset.explanation;
        next.hidden = false;
      });
    });
    if (next.tagName === 'BUTTON') {
      next.addEventListener('click', () => {
        card.hidden = true;
        const following = card.nextElementSibling;
        following.hidden = false;
        following.querySelector('.sample-question').focus({preventScroll:true});
      });
    }
  });

  const share = document.querySelector('[data-share]');
  share.hidden = false;
  share.addEventListener('click', async () => {
    const url = share.dataset.share;
    const status = document.querySelector('.practice-actions + output');
    status.textContent = '';
    if (navigator.share) {
      try {
        await navigator.share({title:'Try Prochoro', text:'Try a five-question AP round on Prochoro.', url});
        return;
      } catch (error) {
        if (error.name === 'AbortError') return;
      }
    }
    try {
      await navigator.clipboard.writeText(url);
      status.textContent = 'Link copied';
    } catch {
      status.textContent = url;
    }
  });
})();
