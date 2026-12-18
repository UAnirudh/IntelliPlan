# Automations setup — reminders and lifecycle email

Notification reminders run inside the web process every 60 seconds by
default (`NOTIFICATIONS_INPROCESS_CRON=1`). A database lease makes sure only
one web worker performs each sweep. An external scheduler can also call the
HTTP endpoints below as a backup, or take over if the in-process ticker is
disabled. The web service and database must remain available for reminders
to be evaluated and delivered.

## 1. Environment

| Variable | Required for | Notes |
|---|---|---|
| `CRON_SECRET` | external calls to the endpoints below | Any long random string. Required when an external scheduler calls a cron endpoint. |
| `NOTIFICATIONS_INPROCESS_CRON` | notification ticker | Defaults to `1`. Set to `0` only when an external scheduler is driving `/cron/notifications`. |
| `NOTIFICATIONS_TICK_SECONDS` | notification ticker | Defaults to `60`; controls reminder sweep cadence. |
| `RESEND_API_KEY` | all email | Without it (and without SMTP) `_send_email` logs the message and reports failure. |
| `RESEND_FROM` | all email | e.g. `IntelliPlan <noreply@intelliplan.tech>`. The domain must be verified in Resend. |
| `MARKETING_POSTAL_ADDRESS` | **feedback + newsletter only** | CAN-SPAM. The marketing gate *refuses to send* without it. Welcome and onboarding are transactional and unaffected. |
| `MARKETING_REPLY_TO` | all email | Must be a mailbox that receives. Replies to a no-reply From go nowhere. |
| `SUPPORT_EMAIL` | all email | Falls back to `MARKETING_REPLY_TO`. |
| `FEEDBACK_AFTER_DAYS` | feedback email | Defaults to `7`. |
| `APP_BASE_URL` | links in email | Must be the public https URL, or every link in every email points at localhost. |

Generate a secret:

```bash
python -c "import secrets; print(secrets.token_urlsafe(32))"
```

## 2. Check it before wiring the schedule

There is a preflight endpoint that answers "can this actually send right
now", including asking Resend whether the sending domain is verified. Sign
in as an admin and open:

```
/api/admin/email/preflight
```

Every check returns `ok`, `warn`, or `fail` plus the single action that
fixes it. Get to no `fail` before scheduling anything.

## 3. The endpoints

All accept `GET` or `POST`, and all read the same `CRON_SECRET` under
either header name — `X-Cron-Secret` or `X-Cron-Token`, whichever you
prefer. They also accept `?secret=…` as a fallback for schedulers that
cannot set a header, though a header is better: query strings reach access
logs.

(The two header names are historical. They used to be per-endpoint, which
meant using the wrong one returned an auth error and sent you looking at
the secret. Both work everywhere now.)

| Endpoint | Cadence | What it does |
|---|---|---|
| `/cron/notifications` | optional backup, every 5–15 min | Sweeps for due events and delivers queued reminders (push, SMS, email). The in-process ticker handles this by default. |
| `/cron/send-reminders` | every 15–30 min | The direct assignment-reminder path. |
| `/cron/lifecycle-emails` | daily | Welcome backstop, onboarding day 2/4/7, the one-week feedback ask, and weekly draft nudges. |
| `/cron/weekly-newsletter` | Mondays, 08:00–09:00 Pacific | Sends the weekly study note only to accounts with current weekly consent, valid age, and no suppression. |
| `/cron/autopilot` | **runs in-process, every 4 h** | Autopilot for every student with a live plan: missed work gets new days, at-risk deadlines are protected, the student is notified. |
| `/cron/refit-followthrough-prior` | **runs in-process, daily** | Refits the population prior every new student's Follow-Through model starts from. |

### Autopilot and the prior refit schedule themselves

These two don't need an external scheduler. Like the notification ticker, they
run inside the web process (`followthrough_glue.start_scheduler`), guarded by
a lease row each in `cron_leases`. One gunicorn worker runs each job, and
because the lease expiry *is* the next due time, a deploy or restart neither
re-runs a job early nor skips it. The first run happens a minute or two after
the first boot.

| Variable | Default | Effect |
|---|---|---|
| `AUTOPILOT_INTERVAL_HOURS` | `4` | How often autopilot sweeps every plan. |
| `PRIOR_REFIT_INTERVAL_HOURS` | `24` | How often the population prior is refit. |
| `FOLLOWTHROUGH_INPROCESS_CRON` | `1` | `0` hands both jobs to an external scheduler; call the endpoints above with `CRON_SECRET` instead. |

`CRON_SECRET` is only needed if you call the endpoints yourself. The
`followthrough_engine` flag still gates both: flag off, the sweep finds no
students.

All four are safe to run more often than listed. Each owns its own
deduplication key, so a double fire sends nothing extra.

### `/cron/lifecycle-emails` in detail

One call runs four sweeps in order:

1. **welcome** — once per account, ever. A backstop only: the welcome now
   fires at signup, so this catches accounts created while the mailer was
   down (their ledger row is left `failed`, which is what makes them
   candidates again).
2. **onboarding** — at most one step per account per run. Day 2 "connect
   your school", day 4 "make a plan", day 7 "run a session". Each step
   checks the account's real state first and is dropped, not deferred, if
   its goal is already met.
3. **feedback** — at the one-week mark, and only for accounts with real
   activity. Asks one question and accepts a direct reply.
4. **drafts** — at most one per account per ISO week, only when that
   account has unfinished work.

The web worker also checks for weekly unfinished-work emails daily. A database
lease coordinates workers, and this check shares the same weekly send ledger
as the external endpoint. Set DRAFT_EMAIL_INPROCESS_CRON=0 if your external
scheduler handles the full lifecycle sweep.

One sweep failing does not stop the others.

## 4. Firing one by hand (Windows / PowerShell)

Do this first, before scheduling anything — it proves the secret and the
header are right.

Two things bite here, and they bite together:

**`curl` is not curl.** In PowerShell `curl` is an alias for
`Invoke-WebRequest`, whose `-H` takes a hashtable, not a string. A bash
curl line pasted into PowerShell fails at parameter binding before any
request is sent:

```
Invoke-WebRequest : Cannot bind parameter 'Headers'. Cannot convert the
"X-Cron-Token: " value of type "System.String" to type "System.Collections.IDictionary".
```

Use `curl.exe` — the real binary — or a native cmdlet.

**`$CRON_SECRET` is empty on your machine.** `.env` is read by the app at
runtime; it is not exported into your shell. In PowerShell the prefix is
`$env:`, and even then it is only set if you set it. Note the empty value
after the colon in the error above — that is this, not a header problem.

The secret lives on the host (Railway/Render), so for a local test either
paste the literal value or set it for the session first:

```powershell
$env:CRON_SECRET = "paste-the-real-secret-here"
```

Then either of these works:

```powershell
curl.exe -fsS -X POST -H "X-Cron-Secret: $env:CRON_SECRET" https://intelliplan.tech/cron/notifications
```

```powershell
Invoke-RestMethod -Method Post -Uri "https://intelliplan.tech/cron/notifications" -Headers @{ "X-Cron-Secret" = $env:CRON_SECRET }
```

`Invoke-RestMethod` is the better one on Windows: it parses the JSON reply
into an object instead of printing a blob.

The same shape works for every endpoint:

```powershell
curl.exe -fsS -X POST -H "X-Cron-Secret: $env:CRON_SECRET" https://intelliplan.tech/cron/lifecycle-emails
```

A healthy notifications reply looks like:

```json
{"status":"ok","swept":{"queued":0,"users":2},
 "delivered":{"sent":0,"skipped":0,"failed":0,"expired":0,"dead":0}}
```

## 5. Scheduling it

### Railway

The production project has a dedicated `weekly-newsletter` cron service.
Its start command runs `python scripts/run_weekly_newsletter_cron.py` and
its schedule is `0 16 * * 1` (Monday 16:00 UTC, which is 08:00 Pacific
Standard Time / 09:00 Pacific Daylight Time). Railway schedules in UTC and
may start a few minutes after the scheduled time. The service reads
`CRON_SECRET` through a Railway reference to `web`; the production URL is
fixed in the runner, so the secret is never sent to an environment-selected
host.

The app endpoint remains usable for an operator dry run:

```powershell
Invoke-RestMethod -Method Post -Uri "https://intelliplan.tech/cron/weekly-newsletter?dry_run=1" -Headers @{ "X-Cron-Secret" = $env:CRON_SECRET }
```

To inspect a delivery without sending, sign in as an admin and open
`/api/admin/newsletter/weekly-preview`.

Other Railway cron jobs run the command in a Linux container, so the bash
form is correct there — the PowerShell caveats above apply only to your own
machine:

```bash
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://intelliplan.tech/cron/lifecycle-emails
```

```bash
curl -fsS -X POST -H "X-Cron-Secret: $CRON_SECRET" https://intelliplan.tech/cron/notifications
```

Schedules: `*/10 * * * *` for notifications, `*/20 * * * *` for reminders,
`0 14 * * *` for lifecycle emails (14:00 UTC — pick an hour that lands
mid-afternoon for most of your users, not 3am).

### Render

**Cron Jobs** → new job, same curl command, same schedules.

### Anything else (cron-job.org, EasyCron, GitHub Actions, system crontab)

Any scheduler that can make an authenticated HTTP request works. With
system cron:

```bash
*/10 * * * * curl -fsS -X POST -H "X-Cron-Secret: REDACTED" https://intelliplan.tech/cron/notifications
*/20 * * * * curl -fsS -X POST -H "X-Cron-Secret: REDACTED" https://intelliplan.tech/cron/send-reminders
0 14 * * *   curl -fsS -X POST -H "X-Cron-Secret: REDACTED" https://intelliplan.tech/cron/lifecycle-emails
```

## 6. Verifying

Each endpoint returns a JSON summary of what it did:

```json
{"status":"ok","welcome":{"sent":0,"skipped":3,"failed":0,"reasons":{"already_sent":3}},
 "onboarding":{"sent":1,...},"feedback":{"sent":0,"skipped_inactive":2,...}}
```

`reasons` is where to look when something did not send. Common ones:

| Reason | Meaning |
|---|---|
| `already_sent` | The ledger has it. Working as intended. |
| `unknown_age` | No birth year on the account — the gate treats unknown age as a minor and refuses. |
| `under_13_no_parental_consent` | Waiting on the COPPA consent link. |
| `no_marketing_consent` | Feedback and newsletter only. The user never opted in. |
| `no_postal_address` | `MARKETING_POSTAL_ADDRESS` is unset. |
| `suppressed` | The user unsubscribed or a send hard-bounced. |
| `provider_failed` | Resend rejected it or is unreachable. The row stays `failed` and the next run retries. |

Refusals are JSON and say which of the two things went wrong:

| Status | Body says | Fix |
|---|---|---|
| 503 | `cron not configured` | `CRON_SECRET` is unset **on the server**. |
| 401 | `no cron secret was sent` | Your shell variable is empty. In PowerShell it is `$env:CRON_SECRET`, not `$CRON_SECRET`; `.env` is read by the app, never exported into your shell. |
| 401 | `that cron secret does not match` | Genuinely the wrong value. |
