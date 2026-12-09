# Kitchen Roster

A weekly staff roster app for Raymont Kitchen. The chef manager builds each week's roster, publishes it, and every staff member gets their shifts by email. Past, current and upcoming weeks are all kept.

## What it does

- **Staff:** add, edit, or take people off the roster. Name, role, email, and mobile.
- **Roster:** a week grid with one row per person. Tap a day to set a shift (Breakfast, Mid, Dinner, Double presets or custom times), a station, Off, or Leave, and copy it to other days. "Copy last week" gives you a starting point. Hours add up per person and per day.
- **Publish & send:** one click publishes the week and emails each staff member their own shifts plus the full team roster. It also gives you a ready-made message to paste into SMS or a WhatsApp group.
- **All rosters:** upcoming, this week, and past weeks, each marked Draft, Published, or Changed since sent.
- **Staff link:** a read-only page of published rosters (names and shifts only) that staff can open without an account. Each staff member can filter it to their own shifts.
- **Manager accounts:** only managers sign in. The first account is created on first run, and you can add more under Settings.

## Run it on your computer

You need [Node.js](https://nodejs.org) 22.13 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. The first screen asks you to create the first manager account. After that, add the chef manager under **Settings → Manager accounts**.

Data is stored in `data/roster.db` (SQLite), which is created automatically.

## Settings

Set these as environment variables, or copy `.env.example` to `.env`.

| Variable | Needed | What it does |
|---|---|---|
| `SESSION_SECRET` | Yes in production | A long random string that signs sign-in cookies. |
| `APP_URL` | Recommended | The app's public address, e.g. `https://roster.example.com`. It's used for the staff link in emails. |
| `DB_PATH` | No | Where the database file lives. The default is `./data/roster.db`. |
| `KITCHEN_NAME` | No | The name shown in the app and emails. The default is `Raymont Kitchen`. |
| `TZ` | Recommended | Set it to `Australia/Brisbane`. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS`, `MAIL_FROM` | For email | The mail server used to send rosters (see below). |

### Turning on email

Without SMTP settings the app still works. In that case, "Publish & send" opens the manager's own email app with everyone in BCC, and gives a message to copy.

To have the app send the emails itself, use any SMTP provider:

- **Gmail / Google Workspace:** turn on 2-Step Verification, create an [App Password](https://myaccount.google.com/apppasswords), then set `SMTP_HOST=smtp.gmail.com`, `SMTP_PORT=587`, `SMTP_USER=you@gmail.com`, and `SMTP_PASS=<app password>`.
- **Outlook / Microsoft 365:** `SMTP_HOST=smtp.office365.com`, `SMTP_PORT=587`.
- **Brevo, SendGrid, Mailgun, Postmark:** use the SMTP details from their dashboard. These deliver more reliably if you send a lot.

## Publish it online

The database is a single file, so the host needs **persistent storage** or rosters are lost on each redeploy.

### Render (easiest)

1. Push this repo to GitHub (done).
2. In [Render](https://render.com), choose **New → Blueprint** and pick this repo. `render.yaml` sets up the web service, a 1 GB disk for the database, and a generated `SESSION_SECRET`. The disk needs the Starter plan (about US$7 a month).
3. Fill in `APP_URL` (your `https://….onrender.com` address, or your own domain) and the SMTP settings when asked.
4. Open the site and create the first manager account.

### Railway or Fly.io

Both run the included `Dockerfile`. Attach a volume mounted at `/data`, which is where the Dockerfile keeps the database, and set `SESSION_SECRET`, `APP_URL`, and the SMTP variables.

### Your own server

```bash
docker build -t kitchen-roster .
docker run -d -p 3000:3000 -v roster-data:/data \
  -e SESSION_SECRET=$(openssl rand -hex 32) -e APP_URL=https://roster.example.com \
  kitchen-roster
```

Put it behind HTTPS (for example Caddy or nginx). Cookies are marked secure in production.

## Backups

Everything is in the one database file. Copy `roster.db` regularly, ideally while the app is stopped. With Render you can also use disk snapshots.

## Development

```bash
npm run dev   # restarts on file changes
npm test      # API tests against a throwaway database
```

- `server.js`: the API, sign-in, and database
- `lib/format.js`: roster text and email layout
- `lib/mail.js`: SMTP sending
- `public/index.html`: the whole interface (no build step)
