import { appRoot } from "@prisma/composer";
import { rawPostgres, variable } from "@prisma/composer-prisma-cloud";
import webService from "./src/service.ts";

export default appRoot("pymonitor-bun", ({ provision }) => {
  const db = provision(rawPostgres({ name: "database" }));
  const sessionSecret = provision(variable.secret({ name: "SESSION_SECRET" })); // Signs admin session cookies.
  const cronToken = provision(variable.secret({ name: "CRON_TOKEN" })); // Authenticates the external scheduler that triggers monitor checks.
  const adminUser = provision(variable({ name: "ADMIN_USER" })); // Username of the admin account seeded on first start.
  const adminPassword = provision(variable.secret({ name: "ADMIN_PASSWORD" })); // Password of the admin account seeded on first start.
  const telegramBotToken = provision(variable.secret({ name: "TELEGRAM_BOT_TOKEN" })); // Authenticates the Telegram bot that sends monitor alerts.
  const telegramChatId = provision(variable({ name: "TELEGRAM_CHAT_ID" })); // Telegram chat that receives monitor alerts.
  provision(webService, {
    deps: { db },
    input: {
      sessionSecret,
      cronToken,
      adminUser,
      adminPassword,
      telegramBotToken,
      telegramChatId,
    },
  });
});
