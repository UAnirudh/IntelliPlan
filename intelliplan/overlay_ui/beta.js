'use strict';
const elements = new Map([...document.querySelectorAll('[id]')].map(e => [e.id, e]));
const $ = id => elements.get(id);
const notify = msg => { $('feedback').textContent = msg; };

function setupTimer() {
  const clock = document.getElementById('clock');
  const pauseBtn = document.getElementById('pause');
  const finishBtn = document.getElementById('finish');

  let timerId = null;
  let remaining = 15 * 60 * 1000; // 15 mins in ms
  let isPaused = true;

  const updateDisplay = () => {
    const diff = Math.ceil(remaining / 1000);
    const mins = Math.floor(diff / 60).toString().padStart(2, '0');
    const secs = Math.floor(diff % 60).toString().padStart(2, '0');
    clock.textContent = `${mins}:${secs}`;
  };

  const tick = () => {
    const now = Date.now();
    remaining -= now - lastTick;
    lastTick = now;

    if (remaining <= 0) {
      return finish();
    }
    updateDisplay();
  };

  let lastTick = null;

  const start = () => {
    if (!isPaused) return;
    isPaused = false;
    lastTick = Date.now();
    timerId = setInterval(tick, 500);
    pauseBtn.textContent = 'Pause';
  };

  const togglePause = () => {
    if (isPaused) {
      start();
    } else {
      tick();
      if (isPaused) return;
      isPaused = true;
      clearInterval(timerId);
      pauseBtn.textContent = 'Resume';
    }
  };

  const finish = () => {
    clearInterval(timerId);
    remaining = 15 * 60 * 1000;
    updateDisplay();
    isPaused = true;
    pauseBtn.textContent = 'Restart';
    notify("Session complete. Take a short break.");
  };



  pauseBtn.onclick = togglePause;
  finishBtn.onclick = finish;

  return () => {
    if (timerId === null) start();
  };
}

function setupFloat(panel, button, home) {
    let pipWindow = null;

    if (!window.documentPictureInPicture) {
        button.hidden = true;
        $('summon').lastChild.textContent = 'Show coach';
        $('float-note').textContent = 'Use desktop Chrome or Edge to float this panel over other apps.';
        return () => {};
    }

    function restore() {
        home.appendChild(panel);
        pipWindow = null;
        button.textContent = 'Float over apps';
        $('summon').lastChild.textContent = 'Float coach';
        $('dock').hidden = true;
    }

    function closePiP() {
        pipWindow?.close();
        restore();
    }

    button.onclick = async () => {
        if (pipWindow) return closePiP();
        button.disabled = true;
        try {
            const win = await window.documentPictureInPicture.requestWindow({width: 414, height: 500});
            pipWindow = win;
            win.addEventListener('pagehide', () => {
                if (pipWindow === win) restore();
            }, {once: true});
            const pipDocument = win.document;
            pipDocument.body.className = 'pip';
            const links = document.querySelectorAll('link[rel="stylesheet"]');
            links.forEach(link => pipDocument.head.appendChild(link.cloneNode()));
            pipDocument.body.appendChild(panel);
            button.textContent = 'Dock';
            $('summon').lastChild.textContent = 'Dock coach';
            $('dock').hidden = false;
        } catch {
            closePiP();
            notify('Could not open a floating window. Try again in desktop Chrome or Edge.');
        } finally {
            button.disabled = false;
        }
    };
    $('dock').onclick = closePiP;
    window.addEventListener('pagehide', closePiP);
    return closePiP;
}

function setupCoach() {
    const solveForm = document.getElementById('solve-form');
    const coachPrompt = document.getElementById('coach-prompt');
    const similarBtn = document.getElementById('similar');
    const equationInput = document.getElementById('equation');
    const answerInput = document.getElementById('answer');

    let coach = null;
    let soloMisses = 0;
    let isGuided = false;

    function start(equation) {
        coach = makeCircleCoach(equation);
        if (!coach) return notify('Choose another equation from the worksheet.');
        showMode('math');
        equationInput.textContent = equation;
        answerInput.value = '';
        soloMisses = 0;
        isGuided = false;
        solveForm.hidden = $('guide').hidden = false;
        similarBtn.hidden = true;
        coachPrompt.textContent = 'Solve for x. Try it yourself or ask for a hint.';
        notify('');
    }

    function startGuided() {
        isGuided = true;
        $('guide').hidden = true;
        coachPrompt.textContent = coach.prompt();
        answerInput.value = '';
        answerInput.focus();
        begin();
    }

    solveForm.onsubmit = e => {
        e.preventDefault();
        begin();
        const answer = answerInput.value;
        const result = isGuided ? coach.check(answer) : coach.checkSolo(answer);
        notify(result.message);
        if (result.done) {
            solveForm.hidden = $('guide').hidden = true;
            similarBtn.hidden = false;
            coachPrompt.textContent = 'Solved with x = ' + answer.trim();
            similarBtn.focus();
        } else if (!isGuided && ++soloMisses >= 2) {
            startGuided();
            notify('Let’s break this down together.');
        } else {
            if (isGuided) coachPrompt.textContent = coach.prompt();
            if (result.correct) answerInput.value = '';
            answerInput.select();
        }
    };

    $('guide').onclick = startGuided;
    similarBtn.onclick = () => {
        selectProblem(null);
        start(coach.similar());
        answerInput.focus();
    };
    return start;
}

function setupQuiz() {
    const quizPrompt = $('quiz-prompt');
    const quizProgress = $('quiz-progress');
    const quizForm = $('quiz-form');
    const quizNext = $('quiz-next');

    const input = $('quiz-input');
    let round;

    quizForm.onsubmit = e => {
        e.preventDefault();
        const current = round.current();
        const correct = normalizeQuiz(input.value.trim()) === normalizeQuiz(current.answer);
        round.grade(!correct);
        quizForm.hidden = true;
        notify(correct ? 'Correct!' : 'The missing word was ' + current.answer + '.');
        quizNext.hidden = !round.remaining;
        if (!round.remaining) {
            quizProgress.textContent = 'Round complete';
            quizPrompt.textContent = round.unresolved
                ? 'Review ' + round.unresolved + ' missed terms in your notes, then try again.'
                : 'You recalled all ' + round.total + ' terms. Try a new set of notes.';
        } else {
            quizNext.focus();
        }
    };

    function render() {
        const current = round.current();
        quizPrompt.textContent = current.before + ' _____ ' + current.after;
        quizProgress.textContent = round.remaining + ' remaining · ' + round.retries + ' marked for review';
        quizForm.hidden = false;
        quizNext.hidden = true;
        input.value = '';
        input.focus();
        notify('Fill in the missing word. Missed terms come back once.');
    }

    quizNext.onclick = render;
    return text => {
        const cards = makeClozeCards(text);
        if (!cards.length) return notify('Add a complete sentence of at least five words with a key term.');
        round = makeReviewRound(cards, [], {maxMisses: 2});
        showMode('quiz');
        selectProblem(null);
        begin();
        render();
    };
}

function showMode(mode) {
    $('math').hidden = mode !== 'math';
    $('quiz').hidden = mode !== 'quiz';
}

const problems = document.querySelectorAll('[data-equation]');
function selectProblem(active) {
    problems.forEach(button => button.setAttribute('aria-pressed', String(button === active)));
}

const begin = setupTimer();
const start = setupCoach();
const quiz = setupQuiz();
const closeFloat = setupFloat($('panel'), $('float'), $('home'));
start(problems[0].dataset.equation);
problems.forEach(button => {
    button.onclick = () => {
        selectProblem(button);
        start(button.dataset.equation);
        begin();
        $('answer').focus();
    };
});
$('generate').onclick = () => quiz($('notes').value);

$('custom-form').onsubmit = event => {
    event.preventDefault();
    const equation = $('custom-input').value.trim();
    if (!makeCircleCoach(equation)) {
        $('error').textContent = 'Try a linear equation like 2x + 5 = 17, using x and whole numbers.';
        return;
    }
    $('error').textContent = '';
    $('custom').open = false;
    selectProblem(null);
    start(equation);
    begin();
    $('answer').focus();
};

async function checkAccess() {
    try {
        const response = await fetch('/overlay/access', {cache: 'no-store', redirect: 'error', signal: AbortSignal.timeout(10000)});
        if (response.status === 204) return;
    } catch {
        // Fail closed when the session cannot be verified.
    }
    closeFloat();
    clearInterval(accessTimer);
    document.body.textContent = 'Session unavailable. Reload to sign in again.';
}
window.addEventListener('focus', checkAccess);
window.addEventListener('pageshow', checkAccess);
const accessTimer = setInterval(checkAccess, 30000);

$('summon').onclick = () => {
    if (window.documentPictureInPicture?.window) return closeFloat();
    if (!$('float').hidden) return $('float').click();
    $('panel').scrollIntoView({block: 'center'});
};
