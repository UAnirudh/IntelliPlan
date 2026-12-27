# Sample workspaces and partnership inquiries

## Access and lifecycle

Anyone can reach `/testdata`. The student form requires a signed-in, active
IntelliPlan account subject to normal session and privacy checks. Only the
admin panel's **Test data access** link opens code management. Every operation
there uses the existing administrator check.

The defaults are seven days (UTC) and one redemption. Zero removes the
corresponding limit. Each code contains 32 random bytes. Only a unique SHA-256
digest persists. Copy the one-time reveal before leaving. If the response is lost,
check the admin list by issuer, creation time and ID, revoke the inaccessible
code and create another. Keep request bodies and response bodies out of proxy logs.
The ledger records issuer, revoker, timestamps and redeeming account IDs.

One workspace row per account is both the entitlement and the progress record.
Returning users go straight to their workspace. Submitting another code while
entitled leaves both the original workspace and the other code's quota alone.
A conditional quota update and workspace creation commit together. Retry by
visiting the page again after an interrupted request. If no workspace appears,
resubmit the code. Expiration and revocation close future admissions. They do
not remove existing access. Removing the entitlement removes its progress.
Account deletion also clears issuer and revoker references. Historical counts
stay consumed. A blocked session cannot use the page until account access resumes.

The week starts on the UTC redemption date. The existing priority scorer and
scheduler replan from synthetic assignments and the account's completed IDs.
Confirming reset clears those IDs and restores the same week. No sample data
enters manual tasks, linked accounts, imported grades, schedules or notification
feeds. Leaving this page returns to ordinary account data. Connect real school
accounts separately in Settings.

SQL startup registers both tables under the existing schema lock. The additive
migration is safe to repeat. Native MongoDB mode disables these operations
until it has equivalent transactional quota, account ownership and erasure
support. Verify the database migration on the intended SQL backend before use.
Flask-Limiter limits creation to 12 per minute and sample writes to 10 per
minute per client IP. Limits are per worker with in-memory limiter storage.
The code path has no mail or CAPTCHA dependency beyond existing authentication.

## Partnership form

Set the existing server-side `SUPPORT_EMAIL` to a single recipient and configure
either `RESEND_API_KEY` or the existing SMTP settings resolved by `_smtp_config`.
No recipient or provider means the page explains that contact is unconfigured.
Only a successful transport result displays confirmation. A provider failure
returns the escaped fields for retry. An ambiguous timeout could mean a retry
sends a duplicate. Messages go as plain text and the form creates no submission
records. The recipient mailbox and provider have their own retention settings.
The form allows five POST attempts per IP per hour.

## Trying the scheduler and Plani

In the sample workspace, choose the standard schedule, a daily 45-minute
window or a daily 90-minute window. Select a first step of 15, 25 or 45
minutes and choose **Replan**. Checked assignments are saved as completed.
The preview settings stay in the page URL. Visiting the plain /testdata path
restores the default windows without clearing progress. Reset clears progress
and returns to those defaults. The sample uses 7 AM on the redemption date
for both allocation and clock placement. The remaining minutes and reasons
show which work still needs time.

Plani's sample suggestion uses only the fictional priority ranking. In the
regular Command Center, **I have 15 minutes** uses the signed-in student's
ranked work subject to existing access checks. A student can also type
“I have 20 minutes. What should I do first?” with a whole number from 1 to
120. These shortcuts explain the ranking and suggest a starting step without
calling an AI provider, saving a schedule or writing a calendar event.
