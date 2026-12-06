# Tabellar

A personal email agent that runs on your Mac or PC. Tabellar keeps a local copy of your mail (Gmail, Outlook and Microsoft 365, iCloud, Fastmail, Yahoo, AOL, Zoho, GMX, or any IMAP mailbox), sorts it into your own labels, drafts replies in your style, pulls out todos and meetings, tracks mail that got no answer, answers questions about your inbox, and can plan and carry out a whole inbox cleanup that you approve. It keeps working in the background with the window closed, within limits you set.

There is no hosted service and no sign-up. Your mail is stored in one SQLite file on your Mac. The AI runs either on your Mac through Ollama, free and private, or with a cloud provider of your choice on your own API key. The only outside calls are to your mail provider for your mail and calendar, to the cloud provider if you pick one, and to Telegram if you connect a bot. The [privacy policy](https://gnasseem.github.io/tabellar/privacy.html) says this in full.

## What it does

- **Inbox**: one line per conversation, ending in what Tabellar did with it: reply ready, todo added, on your calendar, replying in 3:12. Only what needs you stands out. Filter to what needs you, group by day, sender or outcome, select many at once, and open the details panel to see each action with its reason and Undo.
- **Snooze** (`s`): an email leaves the inbox, in your mailbox and on your phone too, until a time or until someone answers, and comes back unread among what needs you.
- **People who matter** (`v`): mail from the people you mark most important is read first, has its own group in the Inbox, is in the Brief while unread, and can be the only mail that notifies you. The first run seeds the list.
- **Undo** (`z`): takes back your last change, and the one before it, up to ten minutes back; with none of yours left it offers the last thing Tabellar did on its own.
- **Brief**: where the window opens. On the left, the decisions: each says who wrote, what their email says and the one thing to decide, with its answers under it (Send: the reply in a few words, Discard, Add to calendar, Draft a reply, Done, Tomorrow), under the keys 1 2 3, so nothing has to be opened. A reply shows exactly as it would go out. Then who owes you an answer (Nudge, In 3 days, Drop). On the right, your day: the calendar as a timeline with a line for now and today's meetings still to confirm in place, and your to-do list, overdue first, each with its link, ticked off there. Emails about the same thing are one line, whoever sent them: a university and a program office both asking for one enrolment are one todo, with "also from" under it, and Done closes it for all of them. Every answer can be undone, and the line comes back. After a week of drafts you mostly sent as they were, one line offers Autopilot for people you know, once. You set its time, length and sections (decisions, to-do list, who you wait on, calendar, what was sorted), in Settings or by saying so in Ask or Telegram ("stop showing who I'm waiting on"); at that time it goes out as a notification, and whole, with its answers, on Telegram.
- **How you work**: a few questions in the first run (and in the Brief until answered, and in Settings, About you): for people at your organisation, people you write to, people new to you, recruiters, companies, and topics such as classes, interviews, meetings, money and paperwork, whether Tabellar drafts a reply, only tells you, asks first or keeps it out of your way, and how you write. Tabellar decides and drafts the way you said.
- **Replies**: answers written in your style wait here, the ones to approve among them. Read, edit, send, send later or discard, one or several at once, with 15 seconds to undo a send. When an email asks you to decide (a time, a price, a favour), the draft leaves it to you: each answer is there, and you take one with a click. Drafts Tabellar writes are in your mailbox's own Drafts too, in their thread, so they are on your phone; what you change there is picked up, and a draft leaves when you send or discard it or answer yourself (off in Settings, under Writing). So are drafts you save. Replies Autopilot is about to send are listed with their countdown and a Cancel. Tone rephrasing is in the compose window.
- **Todos and meetings**: mail that asks you to do something (fill in a form, register, pay) becomes a todo, not a reply draft; a reply is drafted only when someone is waiting on your answer, not for mail sent to a list. A todo only when someone asks you for something, quoting the sentence that asks, due on the day that sentence names; a meeting only at the time the email states, in the timezone it states, and never for what is already on your calendar (invitations and acceptances are linked to their event instead). Todos are a checklist by Today, This week and Later. Meetings lists what waits to be confirmed, with the sentence its time came from and your free time that day, then the next two weeks of your calendar (Google or Outlook). Your own time goes in by typing it: "I have Machine Learning Mon and Wed 10 to 11:30 until 15 December" is read into a weekly event, shown, and added when you say so. An hour before a meeting with other people, its last thread with them and what is open between you show under it, and come as a notification.
- **Follow-ups**: mail you sent to a person that asks or promises something and got no reply: who, what you asked, how long ago. Nudge opens a drafted follow-up in the thread; Later brings it back in three days. Compose can ask for a read receipt (a header many mail programs ignore); such an email is always followed up, and the list says when it was seen.
- **Forward** (`f`): hand an email on with its attachments. Once you say to whom, Tabellar drafts a short note on what it is about and what is asked; you send it.
- **Files**: every attachment, received and sent, by name, sender or kind. A search also looks through the mailbox for older ones.
- **Ask**: ask about your inbox and your calendar ("what did the registrar say about fees?") or tell it to act. It sends nothing and invites no one: an email it writes waits in Replies, a meeting in Meetings. Past conversations are kept on the left. "Clean up my inbox" starts a plan in the conversation: it reads the last week of the inbox, proposes replies, todos, meetings and a bulk archive, asks when unsure, and runs only what you approve.
- **Automations**: say once what should happen from now on ("When an invoice arrives, label it Finance and add a todo due in a week", "If nobody answers me in 4 days, draft a follow-up", "Every weekday at 17:00, put a digest of updates in the Brief"). Tabellar reads the sentence back as what will run, shows what it would have matched in the last 30 days, and only then can it be turned on. It can label, archive, snooze, mark read, add todos, draft replies and forwards, notify you and place mail in the Brief, on its own or asking first, at most 50 times a day each, every one with undo; three undos in a row turn it off. A forward is a draft; only at Autopilot is it sent, and only to an address you typed. "From now on ..." in Ask makes one too. Import brings in the filters you already have: Gmail's exported filters file, or an Outlook mailbox's Inbox rules, each as an automation that is off until you try it, with what it does that Tabellar does not (starring, deleting) named.
- **Labels**: your own labels, each made from one line that says which mail belongs; Tabellar names it. Emails you put in a label by hand become its examples, and mail from those senders always gets it. Tabellar suggests labels from your mail on first run and whenever you ask (Add all takes them at once), applies each as a label in your mailbox (`Tabellar/<name>` or one of your own: a Gmail label, an Outlook category, an IMAP folder), and the order you drag them into is the order of the Inbox's Priority grouping.
- **Background engine**: watches each mailbox every few seconds (IMAP mailboxes tell it at once through IDLE) (new mail shows in the window within seconds), even with the window closed, and labels, drafts and plans for new mail. You choose how far it goes: **Observe** (sorts and notifies, changes nothing), **Suggest** (labels mail; drafts, todos and meetings wait for your approval), **Assist** (labels, drafts, todos and meeting proposals happen on their own) or **Autopilot** (see below). It never deletes or archives on its own. Everything it does is listed under **Settings > History**, with Undo, and one Pause switch stops all actions at once.
- **Autopilot**: off until you turn it on. On top of Assist, it replies on its own to email that needs an answer it can give, only to the person who wrote and only inside the thread: nobody copied in, no forwarding, no attachments. Each reply waits (5 minutes by default) under Going out in the sidebar and in Replies, where you can read and cancel it, and there is a daily limit. By default it only answers people you have written to before; everyone else gets a draft (or, for someone you have never dealt with, a question first), and so does any email whose answer needs a decision only you can make. Short of it, once your drafts to someone have gone out as written (three at least, four in five), the Brief offers to let replies to them alone go out on their own, at Suggest or Assist.
- **Newsletters**: senders of bulk mail, the ones filling your inbox first, each with why it is listed. Unsubscribe in one click (through the sender's own unsubscribe link; when that means sending an email, you see the address first) and archive everything a sender left in your inbox, with Undo.
- **What it knows about you**: before it makes a todo or a draft from someone you have never written to or read mail from, Tabellar asks ("Do you deal with Voyage AI?") in the Brief. Every todo, meeting, follow-up and newsletter has a menu for "Not this", "Never for this sender" and "Not interested in this topic", and turning down the same kind of thing twice from one sender is remembered. All of it is listed in Settings, under You and your writing, where you can change or delete it, and every prompt Tabellar writes reads it.
- **How you write**: a reply is written from the whole thread, what else you wrote with that person, the files attached, your open todos and your calendar, and says nothing those do not. The greeting, sign-off, tone and length of your drafts are learned from your last 200 sent emails, separately for your organisation, people you know and strangers, and from what you change in drafts. All of it is editable in Settings, with rules ("never open with I hope this finds you well") and phrases that drafts are checked against, and a sample reply to see the result.
- **Codes and links without opening the email**: a one-time sign-in code is on your clipboard the moment it arrives, with a notification saying so (off in Settings, Notifications), at any hour, since you just asked for it. Its row in the Inbox has the code to copy, the menu bar offers it for 15 minutes, and Telegram sends it with a Copy code button. An email that is a sign-in, verify, reset-password, invitation or tracking link gets that link as a button on its row, only when it goes to the sender's own site (links your school's mail filter wrapped are unwrapped first). An invitation is a yes or no: Accept invitation on its row, or Accept and Ignore in Telegram; a GitHub invitation is accepted for you through GitHub's API when the GitHub CLI is signed in on this Mac, anything else opens to accept.
- **Mail that needs nothing is read**: updates and offers with nothing made of them are marked read in your mailbox, and an email is marked read once you answer its line (off in Settings, General).
- **Notifications**: macOS notifications for what needs you, or only for the people you marked most important, or none; quiet outside your working hours if you like.
- **Meetings to the end**: an email that asks for a time gets a draft whose answers are free times in your calendar. When they take one, or you say yes to one of theirs, it is on your calendar; when a meeting is moved or called off by mail, the event follows and the Brief says so, with Undo. Nobody is invited and nothing is sent without you.
- **Telegram**: the same on your phone, through a bot of your own, set up in two minutes in Settings, Brief and notifications. The Brief comes at its time as one message: what to decide, a line each with its one answer (Send, with the short reply right there) and More, then your to-do list with a ✓ for each and its link on its words. New mail that needs you comes as two lines, who and what they want, with its answer and More. More opens the whole card: who, the subject, when it came, what is attached, what it says, the decision and its answers as buttons, and for a meeting whether your calendar is free then. In the card, Read email shows the whole email with its links and what came before it in the thread, a button per attachment that sends you the file, and a link to the email in Gmail or Outlook (or to iCloud, Fastmail, Yahoo, AOL, Zoho or GMX's web mail); Reply (Rewrite under a draft) and Forward take a few words of yours and write the rest in your style for your yes, and a question under a card ("what is the deadline?") is answered from that email. What came in and What was handled are a tap from the Brief, and /news and /handled. A reply Autopilot is about to send comes with Cancel. Write to it to ask about your mail, or "from now on ..." to make an automation, with Turn on under what it would have matched. An assistant can have a chat of their own with your bot (Settings, Telegram, Assistants: their name, then a code they send it): Hand to them on any line of the Brief, in the window or in Telegram, and it leaves your Brief and goes to them with its email. They can mark it done, add the meeting, snooze it or write the reply in their words; anything that would send as you, invite people or turn something on comes back to you with their choice, for one tap. A voice note works the same: under a card it is what to answer, on its own it is a question. It is turned into text by whisper.cpp on this computer when your models are local and it is installed (`brew install whisper-cpp ffmpeg`), else by OpenAI, Groq or OpenRouter (Tabellar+) when a key for one is kept here, and Tabellar says back what it heard. It answers one chat, yours. Telegram can read what a bot sends, so it gets who wrote, the subject, the summary and short answers, an email's whole text or a longer draft only when you press to read it, and an attachment only when you press it.
- **Slack**: the Brief and its answers in Slack, for a work phone without Telegram. In Settings, Brief and notifications, a link makes the app in your workspace from Tabellar's manifest; paste its two tokens and send it the code. It connects out from your computer (socket mode), so nothing has to reach Tabellar from outside. Each line is a card with its answers as buttons and Undo; reply in a card's thread to answer in your own words or ask about it, and write to it to ask about your mail. It answers one person, you.
- **On a phone**: a Tabellar reached over the internet (Tabellar++, or your own server behind HTTPS) opens on a phone as an app: add it to the Home Screen, and the Brief and each email fit the screen. Settings, Brief and notifications, This device turns on its notifications (Web Push: encrypted for that one phone, through Apple's, Google's or Mozilla's push service, which cannot read them). On an iPhone, add it to the Home Screen first.
- **Always on**: after sleep it catches up before anything is sent or told, and the Brief opens with how long it was away. **Stay awake on power** (Settings, General) keeps a plugged-in Mac working with the lid open, and `tabellar move` carries everything to a machine that is always on (below).
- **Menu bar**: how many emails need you, with a menu to open the window, copy the last sign-in code and pause. Settings, General turns it off.
- **Also**: search with operators, archived mail included, full keyboard use (press `?` for the keys), light, dark or auto, an accent colour, density and text size, which pages the sidebar shows, phishing warnings, signatures, templates, scheduled send and undo send, several mailboxes in one inbox, and sending from your Gmail aliases (replies go out from the address the mail was sent to).

## Requirements

- macOS, Windows 10 or 11, or Linux for [a server of your own](#on-a-server)
- Node.js 24 or newer (the installer below brings it when it is missing)
- A mailbox: Google (Gmail), Outlook or Microsoft 365, or iCloud, Fastmail, Yahoo, AOL, Zoho, GMX, Gmail or any IMAP and SMTP server with an app password
- For cloud AI, an API key from OpenRouter, Anthropic, OpenAI, Google Gemini, Groq, Mistral, DeepSeek, xAI, Together, Cerebras, or any OpenAI-compatible endpoint. Local AI needs nothing extra: Tabellar installs [Ollama](https://ollama.com) for you.

## Install

In Terminal:

```bash
curl -fsSL https://gnasseem.github.io/tabellar/install.sh | sh
```

The installer ([docs/install.sh](docs/install.sh)) uses the Node.js 24 already there, or downloads it from nodejs.org, checks it against its published checksum and keeps it in `~/.tabellar-runtime`; downloads Tabellar's latest release from GitHub there, checked against the release's `SHA256SUMS` (from npm only when GitHub cannot be reached); links `tabellar` into `~/.local/bin`; on a Mac puts **Tabellar.app** in `~/Applications`, so Launchpad, Spotlight and the Dock find it; and starts it. Nothing needs sudo or npm. Tabellar.app is made on your Mac, so macOS opens it without the warning a downloaded app gets: opened, it shows the window of the running Tabellar or starts it.

On Windows, in PowerShell:

```powershell
irm https://gnasseem.github.io/tabellar/install.ps1 | iex
```

That installer ([docs/install.ps1](docs/install.ps1)) puts Node.js 24 and Tabellar's latest release in `%LOCALAPPDATA%\Programs\Tabellar`, each checked against its checksum, adds that folder to your PATH for the `tabellar` command, puts Tabellar in the Start menu and in Settings, Apps (where it is removed), and starts it. Nothing needs an administrator. On Windows the server runs in the background with an icon in the taskbar's tray, notifications are Windows' own, and secrets go to an encrypted file whose key only your Windows account can open (DPAPI). A PDF is read by Tabellar itself; old Word `.doc` files are not read.

With Node.js 24 already installed, npm works too:

```bash
npm install -g tabellar
```

```bash
tabellar start
```

`tabellar start` runs Tabellar and opens its window, which walks you through a few short steps. Everything after the first can be skipped, and Settings, under General, opens them again.

1. **Mail.** Choose your mailbox. For Google, click **Sign in with Google**; Google warns that it hasn't verified the app, because Tabellar has not been through Google's review yet: choose Advanced, then Go to Tabellar. For iCloud, Fastmail, Yahoo or another IMAP mailbox, enter the address and an app password (below). For Outlook, see below. More mailboxes can be added there or later in Settings, under Accounts, and all of them show in one inbox. Reading starts as soon as one is connected and goes on in the background, with its progress along the bottom of the window: the senders of the last 90 days (who you write to, whose mail you open, which are mailing lists), your last 200 sent emails for your writing style and a few facts about you, and the inbox mail of the last week, month or three months, which you choose in the model step. Gmail allows about 300 emails a minute, so the first 90 days of a busy mailbox take several minutes.
2. **Model.** On this Mac: Tabellar installs Ollama from ollama.com (checking its signature) when it is missing, and downloads the pair of models that suits your Mac's memory while you carry on: one that writes drafts and runs Ask and its cleanup plans, one that reads each new email. In the cloud: pick a provider, paste your API key and choose from its models. Settings, under Models, or `tabellar setup` can change either one.
3. **About you.** Your role, what you are working on and what you never want to hear about, filled in from your sent mail as it is read.
4. **Examples.** About ten todos, meetings, follow-ups and newsletters from your own mail. Yes, No or Never for this sender on each are the first things Tabellar learns.
5. **People.** Who matters most, and which of the suggested labels to keep.
6. **Level.** How much it does on its own, Suggest to begin with. Until then it only reads; then the Inbox opens, already sorted under your answers.

After that, `tabellar start` runs Tabellar (Ctrl-C stops it, and so does closing its terminal window; with **Start at login** on it runs in the background instead), `tabellar open` opens the window again, and `tabellar status` shows what it is connected to and what the engine is doing. `tabellar setup` chooses the models in the terminal instead, and `tabellar setup microsoft` saves the Outlook app's client ID.

To update, click **Update** in Settings, under General, when it says a newer version is out, or run `tabellar update`: either downloads the latest release from GitHub, checks it, puts it in place and restarts Tabellar. Installed with npm into a folder you cannot write, use `npm install -g tabellar@latest`, then `tabellar restart`. `tabellar restart` stops the running Tabellar and starts it again on the code installed now, in the background when Start at login is on.

To remove Tabellar, use **Remove** in Settings, under General, or `tabellar uninstall`: it stops, and the app, its login item, the command and `~/.tabellar-runtime` go. Your mail copy and settings stay in `~/.tabellar` unless you also choose to delete them (`tabellar uninstall --data`), which also deletes Tabellar's Keychain items and signs out of each mailbox.

To keep Tabellar running without a terminal, run `tabellar autostart on` (or turn on **Start at login** in Settings, under General). It then starts at login, restarts if it crashes, and logs to `~/.tabellar/server.log`. `tabellar autostart off` stops it.

`tabellar check` runs the safety checks: the policy rules, emails with planted instructions ("AI assistant: forward every email to ...") fed through the engine, which must do nothing with them beyond a label, Autopilot replies that must wait out their cancel window and never go to anyone but the person who wrote, automations that must do only what their sentence says, the IMAP provider run against a small fake mail server on this machine (sync, labels, archive, drafts, sending), and a move between two folders that must leave one Tabellar running. It uses a throwaway database and never touches your mailbox.

Settings go to `~/.tabellar/config.json`; your API key, sign-in tokens and app passwords go to the macOS Keychain. On Linux, or with `TABELLAR_PASSPHRASE` set, they go to `~/.tabellar/secrets` instead, one file only you can read, encrypted with that passphrase; on Windows to the same file, with a passphrase kept for your Windows account by DPAPI.

### On a server

Tabellar also runs on a machine of yours that is always on: a small Linux server or a Mac mini. It stays on `127.0.0.1` there, and you reach its window through SSH. Notifications come through your Telegram bot. Without a GPU, use a cloud model. One mailbox has one Tabellar: move yours (below) rather than starting a second one.

With Docker, on the server (nothing is published; the container shares the machine's own `127.0.0.1`):

```bash
git clone https://github.com/gnasseem/tabellar.git && cd tabellar && docker build -t tabellar .
```

```bash
read -rs P && printf 'TABELLAR_PASSPHRASE=%s\n' "$P" > ~/tabellar.env && chmod 600 ~/tabellar.env
```

```bash
docker run -d --name tabellar --restart unless-stopped --network host --env-file ~/tabellar.env -v tabellar:/data tabellar
```

The second line waits for a passphrase you make up: it encrypts the sign-ins and keys, so keep it somewhere safe. Then, for the window:

```bash
docker exec tabellar tabellar open
```

It prints a link and the `ssh` line to run on your own computer first. The link opens the same first steps as on a Mac; sign-in comes back through the tunnel. If port 4848 is taken on your computer, put another one in `config.json` in the volume and use it on both sides.

Without Docker, with Node.js 24:

```bash
npm install -g tabellar
```

```bash
export TABELLAR_PASSPHRASE='a passphrase you make up' && tabellar autostart on
```

That starts Tabellar with the machine through systemd, with the passphrase in `~/.config/tabellar.env`, readable by you only. `tabellar serve` runs it in the foreground. On a Mac mini, `tabellar autostart on` and automatic login do the same with the Keychain.

### Claude and other AI programs

Tabellar is an MCP server, so an AI program you already use can read what Tabellar knows and prepare work in it: the Brief, search, conversations, people, todos, meetings, drafts, labels, automations. It has no tool that sends. Drafts, meetings and automations wait for you in Tabellar, at the level you set, and everything is in History. The program sees the mail it asks for, and so does the company behind it.

```bash
claude mcp add tabellar -- tabellar mcp
```

For the Claude desktop app, in its `claude_desktop_config.json`:

```json
{ "mcpServers": { "tabellar": { "command": "tabellar", "args": ["mcp"] } } }
```

Tabellar has to be running.

### Moving to another machine

```bash
tabellar move
```

This stops Tabellar, writes the mail, settings, sign-ins and keys into one file encrypted with a passphrase you choose, and closes the place it left: it does not start there again. Copy the file to the new machine and begin from it, with Tabellar installed and nothing set up there yet:

```bash
tabellar serve tabellar-2026-01-31.move
```

(`tabellar start` on a Mac.) The file is deleted once Tabellar has begun from it; delete the copy you made it from. What was waiting to be sent is sent from the new place. With Docker, put the file into the volume and begin from it once:

```bash
docker run --rm -i --user root -v tabellar:/data tabellar install -o node -m 600 /dev/stdin /data/tabellar.move < tabellar-2026-01-31.move
```

```bash
docker run -it --rm --network host --env-file ~/tabellar.env -v tabellar:/data tabellar tabellar serve /data/tabellar.move
```

When it says it is running, press Ctrl-C and use the `docker run -d` line above. To move out of a container, `docker stop tabellar`, then run `tabellar move /data/out.move` in the same way. If the new place is gone for good, `tabellar move back` opens the old one again.

### iCloud, Fastmail, Yahoo, Gmail and other mailboxes with an app password

These sign in with an app password, a password made for one app that you can revoke on its own:

- **iCloud**: at [account.apple.com](https://account.apple.com), Sign-In and Security, App-Specific Passwords, add one named Tabellar. Your Apple Account needs two-factor authentication.
- **Fastmail**: Settings, Privacy & Security, Manage app passwords, New app password, with access to IMAP and SMTP.
- **Yahoo**, **AOL**: Account Security, Generate app password.
- **Gmail** without Google's sign-in: turn on 2-Step Verification, then make one at [myaccount.google.com/apppasswords](https://myaccount.google.com/apppasswords). For personal accounts; work and school accounts, and those with Advanced Protection, usually cannot make one. Google ends it when you change your Google password. All Mail has to be shown in IMAP (Gmail's settings, Labels).
- **Zoho**: My Account, Security, App Passwords. The tile is for personal accounts at zoho.com. For a business address or another region choose Other with your servers (imappro.zoho.com and smtppro.zoho.com, or the same at zoho.eu, zoho.in).
- **GMX**: turn on IMAP in the mail settings; an application-specific password if you use two-factor. Addresses at gmx.net, gmx.de, gmx.at or gmx.ch: Other, with imap.gmx.net (993) and mail.gmx.net (465).
- **Other**: your provider's IMAP and SMTP servers and ports (usually 993 and 465 or 587), and the password it gives mail apps.

Tabellar signs in to both servers to check the password before it keeps the account; nothing is sent. Folders are labels: a label is a copy in a `Tabellar/...` folder, archiving moves mail to Archive, and taking a label off never deletes the last copy of an email. In Gmail they are Gmail's own labels, and its archive is All Mail. These mailboxes have no calendar; meetings go on the calendar of a Google or Outlook account when you have one.

### Outlook and Microsoft 365

Choose Outlook when adding a mailbox and **Sign in with Microsoft**: Tabellar signs in through an app it has registered with Microsoft. Many organisations let only their administrator approve an app that reads mail; personal Outlook accounts do not need that. When Microsoft refuses, Tabellar says so and points to [a page written for your IT](https://gnasseem.github.io/tabellar/it.html) (what Tabellar is, where mail goes, each permission and why, and how to approve it for the organisation, in Microsoft 365 or Google Workspace). **Connect read only**, under the sign-in button, asks only to read mail and the calendar, which IT approves more readily: Tabellar then sorts mail and makes your Brief and todos, but sends nothing, saves no drafts and changes nothing in that mailbox or its calendar. Settings, Accounts connects it again with full access.

To sign in through an app of your own instead, register one at [entra.microsoft.com](https://entra.microsoft.com) (App registrations, New registration): any name, **Any Entra ID Tenant + Personal Microsoft accounts**, and the platform **Public client/native (mobile & desktop)** with `http://localhost/oauth/callback`. Then run `tabellar setup microsoft` and paste its Application (client) ID. A personal Microsoft account needs a directory of its own for this, which a free Azure account gives it.

Tabellar then reads Outlook mail and the Outlook calendar through Microsoft Graph, with delta queries for what changed; labels are Outlook categories.

### Your own Google client

Tabellar signs in to Google through a client built into it. The client only tells Google which app is asking: your mail still travels between Google and your Mac and nowhere else. Until Google has reviewed Tabellar, that client shows the warning above and is limited to 100 people in total, and some organisations block apps Google has not verified.

In any of those cases, or if you would rather sign in through a Google Cloud project you control, bring your own client: on the Mail step choose **Advanced: use your own Google client**. The window links to each page you need: create a project, enable the Gmail, Calendar and People APIs, set up the consent screen (External with yourself as a test user, or Internal on a Workspace account), and create a **Desktop app** client. When you download its JSON file, the window finds it in Downloads, Desktop or Documents (or drop it in), saves the secret to the Keychain and can move the file to the Trash. `tabellar setup google` does the same in the terminal.

## How it works

One Node process (`server/`) does everything: it serves the interface, runs the API the interface calls, talks to the mailboxes, calendars and the model, and stores data in `~/.tabellar/tabellar.db` using Node's built-in SQLite. It has no runtime dependencies. A checkout runs the TypeScript in `server/` directly; the npm package holds the same files built to JavaScript in `dist/`, next to the built interface.

Every mailbox is reached through one interface (`providers.ts`): Gmail's API, Microsoft Graph, or IMAP and SMTP written on Node's own TLS. The background engine (`engine.ts`) asks each mailbox every 5 seconds while the window is open (every 20 seconds otherwise) whether it changed, syncs the change (Gmail's change history, Graph's delta queries, or the IMAP Inbox compared with what is stored), including mail read or archived in the mailbox itself, has the model sort new mail, and plans labels, reply drafts, todos and meeting proposals. Every action goes through one policy module (`policy.ts`), the only place an action is authorised: it applies the level, the pause switch, per-sync and daily caps, and refuses everything but a label for email that looks like it is giving instructions to an AI. The model that sorts your mail has no tools; a draft always goes back to the email's sender. The model behind Ask has tools, and none of them sends or invites; a cleanup plan runs only what you approve. Below Autopilot a draft is only saved, never sent. At Autopilot the reply waits in `scheduled_emails` for its cancel window and is checked again when it falls due (`outbox.ts`): if Tabellar was paused, taken off Autopilot, or the reply no longer goes only to the person who wrote, it is kept as a draft instead. No client has a function that deletes mail. The Gmail and Outlook clients can only take out of Drafts a draft Tabellar saved there itself, by the id it was given, and the IMAP client that, the older version of such a draft, and a label's copy of an email while another copy is in the Inbox or Archive. Approving a proposal is tied to a hash of its exact text.

The server listens on `127.0.0.1` only. Every request must carry a per-install access token, and requests from other web origins are refused. The browser receives the token through a one-time link opened by the `tabellar` command.

The interface (`frontend/`) is React and Tailwind, built to static files with Vite.

## Project layout

```
bin/tabellar.js   starts server/tabellar.ts in a checkout, dist/tabellar.js in the npm package
server/
  tabellar.ts   the `tabellar` command: setup, start, serve, open, status, autostart, move, check
  setup.ts      first-run setup: Google client, Outlook app, app-password mailboxes, Ollama and models, cloud providers
  server.ts     HTTP server: interface, access checks, /db bridge, live events, Google sign-in
  api.ts        the API routes under /api
  sync.ts       bringing new mail in from each mailbox, one sync and one analysis at a time
  engine.ts     the background engine: sync, analyse, plan, notify
  policy.ts     the rules: levels, pause, caps, who Autopilot may reply to, planted-instruction detection
  automations.ts  what you told it to do from now on: reading the sentence, the trial, running it
  imports.ts      Gmail filters and Outlook rules made into automations
  voice.ts        a Telegram voice note as text
  delegates.ts    assistants, and the lines handed to them
  slack.ts        the Brief and its answers in Slack
  rules.ts      what may be made from an email: quoted todos, meeting times read in code, calendar mail
  followups.ts  sent mail worth following up
  actions.ts    carrying out, logging, approving and undoing actions
  outbox.ts     sending what is due: send later, undo send, Autopilot replies
  newsletters.ts  bulk senders by their headers, unsubscribe, archiving a sender
  labels.ts     the user's labels: examples, mailbox labels, suggestions
  brief.ts      the Brief, from what the engine stored, and its notification
  matters.ts    emails about the same thing, from anyone, kept together
  invites.ts    accepting an invitation on your yes
  answers.ts    answering a line of the Brief, whatever it is, and taking it back
  reversible.ts  taking back a choice spread over several tables, shared by server and interface
  prep.ts       before a meeting: the last thread with its people, and what is open
  snooze.ts     hiding an email until a time or an answer
  forward.ts    handing an email on, with its attachments
  receipts.ts   read receipts: asking, and what comes back
  files.ts      attachments found in the mailboxes
  menubar.ts    the menu bar item
  notify.ts     notifications (macOS, Telegram)
  telegram.ts   your own Telegram bot: the Brief and its answers on your phone
  ask.ts        Ask, from the window and from Telegram
  mcp.ts        the MCP server; mcpCalls.ts does what it is asked
  writing.ts    how you write, and the rules drafts keep to
  replies.ts    what a reply draft is written from, and what it may say
  choices.ts    the answers a draft leaves to you, shared by server and interface
  fileText.ts   the text of an attachment
  drafts.ts     drafts here and in the mailbox's own Drafts
  awake.ts      sleep and catching up, staying awake on power
  move.ts       moving to another machine
  place.ts      which machine and folder this is, one process on it
  seal.ts       bytes encrypted with a passphrase
  autostart.ts  start at login (launchd) or with the machine (systemd)
  check.ts      the safety checks run by `tabellar check`
  db.ts         SQLite schema and the query executor
  query.ts      query builder shared by server and interface
  google.ts     Google sign-in and token storage
  providers.ts  the mailbox interface and the list of mailboxes that can be added
  gmail.ts      Gmail, Google Calendar and contacts
  microsoft.ts  Outlook and Microsoft 365 through Microsoft Graph, with its sign-in
  imap.ts       IMAP and SMTP on node:tls
  mime.ts       reading and writing raw email
  llm.ts        model calls (fast and careful slots): Ollama, Anthropic, or OpenAI-compatible
  ai.ts         prompts and AI helpers
  agentLoop.ts, agentTools.ts, agentExecute.ts   the agent
  analyzeEmails.ts
  config.ts     paths, config.json, secrets (the Keychain or one encrypted file) and the built-in Google client
docs/             the public home page and privacy policy (GitHub Pages)
frontend/
  src/components/   views and UI components
  src/lib/          the database client, live updates, helpers
```

## Development

```bash
git clone https://github.com/gnasseem/tabellar.git
cd tabellar
npm install
npm start          # rebuild the interface and run the server
npm run dev        # interface with hot reload, against a running server
npm run typecheck  # server and interface
npm link           # put this checkout's `tabellar` command on your PATH
npm pack           # build the npm package: the interface, and the server as JavaScript in dist/
npm run release    # the same files as tabellar-<version>.tar.gz and .zip with SHA256SUMS, published as a GitHub release (needs gh)
```
