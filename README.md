# Stratabase Trades Hub

Everyone logs in with their email and a PIN they choose from a personal link. Trades see only the properties they've been given. On each property they get the key safe code (every reveal is logged), photos, a map, the emergency info and job notes. Staff manage properties, trades and access from a desktop layout. Changes to access apply straight away.

**How it's built:** plain HTML, CSS and JavaScript, so there's no build step and nothing to install. It uses three services:
- **GitHub** holds the code.
- **Vercel** puts it online.
- **Supabase** handles logins, the database, photos and live updates.

I chose plain files over Next.js because you can edit them directly in GitHub, and Vercel serves them as they are.

All the security lives in the database (Supabase "Row Level Security"), not just in the screens. Even someone poking at the site with developer tools can't read a property they haven't been given, read a code without it being logged, or change a code.

---

## What's in the folder

```
index.html            the page shell
manifest.json         makes it installable on a phone home screen
vercel.json           security headers for Vercel
css/styles.css        all the styling
icons/                placeholder logo: swap for the Stratabase logo (same file names)
js/config.js          ← your Supabase URL and key go here
js/app.js             logins, menu, page routing, live updates
js/supabase.js        connection to Supabase
js/ui.js              shared helpers (formatting, dialogs, photos, CSV)
js/views/             one file per area: login, properties, property page, trades, import, admin pages
supabase/setup.sql    the database setup script, which you run once
```

---

## Setup (about 30 minutes, once)

### 1. Create the Supabase project
1. Go to **supabase.com**, sign up (GitHub login is easiest), then click **New project**.
2. Name it `stratabaseportal`, set a strong database password (save it in your password manager) and set the **Region to Sydney (ap-southeast-2)**.
3. Wait a minute or two for it to finish setting up.

### 2. Run the setup script
1. Open `supabase/setup.sql`. At the very bottom, replace `DADS-EMAIL@example.com` and `CHARLIES-EMAIL@example.com` with their real emails. Dad becomes the main admin and Charlie becomes staff.
2. In Supabase, open **SQL Editor** (left menu), click **New query**, paste in the whole file and click **Run**.
3. You should see "Success. No rows returned." If you get an error, copy it to Claude.

### 3. Connect the site to Supabase
1. In Supabase, go to **Project Settings → API** (on some versions it's **Data API** or **API Keys**).
2. Copy the **Project URL** and the **anon / public** key.
3. Paste them into `js/config.js`. These two values are meant to be public: the database rules protect the data, not the key. **Never** put the `service_role` key in the site.

### 4. Set up PIN login (no emails needed)
Supabase never sends emails. Each person gets a **personal link** that you send yourself, from any email or text app:

1. Run `supabase/002_pin_login.sql` in the SQL Editor (after `setup.sql`).
2. Deploy the server function in `supabase/functions/pin-login` (Edge Functions → Deploy new function, name `pin-login`, **turn off "Verify JWT"**, paste in `index.ts`).
3. In **Authentication → Sign In / Providers**, turn **off** "Allow new users to sign up", so the only way in is a personal link.

How it works:
- An admin adds a person, then clicks **Personal link** and copies the ready-made message.
- The person opens the link and chooses a 4 or 6 digit PIN. The link works once and expires after 14 days.
- After that they log in with **email + PIN** and stay logged in on that device.
- Every 5 wrong PINs locks the login: 15 minutes at first, then longer each time, up to 24 hours. A new link unlocks it.
- **Reset PIN** wipes a forgotten or leaked PIN and gives you a new link to send.
- PINs are stored scrambled (bcrypt), so nobody, including admins, can see them.

### View as (main admins only)
**Accounts** (in the menu for main admins) lists every login. **👁 View as** switches you into that person's account so you see exactly what they see and can act for them. A yellow bar shows while you're in someone else's account; tap **Back to my account** to return without your PIN.
- Anything you do while viewing as someone is recorded as "Pete (by Tom)" in the audit log, notes and jobs, so the history stays honest.
- It doesn't log the person out of their own phone.
- Every View as session is listed at the bottom of the Accounts page.
- Setup: run `supabase/003_view_as.sql`, and deploy `supabase/functions/view-as` (Verify JWT **on**).

### Jobs (job requests)
**Jobs → + New job** (or **+ New job** on a property or trade profile): pick the property and trade, describe the work, set Normal/Urgent and an optional due date. It appears in the trade's app straight away, at the top of their home screen, and you get a ready-made message to text or email them.
- The trade can **Accept** it, then **Mark complete** with a note plus **after** (and optional **before**) photos. The note and photos also go on the property's job notes. Completed jobs have a **📷 Add photos** button so the trade, or an admin, can add more later (setup: `supabase/008_job_photos.sql`).
- **Photos when creating a job (optional):** the New job form has a **📷 Photos for the trade** picker, so you can show the damage, the leak or where the shut-off is. The trade sees them under **Photos from the office** on the job before they head out, and the job email mentions them. Admins can add more or delete them from the job page. Setup: run `supabase/010_job_request_photos.sql`, then redeploy `supabase/functions/send-email` (Verify JWT **on**) for the email line.
- Jobs stay open until completed. Overdue jobs are flagged. Admins can edit, cancel, reopen or delete them.
- The job page shows any time the trade logged at that property while the job was open.
- The old en route / on site / finished tracking is now called **Time log**.
- **Who gets it:** each person on a trade's page (**People & logins**) has a name, mobile and email. When you create a job, or tap **Message trade**, tick one person or everyone. Everyone at that trade still sees the job in their app. Setup: run `supabase/011_people_mobiles.sql`, then redeploy `supabase/functions/send-email` (Verify JWT **on**).
- Setup: run `supabase/004_job_requests.sql`.

### Notifications (optional, per device)
Tap the **bell** in the top bar to turn notifications on or off for the device you're using. Trades get one when the office sends them a new job (only the people ticked under **Send to**). Main admins and staff get one when a trade accepts or completes a job. Signing out turns them off on that device.
- **iPhone:** the hub has to be on the Home Screen first (Safari → Share → **Add to Home Screen**), then opened from there.
- Setup: run `supabase/012_notifications.sql`, then deploy `supabase/functions/push` (Verify JWT **on**). The function makes its own keys the first time it's used.

### Time on jobs (trades)
Each open job has its own **Heading there → I'm on site → Finished** buttons, so travel and on-site time are logged against that job. After **Finished** the trade picks **Job complete** or **Coming back later**. A job with several visits adds them all up under **Time on this job**. Property pages still have the buttons for visits that aren't linked to a job. Admins see every visit under **Jobs → Time log**, where each visit shows its job and has an **Edit** button to fix or delete its times. On a job, admins can also run the timer for the trade if the trade forgets; those visits are marked "by [admin]". The **Status ▾** menu on a job sets it to New, Accepted, Completed or Cancelled.

### My timesheet (staff and admins)
Search a property, or type another task such as "Admin", and tap **Start**. If the property has open jobs, it asks which one the time is for. You can **Pause** or **Resume**, then **Stop** and write what you did. The timer survives closing the app or switching devices. Each day shows total hours, time per property or task, and every entry, each with **Edit** and **Delete** buttons. You can also add time by hand, **Copy day summary**, or **Download week (CSV)**. Main admins can switch **Viewing** to see anyone's timesheet.
- Setup: run `supabase/005_job_time_and_timesheets.sql`, then `supabase/006_admin_job_timer.sql`.

### Audit log
Records key safe code reveals and changes, jobs (created, edited, accepted, completed, cancelled, reopened, deleted), every step when an admin runs a trade's timer, admin edits or deletions of visit times, and View as sessions. Filter by type, trade or property. Deleting a job that has time logged asks whether to delete that time too, or keep it as visits without a job.
- Setup: run `supabase/007_job_audit.sql`.

### Hub email (Microsoft 365)
When connected, the hub emails personal PIN links and new jobs automatically from **trades@stratabase.au**. Copies go in its Sent Items, and replies land in its inbox. Until it's connected, everything falls back to copy-and-paste messages.

**Only that one account:** the hub uses Microsoft's *delegated* permission, which means it can only act as the account that signed in to approve it. The sign-in step also refuses any account other than trades@stratabase.au.

**Setup:**
1. A Microsoft 365 admin registers the app at **entra.microsoft.com → Applications → App registrations → New registration**:
   - Name: `Stratabase Trades Hub email`
   - Who can use it: *Accounts in this organizational directory only*
   - Redirect URI: platform **Web**, `https://vjrmexyspdmbkqlagviz.supabase.co/functions/v1/ms-callback`
2. Under **API permissions → Add a permission → Microsoft Graph → Delegated permissions**, tick **Mail.Send** and **offline_access** (User.Read is already there). Click **Add**, then **Grant admin consent**. Don't use *Application permissions*.
3. Under **Certificates & secrets → New client secret** (24 months), copy the **Value**. Also copy the **Application (client) ID** and **Directory (tenant) ID** from Overview.
4. Put them in Supabase → Edge Functions → Secrets as `MS_CLIENT_ID`, `MS_TENANT_ID` and `MS_CLIENT_SECRET`.
5. In the hub, go to **Team → Hub email → Connect trades@stratabase.au** and sign in as trades@stratabase.au.
6. Make a new client secret before the old one expires. If the hub says the sign-in expired, a main admin clicks **Reconnect**.

Server functions: `supabase/functions/send-email` (Verify JWT **on**) and `supabase/functions/ms-callback` (Verify JWT **off**). Database: `supabase/009_hub_email.sql`. Only staff can send, recipients always come from the hub's own records, and every email is recorded in the audit log.

### 5. Put the code on GitHub
1. On **github.com**, click **New repository**. Name it `stratabaseportal` and set it to **Private**.
2. Click **uploading an existing file**, drag in everything inside this folder (keep the folders), then click **Commit changes**.

### 6. Put it online with Vercel
1. On **vercel.com**, click **Add New → Project**, then **Import** the `stratabaseportal` repo.
2. Framework preset: **Other**. Leave the build settings empty and click **Deploy**.
3. Copy the web address it gives you (e.g. `stratabaseportal.vercel.app`). You can add a custom domain later under Settings → Domains.

No environment variables are needed. The two public values live in `js/config.js`, which keeps this a plain site with no build step.

### 7. Tell Supabase the site's address
In Supabase, go to **Authentication → URL Configuration** and set **Site URL** to your Vercel address (e.g. `https://stratabaseportal.vercel.app`).

### 8. First login
Open your personal link, choose a PIN, and you're in. From there:
1. **Trades → + Add trade.** Fill in the details and their login email, then copy their personal link and send it to them.
2. **Properties → Import ▾ → Download template**, fill it in, then **Import ▾ → Upload file** to load the property list.
3. Give access either way: open a **property** and tick trades under **Trade access**, or open a **trade's profile** and tick properties under **Property access**. The profile has search, "Tick all shown" and end dates.
4. **Team → + Add staff** to add staff or other main admins (only a main admin can do this), then send each person their link.

**On the phone:** open the site in Safari, tap Share → **Add to Home Screen**. In Chrome on Android, use the menu → **Install app**.

### 9. Add the logo later
Replace these files, keeping the same names:
- `icons/favicon.svg`: the browser tab icon and the logo in the top bar
- `icons/icon-192.png` and `icons/icon-512.png`: square PNGs
- `icons/apple-touch-icon.png`: 180×180 PNG for iPhone home screens

---

## Test checklist (do this before giving trades access)

Use two browsers, or one normal and one private window. Log in as an admin in one and as a test trade in the other. Use a second email of your own as the trade, and open its personal link in the other window.

- [ ] The trade sees **only** the properties ticked for them, and the search works.
- [ ] Untick a property for the trade: it disappears from their list within a few seconds, without refreshing.
- [ ] Re-tick it with an end date of today: it disappears by itself after midnight.
- [ ] As the trade, open a property you **didn't** give them by pasting its link (`/#/p/<id>` copied from dad's browser): it shows "No access".
- [ ] As the trade, tap **Reveal code**. In dad's **Audit log** the reveal appears with the trade's name and time.
- [ ] The trade has no Edit button, no Change code button and no Trades, Audit or Team menu.
- [ ] The trade taps **Heading there → I'm on site → Finished**. Dad sees them in "On site now" while they're there, then the job with travel time, on-site time and estimated cost under **Jobs**.
- [ ] The trade adds a note with before and after photos. Dad can see it and delete it; the trade can't delete it.
- [ ] Switch off the trade's login (Trades → their profile → Switch off): they lose access immediately.
- [ ] Log in as Charlie (staff): Charlie can manage properties, trades and access, but has no "+ Add staff" button and can't remove dad.
- [ ] Type a wrong PIN 5 times: the login locks, and the profile shows "Locked".
- [ ] Open a personal link a second time: it says the link has been used.

---

## Notes for later features

- Each screen lives in its own file in `js/views/`. To add a page, write a function there and add a line to the route list at the top of `js/app.js`.
- Database changes: add new tables in a new SQL file and always turn on Row Level Security with policies, copying the patterns in `setup.sql`.
