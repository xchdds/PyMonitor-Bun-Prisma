import node from "@prisma/composer/node";
import { compute, rawPostgres } from "@prisma/composer-prisma-cloud";
import { field, secretString } from "@prisma/composer/arktype";
import { type } from "arktype";

const input = type({
  sessionSecret: secretString(),
  "cronToken?": secretString(),
  "adminUser?": field(type("string")),
  "adminPassword?": secretString(),
  "telegramBotToken?": secretString(),
  "telegramChatId?": field(type("string")),
});

export default compute({
  name: "web",
  deps: { db: rawPostgres() },
  build: node({ module: import.meta.url, entry: "../dist/server.mjs" }),
  input,
});
