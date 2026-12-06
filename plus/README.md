# The Tabellar+ service

Two plans, one service (`server.ts`, `pages.ts`), one Node process with one SQLite file:

- **Tabellar+**: Tabellar on the person's own computer, with the AI paid by us. Their code is exchanged for a model key of their own with a monthly limit, at Vercel's AI Gateway (when `VERCEL_TOKEN` is set) or OpenRouter. Mail goes from their computer to the model, never through this service.
- **Tabellar++**: the same, on a server of their own, so it works with their computer off. Each server is a container on the machine this service runs on, at `tabellar-<id>.DOMAIN`, on a network only Caddy joins.

## Running it

One Linux machine with Docker: a DigitalOcean Droplet (Ubuntu 24.04, Basic, with your SSH key and weekly Backups on). The smallest, 512 MB for $4 a month, holds the service and one Tabellar++ server (`MAX_SERVERS=1`), with swap and the image built on a Mac (below); each further GB holds about two more, and Resize changes it in place. Give it a Cloud Firewall that lets in only 22, 80 and 443 (Docker's published ports go around `ufw`). Then a name whose subdomains all point at it: a wildcard DNS record `*.DOMAIN` and `DOMAIN` itself, or with no domain `1-2-3-4.sslip.io` for the machine at 1.2.3.4. Changing `DOMAIN` later changes every server's address, and passkeys made at the old one stop working.

```bash
ssh root@<the Droplet's address>
fallocate -l 2G /swapfile && chmod 600 /swapfile && mkswap /swapfile && swapon /swapfile && echo '/swapfile none swap sw 0 0' >> /etc/fstab
curl -fsSL https://get.docker.com | sh
git clone https://github.com/gnasseem/tabellar && cd tabellar
docker build --target hosted -t tabellar-hosted .
cd plus
nano .env
docker compose up -d --build
```

Under 2 GB, skip the `docker build` of `tabellar-hosted` there (it builds the whole interface) and build it on a Mac with Docker (Colima) instead, then send it over:

```bash
docker buildx build --platform linux/amd64 --target hosted -t tabellar-hosted --load .
docker save tabellar-hosted | gzip | ssh root@<the Droplet's address> 'gunzip | docker load'
```

`plus/.env` (never in git or in an image):

| | |
|---|---|
| `DOMAIN`, `PUBLIC_URL` | the name, and `https://` before it |
| `MASTER` | 32 characters or more (`openssl rand -base64 48`); every server's secrets are made from it. Lost, the servers' sign-ins cannot be opened again |
| `VERCEL_TOKEN`, `VERCEL_TEAM` | a Vercel access token and the team id (`team_...`) whose AI Gateway credit pays. Vercel's Hobby plan is for non-commercial use: free codes only, until the team is on Pro |
| `OPENROUTER_MANAGEMENT_KEY` | where keys are made without `VERCEL_TOKEN`. A key stays where it was made |
| `IMAGE` | `tabellar-hosted`; `MAX_SERVERS`, 6 by default |
| `PADDLE_WEBHOOK_SECRET`, `PADDLE_CLIENT_TOKEN`, `PADDLE_PRICE_PLUS`, `PADDLE_PRICE_PLUSPLUS`, `PADDLE_SANDBOX=1` | payments, not used for now. Once set, anyone can pay, with the webhook at `/paddle` and the `subscription.*` events, and `PUBLIC_URL/plus` and `PUBLIC_URL/plusplus` open that plan's checkout. Without them both plans are by invitation: codes from `invite` and `gift` are the only way in |
| `TELEGRAM_MANAGER`, `TELEGRAM_MANAGER_TOKEN` | the bot that makes Telegram bots in one tap: its username and token, with "Bot management" turned on in BotFather. Its webhook is `/telegram` |

Backups are the Droplet's (weekly, each kept 4 weeks). Microsoft's app needs `PUBLIC_URL/oauth/microsoft` as a redirect URI. Tabellar offers Tabellar+ from the service at `PLUS_URL` in `server/config.ts` (this one, unless `TABELLAR_PLUS_URL` says otherwise), and its one-tap Telegram bot only once `TELEGRAM_MANAGER` is set.

## Updating

`sh plus/update.sh install` (once, as root) sets a timer that brings the machine to GitHub's `main` every 10 minutes: the service rebuilt, and the Tabellar++ servers made anew on the new image only when it changed. `sh plus/update.sh now` does it at once. A push is all an update takes.

## The dashboard

`docker compose exec plus node plus/server.ts admin` prints its link, `PUBLIC_URL/admin#<secret>`; open it once and the browser keeps the secret. The same is in Tabellar's Settings, Plan, on a Mac whose Keychain holds the secret as `plus-admin`. There: a link for each friend (who it is for, the plan, the AI a month or no limit), everyone given one, and End. A Tabellar+ link opens `PUBLIC_URL/g/<code>`, which shows the one install line with the code in it (`TABELLAR_PLUS=<code>`, so Tabellar starts with the AI on); a Tabellar++ link is the new server's own, where the friend makes a passkey. The secret is made from `MASTER`.

## The waiting list

While payments are off, the front page has **Ask to join**: an email address and a plan. The browser keeps a page (`/wait`) that says where the request stands and, once you press **Let in** under Asked to join in the dashboard, opens the new Tabellar++ server (where they make a passkey) or Tabellar+'s install line with a code in it. Nothing is sent to the address: write to them yourself if you want to. Five requests a day from one address, 500 waiting at most. With payments on, the list is gone and the plans are paid for instead.

## Commands

In `plus/`, `docker compose exec plus node plus/server.ts` and:

- `invite plus` or `invite plusplus`: a code without a payment. A free code can have its own monthly model limit in dollars (`none`: no limit) and an end in months: `invite plus 1 6` costs at most $1 a month and stops after six months. A Tabellar+ code costs only its model use, about $0.50 a month for 160 emails a week on the Gemma models; a Tabellar++ code also takes a sixth of the machine.
- `gift plus <how many>` or `gift plusplus <how many>`, with the same dollars and months: short codes (`XXXX-XXXX-XXXX`), one per friend, each good once, printed with their `PUBLIC_URL/g/<code>` link. Whoever enters one, on the front page or (for Tabellar+) in Tabellar's own code field, gets a code of their own as if invited. `gift plus 5 1 6`: five codes, $1 a month each, six months.
- `list`, `end <id>`, `end <gift>` (a gift not used yet stops working).
- `update tabellar-hosted`: every server on the new image, keeping its data (`update.sh` does this).

```bash
PLUS_DB=:memory: MASTER=0123456789012345678901234567890123 PUBLIC_URL=https://plus.example node plus/server.ts check
```
