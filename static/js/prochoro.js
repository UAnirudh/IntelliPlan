(() => {
  const hero = document.querySelector('.plani-home-hero');
  if (hero) {
    const toggle = hero.querySelector('.feature-switch');
    const [plani, practice] = hero.querySelector('#home-features').children;
    toggle.hidden = practice.hidden = false;
    function show(next) {
      if (next === plani.inert) return;
      if ((next ? plani : practice).contains(document.activeElement)) toggle.focus({preventScroll:true});
      hero.classList.toggle('show-practice', next);
      plani.inert = next;
      practice.inert = !next;
      toggle.querySelector('span').textContent = next ? 'Plani' : 'Prochoro';
    }
    toggle.addEventListener('click', () => show(!plani.inert));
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
  const feedback = {
    Mean: 'Try again. The mean uses every score, including the extreme one.',
    Median: 'Correct! The median depends on the middle position.',
    Midrange: 'Try again. The midrange averages the two extremes.'
  };
  sample.querySelectorAll('button').forEach(button => {
    button.addEventListener('click', () => {
      sample.querySelector('[aria-pressed]')?.removeAttribute('aria-pressed');
      button.setAttribute('aria-pressed', 'true');
      sample.querySelector('output').textContent = feedback[button.dataset.answer];
    });
  });

  const share = document.querySelector('[data-share]');
  share.hidden = false;
  share.addEventListener('click', async () => {
    const url = new URL('/prochoro', location.origin).href;
    const status = document.querySelector('.practice-actions + output');
    status.textContent = '';
    if (navigator.share) {
      try {
        await navigator.share({title:'Try Prochoro', text:'Want to practice AP questions together?', url});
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

  const launch = document.querySelector('[data-launch]');
  launch?.addEventListener('click', event => {
    if (event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
    event.preventDefault();
    const frame = document.querySelector('#practice iframe');
    if (!frame.src) frame.src = frame.dataset.src;
    document.querySelector('#practice').hidden = false;
    frame.focus({preventScroll:true});
    document.querySelector('#practice').scrollIntoView({block:'start'});
  });
})();
