import { randomBytes } from "node:crypto";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import { parse } from "dotenv";
import { generateVAPIDKeys } from "web-push";

if (!existsSync(".env")) {
  const email = process.argv[2];
  if (!email || !/^[-a-zA-Z0-9._+]+@[a-zA-Z0-9.-]+\.[a-zA-Z]+$/.test(email)) throw Error("Run npm run setup -- your-contact@example.com with your contact email");
  const keys = generateVAPIDKeys();
  writeFileSync(
    ".env",
    ["XMPP_DOMAIN=localhost", "COMPONENT_URL=xmpp://127.0.0.1:5347", `COMPONENT_SECRET=${randomBytes(32).toString("hex")}`, `VAPID_CONTACT=mailto:${email}`, `VAPID_PUBLIC=${keys.publicKey}`, `VAPID_PRIVATE=${keys.privateKey}`, ""].join(
      "\n",
    ),
    { mode: 0o600, flag: "wx" },
  );
}
const config = parse(readFileSync(".env"));
console.log(
  "Keep this private. Add the following item under listen in ejabberd.yml\n" +
    '  - port: 5347\n    ip: "127.0.0.1"\n    module: ejabberd_service\n    hosts:\n      push.' +
    config.XMPP_DOMAIN +
    ':\n        password: "' +
    config.COMPONENT_SECRET +
    '"',
);
