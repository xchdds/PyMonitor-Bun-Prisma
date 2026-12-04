import { appRoot } from "@prisma/composer";
import { rawPostgres, variable } from "@prisma/composer-prisma-cloud";
import webService from "./src/service.ts";

export default appRoot("pymonitor-bun", ({ provision }) => {
  const db = provision(rawPostgres({ name: "database" }));
  const sessionSecret = provision(variable.secret({ name: "SESSION_SECRET" })); // Signs session cookies.
  const cronToken = provision(variable.secret({ name: "CRON_TOKEN" })); // Authenticates the external scheduler calling /api/run-checks.
  const adminUser = provision(variable({ name: "ADMIN_USER" })); // Username of the seeded first admin account.
  const adminPassword = provision(variable.secret({ name: "ADMIN_PASSWORD" })); // Password of the seeded first admin account.
  const telegramBotToken = provision(variable.secret({ name: "TELEGRAM_BOT_TOKEN" })); // Sends Telegram alerts on monitor state changes.
  const telegramChatId = provision(variable({ name: "TELEGRAM_CHAT_ID" })); // Telegram chat that receives the alerts.
  provision(webService, {
    deps: { db },
    input: { sessionSecret, cronToken, adminUser, adminPassword, telegramBotToken, telegramChatId },
  });
});
