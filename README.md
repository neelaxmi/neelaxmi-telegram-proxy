# NEELAXMI Telegram Webhook Fix (Vercel proxy)

This project fixes Telegram's `302 Found` webhook response from Google Apps Script.
It does not replace your Gemini, Google Sheets, membership, quota, or Telegram bot logic.

## What's new in this version
1. **Live "working… 1s, 2s, 3s" message** while the bot thinks (done in the Vercel proxy, because Apps Script cannot update a message while it waits for Gemini). It is deleted automatically when the answer arrives.
2. **Name call**: anyone writing `neelaxmi` (also `neelakshmi`, `nilaxmi`, `नीलक्ष्मी`) in the group gets an answer. Reply to someone's doubt with just `neelaxmi` and the bot solves *that* doubt.
3. **Abuse moderation**: fuzzy abuse detector, then delete → warn → mute → ban from the group **and** from the bot. Owner/admin commands `/ban /unban /mute /unmute /strikes`.
4. Small speed-up: the answer is now sent *before* the Users sheet is updated (about 1 second saved per answer).
5. **Quizzes** — timed Telegram quiz polls with a leaderboard. Questions come from **your own JSON** or straight from the **NEELAXMI question bank** ("45 question quiz from reproduction in human"). See **"Quiz system"** at the end.

See **"New features: setup"** below — it needs three extra steps (bot token in Vercel, BotFather privacy, bot admin rights).

## Files
- `api/telegram.js` — Vercel endpoint that validates Telegram's secret header, forwards the update to Apps Script, follows Google's ContentService redirect, returns HTTP 200, and shows the live "working Ns" timer.
- `vercel.json` — sets the function maximum duration to 300 seconds (Vercel Hobby with Fluid Compute; see official docs).
- `sample_quiz.json` — example JSON file for the quiz feature.
- `Code.gs` is maintained separately in the existing Google Apps Script project and is intentionally **not** uploaded to this repository.

## Setup (do these in order)

### A. Update Apps Script
1. Open the existing NEELAXMI Apps Script project.
2. Replace its current code with the separately supplied `Code.gs`, save.
3. Deploy → Manage deployments → Edit (pencil) → Version: New version → Deploy.
   Keep the existing Web App deployment and `/exec` URL. Access must remain **Anyone**.
4. In the function dropdown, run `rotateProxySecrets()` once and authorize if asked.
5. Open Project Settings → Script Properties. Copy these two values privately:
   - `WEBHOOK_SECRET`
   - `TELEGRAM_WEBHOOK_SECRET`

   Do not paste either secret into chats, source code, GitHub, or screenshots.

### B. Deploy this proxy to Vercel
1. Create a new empty GitHub repository or use Vercel's **Deploy** flow to import this folder's files.
2. Deploy the project on Vercel (Hobby is sufficient for light personal use within its limits).
3. In Vercel → Project → Settings → Environment Variables, add:

   `GAS_WEBHOOK_URL`
   Value: your existing Apps Script `/exec` URL followed by `?secret=` and the NEW `WEBHOOK_SECRET`.
   Example format only:
   `https://script.google.com/macros/s/DEPLOYMENT_ID/exec?secret=NEW_WEBHOOK_SECRET`

   `TELEGRAM_WEBHOOK_SECRET`
   Value: the NEW `TELEGRAM_WEBHOOK_SECRET` copied from Apps Script Script Properties.

   Add both for Production (and Preview only if you intend to test Preview deployments), then redeploy.

4. Your public proxy endpoint will be:
   `https://YOUR-VERCEL-PROJECT.vercel.app/api/telegram`

### C. Point Telegram to Vercel
1. In Apps Script → Project Settings → Script Properties, add:
   - `TELEGRAM_PROXY_URL` = `https://YOUR-VERCEL-PROJECT.vercel.app/api/telegram`
2. In Apps Script function dropdown, run `setWebhook()`.
3. Run `getWebhookInfo()`. Its `result.url` must now end in `/api/telegram`, and `last_error_message` should be absent after a successful delivery.
4. Send `/start` to your bot. Then test a tagged question in the official group.

## Important
- `setWebhook()` uses `drop_pending_updates: true`, matching your original code. It clears the old stuck Telegram queue when switching endpoints.
- If Vercel logs say `Unexpected Apps Script response`, verify `GAS_WEBHOOK_URL` uses the current `/exec` URL and the NEW `WEBHOOK_SECRET`, and that the Apps Script deployment is **Anyone**.
- If you rotate either secret later, update the matching Vercel environment variable and redeploy.
- Never share your BotFather token or API keys.
- This is a proxy fix, not a replacement for the Apps Script bot. Apps Script remains the source of truth.

## Official references
- Vercel Node.js Functions: https://vercel.com/docs/functions/runtimes/node-js
- Vercel function duration: https://vercel.com/docs/functions/configuring-functions/duration
- Vercel Hobby limits: https://vercel.com/docs/plans/hobby

## New features: setup

### 1. Redeploy Code.gs and re-register the webhook
1. Replace the Apps Script code with the separately supplied `Code.gs`, save, **Deploy → Manage deployments → Edit → New version → Deploy**.
2. Run `setWebhook()` again (it now also asks Telegram for edited messages, so users cannot bypass the filter by editing a message afterwards).
3. Run `checkConfig()` and read the log. It now tells you whether the bot is a group admin and has *Delete messages* and *Ban users*.
The new `Moderation` sheet is created automatically on first use.

### 2. Telegram side (required for features 2 and 3)
- **Let the bot see normal group messages.** Easiest: make the bot a **group admin**. (Alternative: BotFather → `/setprivacy` → *Disable*, then remove and re-add the bot.) Without this Telegram only delivers tags and replies, so plain `neelaxmi` calls and abuse would never reach the bot.
- **Admin rights needed:** *Delete messages* and *Ban users* (restrict members). No other rights are needed.

### 3. Vercel environment variables (for the live timer)
Add these in Vercel → Settings → Environment Variables, then redeploy:

| Name | Value |
|---|---|
| `BOT_TOKEN` | your BotFather token (keep private; this is what lets the proxy edit the timer message) |
| `GROUP_ID` | same value as `GROUP_ID` in Apps Script (e.g. `-100123...`) |
| `BOT_USERNAME` | optional, bot username without @ (otherwise looked up once with `getMe`) |
| `BOT_NAME_ALIASES` | optional, extra names that should call the bot, comma separated |
| `TIMER_ENABLED` | optional, set `0` to switch the timer off |
| `TIMER_TICK_MS` / `TIMER_SLOW_TICK_MS` / `TIMER_FAST_SECONDS` | optional: default 1000 / 3000 / 6 → updates every 1 s for the first 6 s, then every 3 s |

If `BOT_TOKEN` is missing the proxy behaves exactly like before (no timer). Telegram limits how often a bot may edit messages in a group; if it answers with "too many requests" the timer automatically pauses and backs off.

### 4. Optional Script Properties (Apps Script)
| Property | Default | Meaning |
|---|---|---|
| `NAME_TRIGGER` | `1` | `0` = do not answer plain name calls |
| `BOT_NAME_ALIASES` | – | extra call names, comma separated (keep the same list in Vercel) |
| `MOD_ENABLED` | `1` | `0` = moderation off |
| `MOD_MUTE_AT` | `2` | strike number of the first mute (`0` = never mute) |
| `MOD_BAN_AT` | `3` | strike number that bans from group + bot (`0` = never auto-ban) |
| `MOD_MUTE_MINUTES` | `60` | first mute length; grows by this amount for every further strike |
| `MOD_STRIKE_DAYS` | `30` | strikes older than this are forgotten |
| `MOD_DELETE` | `1` | delete the abusive message |
| `MOD_EXTRA_WORDS` | – | your own bad words, comma separated |
| `MOD_ALLOW_WORDS` | – | words that must never be flagged (false positives) |
| `MOD_BAD_SYMBOLS` | `🖕` | abusive emoji/symbols, no separators |

Default ladder: **strike 1** message deleted + warning → **strike 2** muted 60 min → **strike 3** banned from the group and blocked from the bot. Group admins and the owner are never moderated. Abuse sent to the bot in private chat also counts as a strike (the mute/ban is applied in the group).

### 5. Moderation commands
Private chat with the bot (owner only): `/strikes` (recent offenders), `/strikes ID`, `/ban ID|@user`, `/unban ID`, `/mute ID [minutes]`, `/unmute ID`.
In the group (owner and group admins): reply to the user's message with `/ban`, `/mute 30`, `/unmute`, `/unban`, `/strikes`.
`/unban` also resets the strikes. Banned user IDs are kept in the Script Property `BANNED_IDS`; strike history is in the `Moderation` sheet.

### What the abuse detector catches
Plain words in English, Hinglish and Devanagari, plus the usual tricks: `f u c k`, `f.u.c.k`, `fuuuck`, `f*ck`, `sh!t`, `@ss`, `5hit`, bold / fullwidth / small-caps fonts, Cyrillic look-alike letters, zero-width characters, Hinglish respellings (`maderchod`, `bhenchod`, ...), and the 🖕 sign. NEET biology words (sex, penis, vagina, sperm, ...) are intentionally **not** flagged, and whole-word rules keep words like *class*, *assume*, *Assam*, *Scunthorpe* safe.
Run `testModeration()` in the Apps Script editor to see how it judges sample sentences.
Known limits: it reads text and captions only (not text inside images, voice or video), and chunk-spaced evasions such as `ch ut iya` are not caught. Add anything you see slipping through to `MOD_EXTRA_WORDS`.

### Notes
- Any message containing the bot's name is answered and counts toward the student's daily limit, like a tag does. Set `NAME_TRIGGER` to `0` if that is too chatty.
- Keep the name spelling list in `NAME_RX` (api/telegram.js) and `BOT_NAME_RX` (Code.gs) the same if you ever edit it.

## Quiz system

### What members can do (official group only)
| Message | Result |
|---|---|
| `/quiz 45 human reproduction` | 45 random questions from the NEELAXMI question bank, 30 s each |
| `neelaxmi 45 question quiz from reproduction in human` | same, in plain words (Hindi-English mix is fine) |
| `/quiz 20 cell cycle 45 sec` · `/quiz 25 ray optics 1 min` | choose the time per question |
| `/quiz 40 human reproduction + reproductive health` | several chapters mixed |
| `/quiz 15 biology` | a mix of 3 random chapters of that subject |
| `.json` file with caption `/quizjson` (or reply `/quizjson` to a JSON message/file) | quiz from **your own questions** (format below) |
| `/stopquiz` | stop the quiz (starter or admin) |
| `/leaderboard` · `/leaderboard week` · `/leaderboard all` · `neelaxmi leaderboard` | last quiz (or live standings while one runs) / last 7 days / all-time |
| `/myrank` | your own rank and marks |

How it runs: announcement → 8 second countdown → question 1 as a Telegram **quiz poll** that closes by itself after the chosen time → the next question is posted the moment it closes → final leaderboard with 🥇🥈🥉 and the winner. If the topic is ambiguous (just "reproduction") the bot lists the matching chapters to copy.
Long questions (> 300 characters), long options (> 100 characters) and figures (`imageUrl`) are handled automatically: the full text / picture is posted first and the poll says "choose the correct option ⬆️".
One quiz at a time; a member can start `QUIZ_USER_DAILY` (3) quizzes per day, admins are unlimited. Banned users are ignored.

### Scoring
**+4 correct, −1 wrong, 0 skipped** (NEET style; change with `QUIZ_MARK_CORRECT` / `QUIZ_MARK_WRONG`). Ranking: marks → more correct answers → less total answering time. Results are stored in the `QuizScores` sheet (that is where `/leaderboard week|all` reads from).

### JSON format for your own questions
```json
[
  {"question": "Which hormone triggers ovulation?",
   "options": ["FSH", "LH", "Estrogen", "Progesterone"],
   "answer": "B",
   "explanation": "optional, shown after answering (about 190 characters max)",
   "image": "optional https link to a figure"}
]
```
- `options`: a list, or an object `{"A": "...", "B": "..."}` (the NEELAXMI export format works as it is). 2 to 10 options.
- `answer`: a letter (`"B"`), the option text, or its number (`2` = second option). `correctIndex` (0 = first) also works.
- You may also send `{"title": "Unit test 1", "seconds": 40, "questions": [ ... ]}`.
- Invalid questions are skipped and listed in the announcement. Maximum `QUIZ_MAX_Q` (100) questions, file up to 2 MB. See `sample_quiz.json`.

### One-time setup for the quiz
1. Deploy the new `Code.gs` (**new version**) and the new `api/telegram.js` on Vercel, then run **`setWebhook()` again**. The bot must now also receive poll updates (`poll`, `poll_answer`); without this step quizzes cannot be scored.
2. Authorise once: while a quiz runs the bot keeps a one-minute "watchdog" trigger. Run any function (for example `checkConfig()`) from the editor and accept the permission prompt if Google asks.
3. **Connect the question bank** (Script Properties). The bot reads the `question_bank` collection of your Firebase project (`FIREBASE_PROJECT_ID`, default `quiznew-30700`). Choose ONE:
   - `FIREBASE_API_KEY` = Web API key of that Firebase project. Works only if your Firestore rules allow reading `question_bank` without login.
   - **recommended** `FIREBASE_SA_JSON` = the whole JSON of a Google service account with the role *Cloud Datastore Viewer* (read-only). Create it in Google Cloud Console → IAM → Service accounts → Keys → JSON. Treat it like a password.
   If neither works, the bot tells the owner on Telegram exactly what Firestore answered, and members can still use `/quizjson`.
4. The group's default permissions must allow "Send polls".

### Quiz Script Properties (all optional)
| Property | Default | Meaning |
|---|---|---|
| `QUIZ_SECONDS` | `30` | seconds per question (10–600) |
| `QUIZ_DEFAULT_Q` / `QUIZ_MAX_Q` | `10` / `100` | questions when none is given / hard maximum |
| `QUIZ_MARK_CORRECT` / `QUIZ_MARK_WRONG` | `4` / `-1` | marking scheme |
| `QUIZ_USER_DAILY` | `3` | quizzes one member can start per day (`0` = unlimited) |
| `QUIZ_WHO` | `all` | `admins` = only admins can start quizzes |
| `QUIZ_TOP` | `10` | rows shown in a leaderboard |
| `QUIZ_COUNTDOWN` | `8` | seconds between the announcement and question 1 |
| `QUIZ_FETCH_LIMIT` | `600` | max questions read from the bank per chapter (each read counts against Firestore's free 50,000 reads/day) |
| `FIREBASE_PROJECT_ID` / `QUIZ_COLLECTION` | `quiznew-30700` / `question_bank` | where the questions live |

### Good to know
- **Timing.** Each question's timer is Telegram's own poll timer. The next question is posted when Telegram reports the poll closed. If that report is ever late, a safety check (every incoming update, plus a 1-minute trigger that exists only while a quiz runs) posts it within about a minute at worst.
- **Telegram limits.** A group allows about 20 bot messages per minute, so keep at least 15–20 seconds per question (images and long questions use 2–3 messages).
- **Chapter matching** uses the 79 NEELAXMI chapters built into `QUIZ_CHAPTERS` in `Code.gs` (Physics, Chemistry, Biology; class 11 and 12). When you add a chapter in NEELAXMI, add one line there: `['Biology', '12', 'Chapter Name', ['alias']]`. The name must equal the `chapter` value of its questions in `question_bank`.
- Questions are picked at random from the first `QUIZ_FETCH_LIMIT` questions of the chapter; duplicates are removed. Options keep their original order (so "Both A and B" style options stay correct).
- `/quiz` and `/quizjson` also show the "working…" timer while the bot prepares the questions.
