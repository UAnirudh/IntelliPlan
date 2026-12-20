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
pairing routes. It does not grant permission to inspect or close tabs.
