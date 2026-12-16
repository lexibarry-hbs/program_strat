# Foundry Bootcamp Calendar

The Bootcamp calendar, Email Map, Portal Ops, Send Plan and Speakers page, running as its own website with a shared team database. Edits save for everyone and show up live in every open tab.

It's the same page as the claude.ai artifact. A small script (`public/claude-shim.js`) stands in for the claude.ai runtime, so the page code is unchanged.

## What's in this repo

| Path | What it does |
| --- | --- |
| `server.js` | The web server: sign-in, the data API, live updates, and the page |
| `lib/store.js` | Saves data in Postgres on Render, or in `data/db.json` on your own computer |
| `public/index.html` | The page itself (made from the claude.ai artifact) |
| `public/claude-shim.js` | Connects the page to this server instead of claude.ai |
| `public/login.html` | The sign-in screen |
| `seed-data/` | Everything in the claude.ai version as of export: editions, sessions, emails, send plan, speakers, ops |
| `scripts/` | Load data (`seed.js`), back it up (`export.js`), and refresh the page from a new artifact version (`import-artifact.js`) |
| `render.yaml` | Tells Render to create the web service and database |

## Before you start

- **Keep the GitHub repository private.** `seed-data/` holds internal notes, speaker contacts and screening-based categories.
- **Check with HBS IT** that hosting this data on Render (an outside cloud service) is allowed. It holds no founder names, but it does hold internal program information.
- **Sign-in is a shared team password plus a work email.** Only `@hbs.edu` emails are accepted by default. It's simple and good for a small team. For Harvard Key sign-in, ask the platform team.
- **Fonts:** the embedded Graphik files were removed, because the Graphik license doesn't allow embedding on a website. The page uses Arial instead. If Foundry has a Graphik web license, add the web font files and an `@font-face` rule.

## Step 1: Put it on GitHub

1. On github.com, select **New repository**. Name it, for example `foundry-bootcamp-calendar`, and choose **Private**. Don't add a README.
2. On your computer, unzip this folder, open a terminal in it, and run:

   ```bash
   git init
   git add .
   git commit -m "Foundry Bootcamp calendar"
   git branch -M main
   git remote add origin https://github.com/YOUR-USERNAME/foundry-bootcamp-calendar.git
   git push -u origin main
   ```

   No terminal? On the new repository page, select **uploading an existing file** and drag in everything in the folder (not the folder itself). Do keep the folder structure.

## Step 2: Deploy on Render

1. Sign in at render.com and connect your GitHub account.
2. Select **New +**, then **Blueprint**, and pick your repository. Render reads `render.yaml`.
3. When asked for `TEAM_PASSWORD`, enter the password your team will use. Render creates `SESSION_SECRET` for you.
4. Select **Apply**. Render creates the database and the web service, installs everything and starts it. The first start loads `seed-data/` into the empty database by itself.
5. Open the web service and select its URL (something like `https://foundry-bootcamp-calendar.onrender.com`). Sign in with your name, your hbs.edu email and the team password.

**Cost.** `render.yaml` uses the Starter web plan (about $7 a month) and the Basic database (about $6 a month). You can change both to `free` to try it out, but a free web service sleeps after 15 minutes idle (the first visit then takes about a minute), and a free database is deleted after 30 days. Check render.com/pricing for current prices.

## Step 3: Share it

Send teammates the URL and the team password. Each person signs in with their own name and email, so "Last edited by" shows who changed what.

To change the password, edit `TEAM_PASSWORD` in the Render service's **Environment** tab. People already signed in stay signed in; to sign everyone out, also change `SESSION_SECRET`.

## Keeping data safe

- Render's paid databases keep daily backups.
- To make your own copy at any time, copy the database's **External Database URL** from Render, then on your computer run:

  ```bash
  npm install
  DATABASE_URL="paste-the-url-here" npm run export -- backup-2027-01-15
  ```

  The folder it makes has the same layout as `seed-data/`, so `npm run seed -- backup-2027-01-15` loads it back.

## Updating the page

If you change the page in claude.ai again, save the artifact's HTML to a file, then run:

```bash
node scripts/import-artifact.js path/to/artifact.html
git add public/index.html && git commit -m "Update page" && git push
```

Render redeploys by itself when you push. The data isn't touched.

Changes made in claude.ai's database after the export are **not** copied over. Pick one place to edit from now on.

## Run it on your own computer

```bash
npm install
cp .env.example .env     # then set TEAM_PASSWORD and SESSION_SECRET in .env
export $(grep -v '^#' .env | xargs) && npm start
```

Open http://localhost:3000. With no `DATABASE_URL`, data is stored in `data/db.json`, and the first start loads `seed-data/`.

## How it works

- Each record is a document in a collection (`sessions`, `editions`, `blocks`, `sendplan`, `partners`, and so on), stored as JSON in one Postgres table.
- Every change is broadcast to open pages over Server-Sent Events, so edits appear live.
- Updates merge nested fields, the same as the claude.ai database did. Writes are last-writer-wins.
