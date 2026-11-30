# The Tabellar+ service

Two plans, one service (`server.ts`, `pages.ts`), one Node process with one SQLite file:

- **Tabellar+**: Tabellar on the person's own computer, with the AI paid by us. Their code is exchanged for a model key of their own with a monthly limit, at Vercel's AI Gateway (when `VERCEL_TOKEN` is set) or OpenRouter. Mail goes from their computer to the model, never through this service.
- **Tabellar++**: the same, on a server of their own, so it works with their computer off. Each server is a container on the machine this service runs on, at `tabellar-<id>.DOMAIN`, on a network only Caddy joins.

## Running it

One Linux machine with Docker (a 4 GB Hetzner Cloud server holds the service and about six Tabellar++ servers), and a name whose subdomains all point at it: a wildcard DNS record `*.DOMAIN` and `DOMAIN` itself, or with no domain `1-2-3-4.sslip.io` for the machine at 1.2.3.4. Changing `DOMAIN` later changes every server's address, and passkeys made at the old one stop working.

```bash
curl -fsSL https://get.docker.com | sh
git clone https://github.com/gnasseem/tabellar && cd tabellar
docker build --target hosted -t tabellar-hosted .
cd plus
nano .env
docker compose up -d --build
```

`plus/.env` (never in git or in an image):

| | |
|---|---|
| `DOMAIN`, `PUBLIC_URL` | the name, and `https://` before it |
| `MASTER` | 32 characters or more (`openssl rand -base64 48`); every server's secrets are made from it. Lost, the servers' sign-ins cannot be opened again |
| `VERCEL_TOKEN`, `VERCEL_TEAM` | a Vercel access token and the team id (`team_...`) whose AI Gateway credit pays. Vercel's Hobby plan is for non-commercial use: free codes only, until the team is on Pro |
| `OPENROUTER_MANAGEMENT_KEY` | where keys are made without `VERCEL_TOKEN`. A key stays where it was made |
| `IMAGE` | `tabellar-hosted`; `MAX_SERVERS`, 6 by default |
| `PADDLE_WEBHOOK_SECRET`, `PADDLE_CLIENT_TOKEN`, `PADDLE_PRICE_PLUS`, `PADDLE_PRICE_PLUSPLUS`, `PADDLE_SANDBOX=1` | payments, with the webhook at `/paddle` and the `subscription.*` events |
| `OPEN=1` | anyone can pay; without it, invitations only |
| `TELEGRAM_MANAGER`, `TELEGRAM_MANAGER_TOKEN` | the bot that makes Telegram bots in one tap: its username and token, with "Bot management" turned on in BotFather. Its webhook is `/telegram` |

Backups are the machine's (Hetzner's daily backups keep 7). Microsoft's app needs `PUBLIC_URL/oauth/microsoft` as a redirect URI. Tabellar offers Tabellar+ when `PLUS_URL` in `server/config.ts` is set.

## Commands

In `plus/`, `docker compose exec plus node plus/server.ts` and:

- `invite plus` or `invite plusplus`: a code without a payment, printed as a link. A free code can have its own monthly model limit in dollars and an end in months: `invite plus 1 6` costs at most $1 a month and stops after six months. A Tabellar+ code costs only its model use, about $0.50 a month for 160 emails a week on the Gemma models; a Tabellar++ code also takes a sixth of the machine.
- `gift plus <uses>` or `gift plusplus <uses>`, with the same dollars and months: one short code (`XXXX-XXXX-XXXX`) for friends, good for that many people, printed with a link to the front page that fills it in. Each who enters it, on the front page or (for Tabellar+) in Tabellar's own code field, gets a code of their own as if invited. `gift plus 5 1 6`: five friends, $1 a month each, six months.
- `list`, `end <id>`, `end <gift>` (its uses left are gone; those who used it keep theirs).
- `update tabellar-hosted`, after `git pull` and the `docker build` above: every server on the new image, keeping its data.

```bash
PLUS_DB=:memory: MASTER=0123456789012345678901234567890123 PUBLIC_URL=https://plus.example node plus/server.ts check
```
