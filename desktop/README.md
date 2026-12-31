# IntelliPlan for desktop

A native application for Windows, macOS, and Linux. Not a PWA and not a
shortcut to the website — it runs as a real OS application with its own
process, tray presence, menus, and notification pipeline.

## What installing it actually buys a student

The web app is rendered in the window, but these only exist here:

| Capability | Why it needs a native app |
| --- | --- |
| **OS notifications** | The desktop app checks upcoming reminders while its process is running, even when its window is hidden in the tray. Explicitly quitting the app stops those checks. |
| **Tray "up next"** | The next scheduled session is visible without opening anything. Refreshes every minute and on wake from sleep. |
| **Global shortcuts** | `Ctrl/Cmd+Shift+S` opens Active Study from any application; `Ctrl/Cmd+Shift+A` opens quick add ("chem quiz fri") and says where the task landed in your plan. Both are also in the tray menu. |
| **Persistent session** | Sign in once. The session survives quitting and restarting. |
| **Offline handling** | A dropped connection shows a real message and reconnects, not Chromium's error page. |
| **Deep links** | `intelliplan://active` opens straight to the session screen. |

## Study Assistant

The Study Bar appears at the top of the screen. Click it to open the assistant,
or hide it from the tray. The panel can start the next planned session and
pause, resume, or finish a session it started. Ask Plani a question or continue
your recent saved chat. You can record a short question or select a window or
display for a screenshot; review the capture before sending it.

Open **Agenda** to browse up to 366 days ahead in the planner’s time zone.
Choose **Review session** and **Reschedule** to change a study block’s date,
time or length. Review the proposed change and any conflicts before saving.
From the session review, choose **Find later time** to preview an opening
using the scheduled start and length, or **Reschedule** to edit the draft.
Type or dictate "next Monday at 4 PM for half an hour" to preview all three
changes together. "Next" and "previous" use the draft date. The same weekday
moves by seven days, as do "next week" and "previous week". Use AM or PM
or a 24-hour time such as 16:00. Apply the preview before saving.
Use **−15m** and **+15m** to adjust the start within the same day.
Where supported, **−1d** and **+1d** change the date and **−10m** and
**+10m** adjust the duration within 5–300 minutes. Extensions stop at
midnight. Each edit clears the previous confirmation.
**Find earlier time** previews the closest available start at least 15
minutes before the proposed time on the selected day. It keeps the full
length, skips occupied times and respects the assignment deadline. If no
earlier time fits, the draft stays editable. Choose **Move session** to save.
This option appears when the server supports earlier searches.

**Find later time** searches at least 15 minutes after the proposed start.
If the selected length cannot fit, supported planners suggest the longest
shorter gap of at least five minutes before midnight and the deadline.
If no gap fits, Plani checks the next day for the full requested length, first looking
at least 15 minutes after the proposed time. If no later opening fits, it
checks once more from 8 AM in the planner’s time zone when that would
expand the search. This also applies to **Find … min next day**. An unavailable
calendar stops the search. Review the date, duration and time, then select
**Move session** to save.
If the proposed session is too short, **Find … min next day** repeats the
search on the following date with the full requested length and original
search time. If that search fails, the shorter draft remains editable.
Review it again before saving.
For a busy slot, **Find event to edit** opens the connected calendar editor.
For timed and all-day events, **Move to** shifts the draft to the next
chosen weekday or one week earlier. Choosing the current weekday moves
the event forward seven days. Review the proposed dates before saving.
For editable timed Google and Outlook events, **15 minutes earlier** and
**15 minutes later** shift both ends together. Shorten or extend the
event separately, then review the proposed time before saving. For
recurring events these adjustments apply to the selected occurrence.
Opening that editor or Planner closes the overlay. If you have an unsent
question, recording, screenshot or selected assignment, choose **Return to
draft** to keep working. Escape dismisses the warning without leaving Agenda.

With study offers enabled, the compact bar counts down to the next session
in minutes and shows **Study now** at the scheduled start. Click it to
review the exact upcoming block in Plani. Start or reschedule it there.
The countdown keeps its original expiry during a temporary connection
failure. If opening it fails, choose **Retry** to check again. A changed
plan can still open for review when the server confirms the same account,
block and scheduled start. Moving the block invalidates the old reminder.

In **Reschedule**, type a change or use your operating system’s dictation
(Win + H on Windows). Try “Move it to five thirty PM for half an hour”
or “Shorten it by ten minutes”. Plani interprets English text on the device.
Your system handles any speech processing. Check the preview, choose **Fill in**,
then review and confirm. “Next day” means the day after the date in the form.
In a reminder or an Agenda review, select **Find Canvas assignments when I
start** to see materials after the selected session starts. This choice
applies to one start. If another session is already running, Plani leaves
it alone and skips the lookup. You can open a matching reading, start a
quick quiz or browse all assignments. When the title is ambiguous, choose
a deadline. When no title matches, Plani suggests upcoming work from
the same course if available. Your unsent question stays in the composer.
Upcoming study offers in system notifications open the full Active Study view.

With **Active** study offers, Plani can send one silent reminder when a
desktop timer reaches its planned length while the panel is closed. The
next successful timer update checks the goal. The reminder omits course
and assignment names. Click it to return to the running session, then
choose whether to review or finish. Gentle and Off skip these reminders.

If you move a study block later the same day, Plani can remind you again
at the new time once the cooldown ends (60 minutes for Gentle, 30 for
Active). Changing the title alone keeps a dismissed reminder dismissed.
An old notification cannot open a replacement session.

After an automatic start, Plani checks that the same timer is running
before showing controls or a notification. If the connection drops or
the server is temporarily unavailable, Plani retries the status check
once after 1.2 seconds. It skips the retry for access denials, rate limits
and responses with a Retry-After header. The retry never repeats the start.

When Plani starts a session automatically, click its notification to
open the timer in the overlay. In setup, enable **Find Canvas assignments
after automatic starts** to look for a matching title and course when
you open Plani during that session. This setting defaults to off and applies
to the current account on this computer. Plani leaves your draft alone.
Choose **Read Canvas materials** to open the match, **Choose another** to
browse, or **Cancel** to keep studying without attaching anything.

If a connection error or temporary server outage interrupts the lookup,
Plani can try once more on the next eligible plan refresh, such as when
you reopen the overlay. It rechecks the account, setting and running timer.
Access denials and rate limits stop automatic lookups for that session.

If the title has no match, Plani lists up to three assignments from the
same course due today or later (UTC). A matching chapter, unit, module, lesson,
section or lab number takes priority and appears beside the deadline.
For example, a Chapter 4 session can suggest Ch. 04 notes. Conflicting
numbers prevent a topic match. Plani still asks you to pick the assignment.
After numbered matches, **Related topic** suggestions come
first when titles share two topic words or one distinctive long word.
Plani compares titles on this device and breaks ties by deadline.
Entries with the same title and due date are omitted. Choose an assignment before opening
its materials or starting a quiz. **Choose another** opens the full list.

If multiple assignments match and Plani cannot identify a single one,
it offers a date picker when every candidate has a different valid deadline.
The dates are shown in UTC. Choose the date, then **Read materials** or
**Quick quiz**. Neither action runs until you select it. If dates are
missing or repeated, open the regular Canvas assignment list instead.

The compact bar shows elapsed time for sessions managed by this desktop.
When another client pauses a desktop session, the next timer check switches
the bar to its saved time and removes desktop controls.
Use the button beside the timer to pause or resume without expanding Plani.
The ring fills as you study and freezes during breaks. Below the timer, Plani shows minutes remaining, then seconds in the final
minute. **Paused** marks a break and **Saved** marks a shared snapshot. If
a pause or resume fails, **Try again** appears beside the timer control. At the planned duration the button fills
with mint and the timer keeps running until you decide to finish.

Before starting, choose **Warm up from memory** in the empty chat. During
study or a break, **Check your understanding** offers the same short
review for the active topic. Plani looks for matching notes only when you
choose the action. A private writing prompt is available if no cards match.
Neither action starts a timer or sends a tutor message.

At the goal, open the bar and choose **Quick review** to recall up to three matching
Learning notes. Chapter, unit, module, lesson, section and lab numbers in
note titles help narrow the review. A different chapter is excluded even
when a card is due. A number alone cannot establish the course. Due retries
come first, followed by other due cards and
unscheduled cards. Future cards wait for their review date. When no cards
are available, write a short explanation from memory. This answer stays
in the window and clears when you close the review.

For a saved fill-in-the-blank card, type one word and choose **Show note**.
Plani compares your answer on this device, ignoring capitalization and
surrounding spaces. If the wording differs, **Try again** brings the card
back in this round. You can still choose **Got it** for a valid alternative.
Edited or shortened prompts without a clear match stay self-rated.

For a running session started in the browser or Study Companion, choose
**Find materials** to look for matching Canvas work in the overlay. Plani
checks the session before and after the lookup. Choose a match to read
or quiz yourself. Opening the panel alone does not fetch these assignments.

Shared timers remain read-only. The bar receives the clock state, elapsed
seconds, planned minutes and a temporary control token for a local timer. Its microphone shortcut
focuses **Record** and its screen shortcut opens the source picker. Neither
shortcut starts a recording or captures an image.

To work through a problem, capture a screenshot, choose **Circle a problem**
and draw a loop in the enlarged preview. The rectangle shows exactly what
will be attached. Drag any corner to refine it. Arrow keys adjust the top left. Hold Shift to adjust the
bottom right, or add Ctrl (Command on Mac) for one-pixel changes. Press
Escape to cancel and return to your draft.

With an empty question, choose **Hint**, **Walkthrough** or **Check my work**.
**Use selected area** prepares an editable question and restores the panel
size. An existing question is preserved. **Send** submits the reviewed crop. For a reply with saved chat context,
**Hint**, **Check my work** and **Practice** prepare follow-up drafts.

After a screenshot reply, attach your next step and optionally check
**Compare with Plani’s last reply**. This includes the previous explanation
with the new question and image. The earlier screenshot is never reattached.
Comparison starts unchecked for each capture, expires after an hour, and
requires the same session and unchanged conversation. Text follow-ups
continue to use saved conversation history.

Open **Canvas** to see assignments from the current or upcoming course first.
The picker compares course names locally and leaves the choice to you.
When one assignment matches both the course and the study title, **Read
Canvas materials** selects it and opens the reader in one step.
For a title such as “Lab report (part 2 of 3)”, Plani checks the full
title first, then looks for “Lab report” in the same course. If several
assignments share a title, Plani suggests one only when every deadline
is available and exactly one date matches the study task. It leaves
adjacent dates for you to choose because of possible time zone differences.
The suggestion shows the part number or deadline used to find it.
Choose **Read materials** to preview assignment directions and matching connected
files. The reader fetches bounded text on request. It does not call the tutor.
Highlight up to 600 characters to draft a hint request, or choose **Practice**
to draft a similar problem request. Review the question before sending. Sending
can also share the selected assignment and matching files with the AI provider.
Removing the assignment clears an untouched draft prepared by Plani.

Select **Quick quiz from materials** on a unique Canvas match to go straight
to practice. Plani uses the reading when it can find suitable sentences,
and otherwise shows the source text. For common definitions, the quiz hides
the named concept. **Back to reading** returns to the original passage.

**Quick quiz** creates up to five missing-word questions from the loaded
reading or highlighted passage. Plani checks the source wording locally,
ignoring case. Missed words return once with a clue. If a word is still difficult,
the round ends with that word highlighted in its source sentence. Leaving the quiz clears the
answers and progress. After checking an answer, choose **Save card to Learning
notes** to keep the source sentence in your account. Revisit it under **Review
notes** and manage or delete it in Settings. Saving requires Learning notes to
be enabled and permitted by your school. Your attempt and score stay local.

For a missed word, select **Review tomorrow (UTC) if unscheduled** before
saving to add it to the next day’s review. The checkbox starts unchecked
for each card. Plani shows the saved date and keeps any existing schedule.
The option appears only when the server supports scheduling during a save.

When available, **Label saved cards with …** adds the Canvas course name
to the card title in square brackets. It starts unchecked and resets when
you close the reading. Only cards you explicitly save receive the label.
**Review notes** prioritizes cards for the current or upcoming course and
keeps other labelled courses out of that focused round. **Include all** and
the due-card reminder still work across courses. Editing the title in Learning
notes lets you remove the label. Course names over 48 characters or containing
square brackets are not offered as labels.

After a round with missed terms, **Retry without hints** checks just those
terms once each and shows how many you recalled unaided. The retry works
locally, even with an unsent draft. When possible, it tests a missed word
in another sentence from the same reading or highlighted passage. Cards
already saved or being saved keep their original wording.

With an empty composer, **Draft practice for tricky terms** prepares a tutor
request using the words missed in the latest round and their source sentences.
If you got them all right, **Draft a new challenge** covers that round instead.
Your guesses and scores stay out of the draft. Review it before choosing **Send**.

### Circle a problem during Windows monitoring

When screen tutoring is available for a selected window, **Circle a problem**
freezes one snapshot locally. Draw a loop or use the arrow keys to move the
rectangle. Drag a corner or use Shift and an arrow to resize it. **Use this area** discards the full
snapshot and shows the exact crop. An empty question gets a step-by-step
prompt that you can edit. Existing drafts stay intact.

When cloud vision is disabled or its provider is unavailable, eligible
accounts can still choose **Circle an equation** in a monitored window.
The server must explicitly confirm eligibility. Unverified accounts, missing
permission checks and display captures do not get this option. In this mode
the overlay hides sharing controls and leaves the question draft empty.
**Review equation area** on a study tip opens an adjustable crop.

For a printed equation like **3x + 12 = 27** or **5x + 3 = 2x + 15**, choose **Read equation
on device**. Windows tries to recognize just the crop in memory. If it
cannot recognize a small crop, Plani retries at twice the size. For dark
print on white, it can also narrow wide spaces in a temporary copy. Check the
numbers and signs, or type the equation if recognition misses it. Choose
**Guide me** to work through the operations and check your solution.
After solving it, choose **Try a similar problem** to find x independently.
Practice changes the solution while keeping the coefficient, operation and
reduced denominator. For example, after solving **6x + 2 = 6**, you get
another problem involving thirds.
Choose **Guide me** for the steps on that same practice problem. After two
different incorrect numbers, Plani starts those steps automatically. Choose
**Try solo** to keep working independently for the rest of that problem. Practice
stays on this device and leaves the original screen crop and cloud draft intact.
After solving a circled or similar equation, choose **Schedule review** to save
the skill for this account on this computer. A guided solution or retry makes
the skill due now. A first-try solo solution advances the review interval when
the skill is due. The schedule never stores the crop, equation or answer.

Enter a fraction like **4/6** or an exact decimal for the final answer. Plani
shows the reduced fraction and checks it by substitution. Rounded answers
such as **0.666667** for two thirds get a hint.
For **3(x − 4) = 21**, Plani asks you to multiply the signed constant first,
then guides you through the expanded equation. Use a multiplier from 2 to 99,
an offset of 1 to 99 inside the parentheses and an integer result from −9999 to 9999.

For **x / 3 + 4 = 9**, undo the constant first, then multiply both sides by 3.
Use / or ÷ with a divisor from 2 to 99.

For multiplication on one side, the coefficient must be 2 to 99. With x on both sides,
use different positive whole-number coefficients up to 99. A plain x counts
as 1. Each variable term needs a nonzero integer offset up to 999 in
magnitude. Plani first helps you collect x terms, then checks your answer
in the original equation. The local coach does not
send a frame or use cloud sharing. Clearing or expiring the crop clears the steps.

With sharing enabled, **Send question and selected area** includes the same
frozen crop in follow-ups until you change modes. **Use live window** returns
to sending a fresh window frame. The snapshot expires after two minutes.
After expiry, choose a new area or return to live mode before sending again.
Monitoring continues locally while selecting. Pause stops it and clears the
snapshot and sharing permission.

### Combine voice and a written question

Choose **Record**, stop the microphone, and review the clip. **Transcribe
clip** sends audio to IntelliPlan for transcription. If your question
already contains text, including a prompt for a circled problem, the
transcript opens separately. Edit either field, then choose **Add to
question** or discard the clip. A combined draft over 4,000 characters
must be shortened before adding it. With an empty question, a transcript
that fits goes directly into the draft. **Send** submits the reviewed
question and any attached screenshot.

### Listen to a tutor reply

Select **Read aloud** beside Ask Plani or above a screen tutor reply.
Plani reads the latest explanation with an installed voice that Electron
identifies as local. The button appears for replies up to 6,000 characters
when a local voice is available. Playback starts only on request and uses
no additional tutor call. **Stop reading**, switching away from the window,
or starting another question ends playback. Recording and playback are
separate controls. Reading a reply never grants microphone access.

### Check a step with the screen tutor

Choose **Hint**, **Simplify**, or **Practice** below the reply to draft a
follow-up with the earlier question and an excerpt of the explanation.
Practice asks for a similar problem and waits for your attempt. These
shortcuts leave any unsent work alone. Review the draft and the selected
area or live frame before sending.

When you send the Practice prompt unchanged, the new exercise becomes the
question for subsequent hints and reasoning checks. After your first attempt,
the next check includes the exercise and the latest feedback. You can edit
or remove this context before sending. Plani keeps up to 1,500 characters
of the exercise for later steps. Expand or collapse **Practice problem**
above Plani’s feedback to check the question while you work. Pausing or
turning off screen sharing clears the reference.

After a reply, type your approach in **Your next step**. **Draft a reasoning
check** prepares a question asking for feedback on the first issue and one
follow-up question. The editable context includes up to 1,500 characters of
the original question and an excerpt of the previous explanation. The two
fields together fit within 4,000 characters. Review them before sending.
The send button identifies whether the frozen area or a live frame goes with
your message. **Reply** on the compact strip reopens the explanation.

### Use the current study topic in a screen question

With cloud sharing enabled for a selected window, choose **Include current
study topic**. Plani reads the running or paused session and shows the
course and title it will include. Check the topic or remove it before you
send the question and image to Groq. Plani checks the session again before
sending. If it changed, select the topic again or continue without it.
The topic clears after a successful reply, when sharing ends or when
monitoring pauses. It counts toward the 4,000-character question limit.

### Adapt screen tutoring for one session

After two successful uses of the same unedited Hint, Simplify, or Practice
prompt, Plani offers to include a short instruction with future questions.
The offer uses local counts of prompt choices. It does not inspect the
meaning of your work or add anything to Learning notes.

**Use this session** shows the exact instruction above Send. It counts
toward the 4,000-character limit and goes to Groq with each question you
explicitly send. **No thanks** or **Stop using this session** silences
further offers for that session. Pausing, changing source, stopping
monitoring or turning off sharing clears the temporary choice and counts.

### Save a screen tutor default on this computer

Open **Tutoring preference** in the monitor, choose a style and select
**Save**. You can do this before starting capture. Plani stores a preset
name under the server and an opaque account identifier in desktop settings.
No prompts, screenshots or usage counts are saved by this feature.
The account must be verifiable through the scheduled study offer endpoint.
Study offers can remain off.

The preference applies when you enable sharing. You can stop using it
for the current session, change it with **Save**, or clear it for this
account and computer with **Forget preference**. Saving a preference
never enables capture or sharing.

### Compact screen monitoring on Windows

While monitoring is active, choose **Compact** to keep a movable strip
above your work. Drag its status area to reposition it. **Open** restores
the panel where you moved it. With local or cloud tutoring available, the
**Circle a problem** icon opens a local snapshot of the selected window.
Your draft stays in place and sharing settings stay unchanged. The shortcut
is hidden while you edit or use a selection. **View tip** appears when a local study tip
is ready. The strip shows whether processing is local, sharing is enabled
or a frame request is in progress. Switching layouts does not grant consent
or submit your draft. **Pause** releases the source and restores the panel.
**Stop** closes monitoring.

### Guided practice on Windows

In Screen Monitoring, choose **Walk me through a problem** even when
monitoring is off. Pick a general self-check, an equation, a writing claim
or a reading exercise. These three-step guides use built-in examples
and work without reading your screen. **Read aloud** uses an installed
local voice when available. It skips your private scratch answers.

The final equation step generates an equation on this device.
Choose **Hint** for the next step without submitting your answer. **Read aloud**
includes the hint and skips your draft. Enter an integer and choose **Check**. A correct answer shows the substitution.
**Next problem** increases difficulty after a first-try solution and eases
it after two or more hints or misses. The first three levels cover addition, subtraction and
negative solutions. Level 4 puts x on both sides. If you get stuck, Plani
shows how to collect terms before isolating x. Level 5 introduces parentheses. If you divide correctly
but miss the last step, Plani shows how to undo the constant inside the
parentheses. Level 6 practices division with a fresh equation. Choose **Save level** to keep the suggested difficulty
for your account on this device. The next walkthrough starts at level 1
and offers to resume a higher saved level before you type. **Forget level** removes it without changing the current
problem. Only the level is saved. Practice works without a verified
account, but saving and resuming require an account check.
Circled one-step equations such as `x + 4 = 9`, `x - 3 = 5`, `3x = 12` and
`x / 3 = 4` each have a separate review schedule. They do not change your
saved difficulty for multi-step practice. After a solution, **Schedule review** saves a separate review for that skill
on this device. Only the skill level, interval stage and due day are kept.
A first-try solution schedules practice for tomorrow. Later first-try
solutions on or after the due day extend the interval to 3, 7 and 14 days.
If you needed another attempt, the skill is due now. Before typing a new
answer, choose **Review** for the earliest due skill. Open Study Assistant with an empty chat to see the earliest due skill.
Select it to solve a fresh equation without opening screen monitoring.
Choose **Hint** for one step at a time without losing your answer. If you use
a hint, scheduling keeps the skill due today for another try. Choose
**Schedule review** after a correct answer to update the interval. Closing
the problem discards the attempt. When you open the
Windows monitoring panel, a due skill also appears above the walkthrough.
When several skills are due, use **Next skill** to cycle through them.
Select the displayed skill to open a fresh problem without starting screen
capture. Plani checks that the skill is still due before opening it. **Clear reviews**
deletes all ten skills’ schedules for this account and keeps the saved level.
Freeform writing and reading responses are ungraded.
Use **Back** and **Next** to revisit your optional scratch answers. Switching
guides or closing the walkthrough clears them. Opening a guide leaves
screen capture, tips and cloud sharing settings unchanged.

### Local screen tips on Windows

Open screen monitoring, choose one window or display, then start monitoring.
**Offer local study tips until paused** is optional and starts off. Every two
seconds, Plani compares a small grayscale image against a reference kept in
memory for up to a minute. Two changes of different sizes that revert near
the same spot can prompt a self-check. Animations can trigger it too.
This does not identify mistakes or read the subject of the screen.

Tips do not upload images or take focus. They are limited to two per
monitoring window, at least ten minutes apart. **Turn tips off** stops tips
without stopping capture. Pause clears the reference and turns tips off.
The tip adapts to your tutoring preference for hints, simpler steps or
practice. Choose **Walk me through it** for a three-step self-check on
this device. It uses preset questions, discards the suggested region and
works even when cloud tutoring is unavailable. Use **Back** to revisit a
step or **Done** to close the guide and leave tips enabled.

When cloud tutoring is available, choose **Review** on the tip
within 45 seconds. Plani opens a fresh snapshot with an adjustable rectangle
near the repeated changes and prepares an editable question. The rectangle
is an estimate. Check it carefully, especially if you scrolled or switched
documents. Redraw it or adjust it with the arrow keys, then choose **Use
this area**. Sharing still requires separate permission and a send action.

### Spaced review

After **Try again** on a missing-word card, choose **Hint** on the next
pass for the first letter and word length. **Another hint** shows the
first two letters and the last letter. Plani builds these clues on this
device from the note you revealed and clears them when review closes.
If a saved missing-word prompt already contains the answer (including in
its course label), Plani leaves it available for self-review but skips
automatic exact-word feedback and the corresponding first-attempt count.
Exact-word matches indicate agreement with the saved source, not verified
understanding of the concept.

Finish a **Review notes** round and choose **Schedule next review** to send
the reviewed note IDs and whether each needed another try. Typed answers
stay in the window. Closing the round without saving leaves dates unchanged.
Each note stores only its current interval and next review date. Retried
notes return the next UTC day. A first successful recall starts at three days.
Successful reviews on or after the due date advance to seven, fourteen and
then thirty days. Early practice never lengthens the interval.

The expanded assistant shows a **cards due** shortcut beside your study
status. Its check requests only the count. Click the shortcut to review
due cards across subjects. Cards marked **Retry due** come first within
each review, with the most overdue first in each group. This uses the
one-day interval saved when you chose **Try again** and scheduled the
next review. Plani asks you to give a new example or explain the clue
behind a missing word. Older servers keep the original due-date order.
The visible panel rechecks the count on the first eligible minute check
after midnight UTC, after 15 minutes, or after a failed request. This
works during a running desktop timer and skips active interactions.
Opening the deck checks again in case you already reviewed on another device.

When you choose **Review notes**, Plani starts with due notes in your current topic,
or due notes across subjects if no topic matches. **Include all** opens
the rest. These dates order practice inside Plani and create no calendar
events or notifications. In **Learning notes**, you can inspect and clear
a schedule. Editing or deleting a note also clears its schedule.

### Browser companion integration

The compact Study Bar shows a cloud icon and the last saved time when the
same account has a study session running or paused elsewhere. Hover to see
its state. Plani checks on opening the bar and during the existing one-minute
tray refresh while the computer is active. This display never advances time
or sends a heartbeat for the other client. It clears after 80 seconds without
a refresh. Only desktop-managed timers tick locally.

The expanded panel checks for sessions started, paused or finished on another
device during the same tray refresh and after returning from another window.
Shared progress is read-only. Checks skip capture, note and materials review,
assignment selection, in-flight actions and finish confirmation. Returning after
at least three seconds away also refreshes the plan.

To pair a browser, sign in to the same account in the desktop app, the
IntelliPlan website and Study Companion. Choose **Connect browser** from the
desktop tray, then **Pair desktop** in the companion. Select the computer,
compare the six digits and confirm in the browser within five minutes.
Choose **Check connection** on the desktop. Use **Connect browser** again
to replace or disconnect the browser. Pairing requires the hosted SQL relay,
a server-approved extension ID and secure storage. It grants no tab controls.

Run the focused Electron checks from this directory with synthetic data:

```bash
npm run test:assistant -- --study-offers-only
npm run test:assistant -- --due-recovery-only
npm run test:assistant -- --warmup-only
npm run test:assistant -- --agenda-canvas-only
npm run test:assistant -- --agenda-canvas-conflict-only
npm run test:assistant -- --offer-course-only
npm run test:assistant -- --offer-deadline-only
npm run test:assistant -- --scheduled-materials-chapter-only
npm run test:assistant -- --scheduled-materials-retry-only
npm run test:assistant -- --scheduled-materials-denied-only
npm run test:assistant -- --scheduled-materials-limited-only
npm run test:assistant -- --scheduled-materials-deadline-only
npm run test:assistant -- --scheduled-materials-deadline-quiz-only
npm run test:assistant -- --stale-offer-only
npm run test:assistant -- --quick-tools-only
npm run test:assistant -- --bar-clock-only
npm run test:assistant -- --shared-clock-only
npm run test:assistant -- --bar-external-only --wait-for-pulse
npm run test:assistant -- --shared-panel-only
npm run test:assistant -- --circle-only
npm run test:assistant -- --companion-return-only
npm run test:assistant -- --future-agenda-only
npm run test:assistant -- --course-practice-only
```

The `Ctrl+Shift+Space` shortcut (`Command+Shift+Space` on macOS) is optional
and can be enabled from the tray or app menu. Reminders are checked while the
app is running, including when the full window is closed. They stop when the
app quits and do not wake a sleeping computer.

## Running it

```bash
cd desktop
npm install
npm start
```

Point it at a local server instead of production:

```bash
IP_TARGET=http://127.0.0.1:3000 npm start
```

## Reminders and sign-in startup

Desktop reminders are checked by the running IntelliPlan process. Closing the
window hides it in the tray; choosing **Quit** exits the process and stops
reminder checks until IntelliPlan is opened again. In Settings, Windows and
macOS users can opt in to **Start IntelliPlan at sign-in**. This setting is off
by default and starts the app hidden to the tray. Linux sign-in startup is not
currently supported by this setting.

On macOS, automatic launch may require approval in System Settings → General →
Login Items. Reliable operation also requires the distributed app to be signed
and notarized; running an unsigned development build may not be permitted to
start automatically by macOS.

## Building installers

```bash
npm run dist:win      # x64 NSIS installer + ARM64 portable ZIP
npm run dist:mac      # dmg + zip (Intel, Apple Silicon)
npm run dist:linux    # AppImage, deb, rpm (x64, arm64)
```

Each platform's installers must be built on that platform (or in CI with
the matching runner) — electron-builder cannot produce a signed macOS build
from Windows.

## Checking an overlay build

Use Node 24 and Python with Flask on the PATH. The Electron tests use
temporary profiles, synthetic study data and the repository's request guard.
From the desktop directory on Windows, run these checks.

```powershell
npm ci
npm test
npm run test:release
npm run verify:package -- dist/win-unpacked/resources/app.asar
npm run test:release -- dist/win-unpacked/resources/app.asar
```

The last two commands require a build. The verifier compares source bytes,
the tray icon, the entry point, version and updater dependencies. The smoke
runner loads the selected archive in the test Electron runtime. It checks
setup, background reminders, browser pairing, guided practice, scheduled
materials, review and rescheduling. The Windows release job also installs
the NSIS package on its disposable runner before checking the archive.

## Publishing a release

Tag it. `.github/workflows/desktop-release.yml` builds all three platforms
on their own runners and attaches the installers to a GitHub Release.

```bash
npm version patch --no-git-tag-version   # bump desktop/package.json
version=$(node -p "require('./package.json').version")
git add package.json package-lock.json
git commit -m "chore(desktop): $version"
git tag -a "desktop-v$version" -m "IntelliPlan desktop $version"
git push origin main "desktop-v$version"
```

The tag prefix matters: `desktop_releases.py` only considers tags starting
`desktop-v`, so a web or extension tag is never mistaken for an app build.

The website picks the release up on its own — `/download` reads the latest
release from the GitHub API and lists whatever assets it finds, so there is
nothing to update by hand and no filenames to keep in sync. A platform that
failed to build is simply absent from the page rather than a dead link.

Four fields in `package.json` are load-bearing for packaging, all of which
this project has been bitten by:

| Field | Why |
|---|---|
| `homepage` | deb and rpm refuse to build without it |
| `author.email` | becomes the deb/rpm maintainer field; also required |
| `repository` | electron-builder warns and cannot infer the publish target |
| `build.publish` | without a provider, update-info generation dereferences null |

## Windows targets, and the ARM64 installer that does not work

Windows ships **one NSIS installer, x64 only**, plus an **arm64 zip**. That
looks like a downgrade and is deliberate.

electron-builder 26.15.3 cannot produce a working ARM64 NSIS package. The
installer builds, runs, exits 0, and reports success — while writing every
`.pak`, locale and `app.asar` and silently omitting `IntelliPlan.exe` and
all eight DLLs. Users got a Start Menu shortcut pointing at a file that was
never installed ("Windows is searching for IntelliPlan.exe"). This shipped
in 1.0.0.

What was ruled out, so nobody repeats it:

| Suspect | Verdict |
| --- | --- |
| Truncated or corrupt payload | No. `7za l` shows all 76 files / 370 MB present, and `7za e` extracts the 214 MB exe intact. |
| Windows Defender | No. Zero detection events during install; manually extracted copies of the same binaries persist. |
| Disk space, Controlled Folder Access, third-party AV | No. 39 GB free, CFA off, Defender only. |
| Written then deleted | No. Polling the directory every 700 ms during install shows `IntelliPlan.exe` never appears at all. |
| `${IsNativeARM64}` misdetecting the CPU | No. A probe built with the bundled NSIS returns `IsNativeARM64=TRUE`, `nativeArch=0xAA64`. |
| `nsis.useZip: true` as a workaround | Worse. The installer hangs indefinitely, zero files written. |

The x64 installer works correctly **on ARM64 hardware**, verified by
installing and running it on a Snapdragon X1E80100. Windows' x64 translation
covers the gap at some cost in speed, and the arm64 zip is there for anyone
who wants the native binary and can live without shortcuts or auto-update.

Revisit when electron-builder fixes ARM64 NSIS: restore `arm64` to
`build.win.target[0].arch` and drop the zip.

The `portable` target was removed at the same time. It shared `artifactName`
with the NSIS target, so it never appeared in a release at all.

**The build now smoke-tests its own installer.** `.github/workflows/desktop-release.yml`
installs the result to a temp directory and fails the job unless
`IntelliPlan.exe` and at least one DLL are actually there. An installer that
lies about succeeding must not be publishable again.

## Code signing

Builds are unsigned by default: there is no certificate in this repo, so
CI resolves to no signing flags and sets
`CSC_IDENTITY_AUTO_DISCOVERY=false` to stop electron-builder hunting the
runner's keychain for an identity that is not there. `/download` tells
students what SmartScreen and Gatekeeper will do about that, which is the
honest alternative to a scary warning they were not expecting.

Signing turns on by adding repository secrets. The workflow reads them and
signs; nothing else changes. Nothing here needs a code change.

### Windows — what actually silences SmartScreen

The warning is not about *whether* the file is signed. SmartScreen scores
the **reputation** of the certificate that signed it, and an unknown
certificate scores the same as no certificate until enough people have
installed past the warning anyway. So the choice is about which route
starts with reputation:

| Route | Cost | SmartScreen |
| --- | --- | --- |
| **Azure Trusted Signing** | ~$10/month | Trusted immediately. The one to pick. |
| EV certificate | $300–600/yr | Trusted immediately, but the key lives on a hardware token a CI runner cannot hold. |
| OV certificate (`.pfx`) | $200–400/yr | Signed, but still warns until reputation builds. Buys little over unsigned. |

Azure Trusted Signing requires an Azure subscription and identity
validation — an organisation needs three years of verifiable history, and
an individual validates against government ID. Then create a Trusted
Signing account and certificate profile, register an app registration with
the *Trusted Signing Certificate Profile Signer* role, and set:

| Secret | Value |
| --- | --- |
| `AZURE_CODE_SIGNING_ACCOUNT` | Trusted Signing account name |
| `AZURE_CODE_SIGNING_PROFILE` | Certificate profile name |
| `AZURE_CODE_SIGNING_ENDPOINT` | Region endpoint, e.g. `https://eus.codesigning.azure.net` (optional, defaults to East US) |
| `AZURE_CODE_SIGNING_PUBLISHER` | Publisher name on the certificate (optional) |
| `AZURE_TENANT_ID` / `AZURE_CLIENT_ID` / `AZURE_CLIENT_SECRET` | App registration credentials |

For a plain `.pfx` instead, set `CSC_LINK` (base64 of the file, or a URL)
and `CSC_KEY_PASSWORD`. Read the table above first — an OV certificate
does not stop the warning.

### macOS

`CSC_LINK` and `CSC_KEY_PASSWORD` hold the Developer ID Application
certificate. Gatekeeper also wants the app notarised, which is a second
credential: set `APPLE_ID`, `APPLE_APP_SPECIFIC_PASSWORD`, and
`APPLE_TEAM_ID` and the workflow adds `-c.mac.notarize=true`. Signing
without notarising still warns, so set all four or none.

### Checksums

Every release carries `SHA256SUMS.txt` covering the platforms that built.
It is not a substitute for signing — anyone who can replace the installer
can replace the checksum file — but it does let someone confirm a download
arrived intact, and it is the only integrity signal an unsigned build has.

## Google sign-in

Google refuses to run OAuth inside an embedded browser view, and enforces
that hardest against supervised Family Link accounts — which is a large
share of the students this app exists for. The window therefore never
shows Google's sign-in page. `accounts.google.com` is not in the internal
allowlist, and a click on the site's own "Sign in with Google" link is
intercepted by URL in `attachNavigationGuards`, so the website's login
template needs no knowledge of the desktop client.

The round trip:

1. `startGoogleSignIn()` invents a PKCE verifier, keeps it in memory, and
   opens `<origin>/login/google?desktop=<challenge>` in the **system
   browser**.
2. The browser completes Google's flow against the website as normal.
3. The callback sees the stored challenge, mints a one-time code, and
   redirects to `intelliplan://auth?code=…`.
4. The app redeems the code at `POST /api/desktop/auth/exchange`, sending
   the verifier. The request runs as a `fetch` inside the window so the
   session cookie lands in the jar the app actually browses with.

Any local program can register `intelliplan://`, so the code on that deep
link must be assumed readable by a hostile app. It is only half a
credential: redeeming also needs the verifier, which never leaves the
process. Codes are single-use, expire in two minutes, are stored only as
SHA-256, and a code presented with the wrong verifier is burned rather
than left live. The rules live in `desktop_auth.py`, tested in
`tests/test_desktop_auth.py` and `tests/test_desktop_auth_exchange.py`.

The app claims the `intelliplan://` scheme itself on every start rather
than relying on the installer, since sign-in now depends on that handler
existing.

## Icons

`build/` is electron-builder's `buildResources` directory: it reads
`icon.png` from there to brand the executable and installer, and then
deliberately does **not** copy it into the app. The runtime needs the same
images for the window and the tray, so `extraResources` ships a copy beside
`app.asar` and `iconPath()` checks `process.resourcesPath` first.

Without that the failure is quiet and easy to miss in development, where
`build/` is right there on disk: installed copies fall back to Electron's
default icon and `createTray()` returns early, taking the tray feature with
it.

## Security posture

The renderer is sandboxed: `contextIsolation: true`, `nodeIntegration:
false`, `sandbox: true`. It reaches the main process only through the three
functions in `src/preload.js`.

Two decisions worth knowing about:

- **No generic IPC channel is exposed.** A bridge that forwards arbitrary
  channel names from page script is the usual route to remote code
  execution in an Electron app. `notify()` accepts a title, a body, and a
  same-app path — a full URL is rejected, so page script cannot ask the
  main process to navigate the window somewhere else.
- **Navigation is pinned to the app's origin.** Anything else opens in the
  system browser. This keeps a stray link out of the application shell, and
  it is also required for Google sign-in, which refuses to run in an
  embedded view.

Permission requests are answered with an allowlist (notifications, media
for the focus check-in, fullscreen, sanitised clipboard writes); everything
else is denied without prompting.

## Known limitations

- **Not code-signed yet.** Windows SmartScreen and macOS Gatekeeper warn
  until the certificates above are configured. The CI plumbing is done —
  what is missing is the credentials, not the code.
- **No auto-update yet.** `electron-updater` fits the existing
  electron-builder config, but it needs a release feed to publish to.
- Icons are the 512px PWA icon. Platform-native `.icns` and `.ico` sets
  would render more crisply at small sizes.
