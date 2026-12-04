# PyMonitor Bun + Prisma Compute

A fresh Bun/TypeScript rewrite for Prisma Compute + Prisma Postgres.
No SQLite or persistent local files are used.

## Features
- Admin login and password change
- Dashboard and monitor CRUD
- HTTP/HTTPS, TCP, Ping (where ICMP is permitted)
- SSL certificate expiry lookup
- Check history and response-time chart
- Telegram alerts on state changes
- Public status page, `/health`, `/api/summary`
- Chinese/English UI

## Important scheduling note
Prisma Compute does not provide a built-in cron timer in the web service. Use an external scheduler
(e.g. cron-job.org) to call `POST https://YOUR-APP/api/run-checks` once per minute with header
`x-cron-token: YOUR_CRON_TOKEN`. Configure the same `CRON_TOKEN` as a production secret.
The check endpoint processes due monitors and writes results to Postgres. Do not rely on an in-memory
background loop: Compute instances can scale to zero or restart.

## Deploy
This repository is intended for Bun + Prisma Composer. Requirements:
- Node.js 22.18+ (for Prisma CLI/Composer)
- Bun 1.3+
- A Prisma account

1. Upload/extract this project into a GitHub repository.
2. On a computer or a cloud terminal with Node/Bun installed:
   ```bash
   bun install
   bun run build
   bunx prisma auth login
   bunx prisma deploy
   ```
3. The first deploy provisions the Postgres database declared in `module.mjs`.
4. The CLI prints the public URL. Open it and complete first-run setup if no admin exists.
5. Set `CRON_TOKEN` in the Prisma project production environment before scheduling checks:
   ```bash
   bunx prisma project env add CRON_TOKEN=YOUR_LONG_RANDOM_SECRET --role production
   ```
   Then redeploy.
6. In cron-job.org create a one-minute job:
   - URL: `https://YOUR-APP/api/run-checks`
   - Method: POST
   - Header: `x-cron-token: YOUR_LONG_RANDOM_SECRET`

## Initial admin
Set `ADMIN_USER` and `ADMIN_PASSWORD` as production environment variables before first deploy if desired.
Otherwise the first-run page lets you create the first admin. Passwords are stored as Bun argon2id hashes.

## Notes
- Ping uses the system `ping` command; Prisma Compute may not permit ICMP. HTTP/HTTPS and TCP are the reliable checks.
- SSL expiry is checked for HTTPS targets.
- Telegram is optional; set `TELEGRAM_BOT_TOKEN` and `TELEGRAM_CHAT_ID`.
- Keep the project and database in the same Prisma region. Do not change region after first deploy.
- Back up your Postgres data separately. Free Prisma Postgres has no automatic backups according to current platform docs.
