# IntelliPlan Study Companion

This browser extension brings Active Study, assignments, and the tutor into Chrome or Edge.

For development, run `npm ci`, `npm run typecheck`, `npm test`, and `npm run package` from this directory. The unpacked extension is `dist/` and the ZIP is `artifacts/IntelliPlan-Study-Companion-0.1.0.zip`.

To test locally, open `chrome://extensions` or `edge://extensions`, enable Developer mode, choose Load unpacked, and select `dist/`. This ZIP is not a Chrome Web Store installation.

Sign in with an IntelliPlan email and password. Browser sign-in also requires an approved extension ID configured on the server. Never enter a Canvas password or API key into the extension.

Scheduled starts require the browser to remain able to run extensions. Alarms do not wake a sleeping computer. The extension has not yet been reviewed for store publication.

Open **Synced session** to follow a session on the same IntelliPlan account
in the desktop Study Bar or on the web. The companion checks on opening,
when you return, and every 30 seconds while the view is visible. It shows
the last recorded time. These checks do not start a timer, change the
session, or control browser tabs.

To link one desktop installation, choose **Connect browser** in IntelliPlan's
desktop tray menu. With the same account signed in on the web and in the
companion, choose **Pair desktop**, select the computer, and compare the
six digits before approving. Open **Pair desktop** again to check status or
disconnect. Browser pairing needs a server-approved extension ID and the SQL
pairing routes. Pairing alone does not grant access to other sites.

### Site reminders

During a synced session, open **Desktop connection** and check the connection.
Select one Focus Shield site, choose **Enable reminders**, and approve the
browser permission for that HTTPS site and its subdomains. Every 30 seconds
the companion checks that the same session is running before checking the
active tab of the most recently focused browser window. The extension sends
only the pair ID in its check, never the tab URL. A matching site can prompt
a notification at most once every five minutes. No tabs close.

**Pause 10 min** clears the current notice and skips reminder lookups for
ten minutes without changing the study timer. **Resume reminders** ends
the pause early. The next check verifies the session and permission before
reading the active tab again. While paused, the site grant remains in place
until checks resume or you choose **Stop reminders**.

**Stop reminders** ends the local check. Pausing, finishing, starting a break,
losing access or losing connectivity stops reminders at the next check.
Enable them again after resuming. Browser site permissions may persist after
a browser shutdown and can be reviewed in the browser's extension settings.
