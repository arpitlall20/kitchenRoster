# Kitchen Roster

A weekly staff roster app for Raymont Kitchen. The chef manager builds each week's roster, publishes it, and sends it to the team by email, SMS and WhatsApp. Staff can ask to swap or drop a shift, and the manager approves or declines each request. Past, current and upcoming weeks are all kept.

Everything here runs on free plans. See [Publish it online for free](#publish-it-online-for-free).

## What it does

**For the chef manager (sign in)**
- **Staff:** add, edit, or take people off the roster. Name, role, email, and mobile. Each person gets a personal link.
- **Roster:** a week grid with one row per person. Tap a day to set a shift (Breakfast, Mid, Dinner, Double, Split, or custom times), a second shift the same day for split shifts (e.g. 10am–2pm & 4pm–8pm), a station, Off, or Leave, and copy it to other days. "Copy last week" gives you a starting point. Hours add up per person and per day.
- **Save:** **Save PDF / print** gives you a clean one-page A4 roster (choose "Save as PDF" in the print window). **Download for Excel** saves a spreadsheet file. When email is on, managers also get an email copy of every roster they publish.
- **Publish & send:** publishes the week and:
  - emails each person their own shifts, the full team roster, and their personal link
  - gives a **Text everyone** button plus **SMS** and **WhatsApp** buttons for each person, with their shifts already typed in. These open the manager's phone, so they cost nothing.
  - gives a ready-made message to paste into a WhatsApp group
- **Requests:** staff swap and drop requests appear here (the tab shows a count), and each one is also emailed to every manager. **Approve** updates the roster straight away and emails the people involved. **Decline** emails them with your reply.
- **All rosters:** upcoming, this week, and past weeks, each marked Draft, Published, or Changed since sent.

**For staff (no account needed)**
- Their **personal link** (sent with every roster) shows the published rosters with their own shifts highlighted.
- They can tap one of their shifts to ask to **swap it** with a colleague (taking the colleague's shift on any day in return, or just asking them to cover), or to **drop it**, with a note.
- **My requests** shows each request as Waiting, Approved, Declined, or Cancelled. They can cancel a request while it's waiting.
- There is also a team link (Settings) showing the published rosters, with names and shifts only.

## Run it on your computer

You need [Node.js](https://nodejs.org) 20.12 or newer.

```bash
npm install
npm start
```

Open http://localhost:3000. The first screen asks you to create the first manager account. After that, add the chef manager under **Settings → Manager accounts**.

On your computer, data is kept in the `data/` folder by a built-in Postgres (PGlite), so you don't need to install a database.

## Publish it online for free

This uses three free services: **Render** (runs the app), **Neon** (stores the data), and **Brevo** (sends the email). None of them needs a paid plan.

### 1. Database: Neon (free)
1. Sign up at [neon.com](https://neon.com) and create a project. Pick the **AWS Asia Pacific (Sydney)** region.
2. Copy the **connection string**. It looks like `postgresql://user:password@ep-xxx.ap-southeast-2.aws.neon.tech/neondb?sslmode=require`.

Neon's free plan includes 1 GB of storage per project, which is years of rosters, and it doesn't expire.

### 2. Email: Brevo (free, 300 emails a day)
1. Sign up at [brevo.com](https://www.brevo.com).
2. Under **Senders, domains & dedicated IPs → Senders**, add and verify the email address the rosters should come from.
3. Under **SMTP & API → API keys**, create an API key.

Render's free plan blocks normal email (SMTP) ports, which is why this uses Brevo's web API instead. With 15 staff, a roster plus a few requests is well under 300 emails a day.

### 3. App: Render (free)
1. Sign up at [render.com](https://render.com) with GitHub.
2. Choose **New → Blueprint** and pick this repo. `render.yaml` sets up a **free** web service.
3. When it asks for values, fill in:
   - `DATABASE_URL`: the Neon connection string
   - `BREVO_API_KEY`: the Brevo key
   - `MAIL_FROM`: e.g. `Raymont Kitchen <the-verified-address@gmail.com>`
   - `APP_URL`: leave it blank for now
4. After the first deploy, copy your address (e.g. `https://kitchen-roster.onrender.com`), set it as `APP_URL`, and save. Render redeploys on its own.
5. Open the site and create the first manager account.

**One thing to know about the free plan:** Render puts the app to sleep after 15 minutes with no visitors, and the next visit takes about a minute to wake it. Nothing is lost, because the data is in Neon. If that's annoying, a free uptime checker such as UptimeRobot can open `/healthz` every 10 minutes to keep it awake. That fits within Render's 750 free hours a month.

### Text messages
Sending SMS automatically always costs money (Twilio and similar charge per message), so the app opens the manager's own phone instead:
- **SMS** and **Text everyone** open Messages with the numbers and text filled in. They're sent from her phone plan.
- **WhatsApp** opens a chat with that person, with the message typed in.

Enter mobiles in the normal Australian format (`0412 345 678`). The app converts them for WhatsApp.

## Settings reference

| Variable | What it does |
|---|---|
| `SESSION_SECRET` | Required online. A long random string that signs sign-ins (Render generates it). |
| `DATABASE_URL` | Postgres connection string (Neon). If it's empty, the built-in database in `data/` is used. |
| `APP_URL` | The app's public address, used in the links sent to staff. |
| `BREVO_API_KEY`, `MAIL_FROM` | Email through Brevo. |
| `SMTP_HOST`, `SMTP_PORT`, `SMTP_USER`, `SMTP_PASS` | Email through any mail server instead, e.g. Gmail with an [App Password](https://myaccount.google.com/apppasswords). This works on your own computer, but not on Render's free plan. |
| `KITCHEN_NAME` | The name shown in the app and messages. The default is `Raymont Kitchen`. |
| `TZ` | Set it to `Australia/Brisbane`. |

If email isn't set up, everything else still works. "Publish & send" then opens the manager's own email app with all staff in BCC.

## Backups

Neon keeps a short history you can restore from. For your own copy, run `pg_dump "$DATABASE_URL" > roster-backup.sql` now and then. The manager can also save each week as a PDF or Excel file.

## Development

```bash
npm run dev   # restarts on file changes
npm test      # API tests against an in-memory Postgres
```

- `server.js`: the API, sign-in, publishing, and shift requests
- `lib/db.js`: database connection (Neon/Postgres, or built-in PGlite)
- `lib/format.js`: roster text, SMS text, and email layout
- `lib/mail.js`: email through Brevo or SMTP
- `public/index.html`: the whole interface for managers and staff (no build step)
