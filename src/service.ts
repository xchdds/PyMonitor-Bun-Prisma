import node from "@prisma/composer/node";
import { compute, rawPostgres } from "@prisma/composer-prisma-cloud";
import { type } from "arktype";
import { field, secretString } from "@prisma/composer/arktype";

export default compute({
  name: "web",
  deps: { db: rawPostgres() },
  input: type({
    "sessionSecret?": secretString(),
    "cronToken?": secretString(),
    "adminUser?": field(type("string")),
    "adminPassword?": secretString(),
    "telegramBotToken?": secretString(),
    "telegramChatId?": field(type("string")),
  }),
  build: node({ module: import.meta.url, entry: "../dist/server.mjs" }),
});
