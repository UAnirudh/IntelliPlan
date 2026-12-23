# Prochoro partner integration

IntelliPlan currently links to the public Prochoro website and app. The site serves three original examples from intelliplan/services/prochoro.py. No API client, account linking, or result sync is active.

## First integration

Ask the site owner for a documented, approved read-only feed of public preview questions, attribution requirements, content rights, supported subjects, token scope, rate limits, cache lifetime and a test environment. Agree on campaign labels and how to measure aggregate visits and completed registrations. Referral links alone cannot establish whether someone signed up.

Implement PreviewSource.snapshot using a local cache populated by a server-side job once access is granted. Map approved records to Question, with three distinct answer choices and a zero-based correct index. Keep credentials in the server secret store. Reject stale or invalid batches and use the local examples if unavailable. Test the approved fixture and failure cases before enabling the adapter on either page.

## Boundaries

Keep authentication on Prochoro. Do not forward IntelliPlan sessions, user IDs, grades, answers, or calendar data. Account linking or progress sync would require a separate partner agreement, explicit opt-in, appropriate age controls, revocation and deletion flows. Do not infer private endpoints from the public app.
