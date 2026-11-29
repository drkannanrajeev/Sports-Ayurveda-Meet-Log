# Sports Ayurveda Meet Log (Vercel version)

Mobile-first data collection for Sports Ayurveda teams at a sports meet. The sport list has 44 events plus Other (edit `lib/lists.json` to change it). Each venue team signs in with a PIN, records clinical encounters and daily summaries, and every entry is saved to a database and added to a Google Sheet within seconds. The dashboard, the Excel/CSV export and the correction history all work from the same data.

- **Venue teams:** sign in with their venue PIN, record entries, edit or void their own venue's entries. Entries made without signal wait on the phone and send when the connection returns.
- **Coordinator:** signs in with the coordinator PIN, sees everything, edits any entry, sets venue names and dates, creates PINs, and manages the Google Sheet.
- **View only:** a PIN for officials who only need the dashboard.
- **No athlete names are collected.** The only link between visits is an optional made-up athlete code.

## What you need (all have free tiers)

1. A **GitHub** account (to hold the code)
2. A **Vercel** account
3. A **Postgres database** from Neon or Supabase
4. A **Google account** for the Sheet (no keys or service account needed with Option A)

Allow about 40 minutes the first time. Do this before the meet starts, then run one practice entry.

## Step 1. Put the code on GitHub

Create a new private repository and upload everything in this folder (leave out `node_modules`). If you use the command line:

```
git init
git add .
git commit -m "Sports Ayurveda Meet Log"
git branch -M main
git remote add origin https://github.com/YOUR-NAME/sports-ayurveda-meet-log.git
git push -u origin main
```

## Step 2. Create the database

**Neon (simplest):** neon.tech, create a project, copy the connection string (starts with `postgresql://`). Use the pooled connection string if offered.

**Supabase:** create a project, then Project Settings, Database, Connection string, choose "Transaction pooler", and copy it. Replace `[YOUR-PASSWORD]` with the database password.

You do not need to create tables. The app creates them the first time it runs.

## Step 3. Connect the Google Sheet

Create a blank Google Sheet named for the meet (sheets.google.com). Then connect it in ONE of two ways.

### Option A (recommended): Apps Script inside the sheet. No keys, works with school and office Google accounts

1. In the sheet, open **Extensions, Apps Script**.
2. Delete the sample code. Open `apps-script/Code.gs` from this project, copy everything, and paste it in.
3. Near the top, change the `TOKEN` line to a long random text of 20 or more letters and numbers, for example `TOKEN = 'k8Hs2LqW9xPz4RtY7vBn3Mc6'`. Keep a copy, because Vercel needs the same text. Press the **Save** icon.
4. Press **Deploy, New deployment**. Press the gear icon next to "Select type" and choose **Web app**. Set **Execute as: Me** and **Who has access: Anyone**. Press **Deploy**.
5. When asked, press **Authorize access**, pick your account, then **Advanced, Go to (project name) (unsafe), Allow**. This is your own script asking to edit your own sheet.
6. Copy the **Web app URL** (it ends in `/exec`). Test it: open it in a new browser tab. You should see "Sports Ayurveda sheet bridge is running." If it asks you to sign in, step 4's access was not set to Anyone.
7. In Vercel (Step 4) add `GOOGLE_SCRIPT_URL` (that web app URL) and `GOOGLE_SCRIPT_TOKEN` (the same text as in the script).

Later changes to the script: Deploy, Manage deployments, the pencil icon, Version: New version, Deploy. The address stays the same. If you change the token, change it in Vercel too and redeploy.

If your organisation does not offer "Anyone" as an access choice, this option is blocked. Use Option B with a personal Gmail account, or ask your Google admin to allow it.

### Option B: Google service account (only if your Google account allows creating keys)

1. Copy the sheet's address. The long code between `/d/` and `/edit` is the Sheet ID. You can also paste the whole address as the ID.
2. Go to console.cloud.google.com, create a project, then APIs and Services, Library, and **enable "Google Sheets API"**.
3. APIs and Services, Credentials, Create credentials, **Service account**. Give it any name. Skip the optional steps.
4. Open the new service account, Keys, Add key, Create new key, **JSON**. A file downloads. Keep it private. (Many organisations block this step; if so use Option A.)
5. Open that JSON file and copy the `client_email` value (it looks like `name@project.iam.gserviceaccount.com`).
6. In your Google Sheet press Share, paste that email, give it **Editor**, and untick "Notify".

## Step 4. Deploy on Vercel

1. vercel.com, Add New, Project, import the GitHub repository. Leave the framework as "Other". No build command is needed.
2. Before pressing Deploy, open **Environment Variables** and add these:

| Name | Value |
|---|---|
| `DATABASE_URL` | the connection string from Step 2 |
| `SESSION_SECRET` | 32 or more random characters (any password generator) |
| `ADMIN_PIN` | the coordinator PIN, 8 or more characters. Keep it private. |
| `GOOGLE_SCRIPT_URL` | Option A: the web app address ending in `/exec` |
| `GOOGLE_SCRIPT_TOKEN` | Option A: the same text as `TOKEN` in the script |
| `GOOGLE_SHEET_ID` | the sheet address. Needed for Option B. With Option A it only powers the "Open the sheet" button. |
| `GOOGLE_SERVICE_ACCOUNT_JSON` | Option B only: the entire contents of the downloaded JSON file |
| `CRON_SECRET` | any random text, 16 or more characters (for the nightly sheet repair) |

3. Press Deploy. When it finishes, open the address Vercel gives you.

If you change an environment variable later, redeploy (Deployments, the three dots, Redeploy).

## Step 5. First-time setup in the app

1. Sign in as **Coordinator** with `ADMIN_PIN`.
2. Settings: type the **meet name**, set the **first and last day**, and edit the venue list. It starts with 10 placeholder venues (Venue 1 to Venue 10) and the dates default to today and the next six days. Rename the venues, add more or remove the ones you do not need (a venue that already has entries cannot be removed). Press Save. Entries can be dated on any day: the Date box on the Record screen is a dropdown, with a date picker below it for days not in the list. Optionally enter registered athletes per sport so the dashboard can show injury rates per 100 athletes.
3. Settings, Venue PINs: press **Create PINs for all venues and view-only**. Write the PINs down, because they are shown once. Give each venue team its own PIN.
4. Settings, Google Sheet: press **Set up sheet**. This creates the Clinical, Daily and Summary tabs and checks that Google accepts the connection. If it fails, see "If the sheet will not connect" below.
5. Do a practice entry as a venue, check it appears in the sheet, then void it (it stays in the history, marked voided, and is not counted).

## If the sheet will not connect

- **Option A:** The message "The Apps Script did not answer correctly" means the web app is not deployed with access set to Anyone, or `GOOGLE_SCRIPT_URL` is not the address ending in `/exec`. "Wrong token" means the token in Vercel differs from the script. "Set TOKEN" means you have not changed the placeholder yet.
- **Option B:** "Permission denied" means the sheet is not shared with the service account email as Editor.
- Entries are safe in the database either way. After fixing it, press **Set up sheet** in Settings.

## How the Google Sheet works

- **Clinical** and **Daily** tabs: one row per entry, added or updated within seconds of saving. Columns match the Excel export. Corrections update the same row. Voided entries stay visible with Status "voided".
- **Summary** tab: formulas that total everything by venue, day, complaint, body region, sport and intervention. They update by themselves and ignore voided entries. Do not type in this tab.
- Do not edit the Clinical and Daily tabs by hand. The app is the source of truth, and the sheet is rewritten from the database every night (and whenever you press **Rewrite sheet from database**).
- If Google is briefly unavailable, entries are still saved. The coordinator sees a red "Sheet not updating" tag. The nightly job or the Rewrite button catches the sheet up.
- You can share the sheet with officials as View only, or copy the Summary tab into the official report.

## During the meet

- Venue teams open the address on their phone and choose "Add to Home Screen". After the first visit the page opens even with no signal.
- Each entry takes a few taps. A daily summary is one per venue, day and sport (several events can run at the same venue on the same day, such as PTMHSS Kodiyathur). Each team picks its sport and enters its own summary; saving again for the same sport replaces it. If two people enter the same sport at the same venue, agree on one person, because the last to save replaces the other. The form names the previous author before you save.
- The sport list matches the events on the official duty roster (Basketball is split into Boys and Girls, and the inclusive events are separate entries). Venue setting days are not a sport, so nothing is recorded for them.
- The dashboard's "Reporting status" grid shows which venues have not sent any daily summary for a day, and a table shows preventive and recovery totals by sport.
- If a PIN leaks or a phone is lost, create a new PIN for that venue. The old one stops working at once.
- Wrong entries: open the entry, Edit or Void. Every change is kept in the entry's history with who made it.

## Notes and limits

- Free tiers are enough for this volume: roughly 10 venues over 7 days. Vercel's free plan allows one nightly job, which is what this uses.
- "Unique athletes" counts distinct athlete codes only. Visits recorded without a code cannot be linked and are shown separately.
- Offline entries are stored in the phone's browser. If a team clears browser data before the phone has sent them, those entries are lost, so ask teams to connect and wait for "All synced" at the end of each day.
- Patient name and phone are stored with each encounter. View-only logins do not receive them, but anyone who can open the Google Sheet can read them, so share the sheet carefully.

## Running it on your own computer (optional)

```
npm install
npm test          # backend checks with an in-memory database and a fake Google Sheet, plus the same checks through the Apps Script bridge
node dev/e2e.js   # browser check at phone width (needs Chromium)
npm run dev       # preview at http://localhost:3000, coordinator PIN coord-9911
```

The preview uses temporary storage, so nothing is saved.

## Files

- `public/index.html` the whole app screen
- `public/sw.js` lets the page open offline
- `api/` the server functions (login, config, records, admin, nightly cron)
- `apps-script/Code.gs` the script you paste into the Google Sheet (Option A)
- `lib/` database, PIN login, validation and audit trail, Google Sheets sync
- `lib/lists.json` the dropdown lists (sports and events, complaints, body regions, interventions). Edit here to change them, then redeploy.
- `dev/` local test tools, not deployed
