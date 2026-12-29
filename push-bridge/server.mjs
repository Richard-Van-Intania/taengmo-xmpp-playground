import { DatabaseSync } from "node:sqlite";
import { component } from "@xmpp/component";
import { config } from "dotenv";
import { sendNotification, setVapidDetails } from "web-push";
import { attach } from "./bridge.mjs";

config({ quiet: true });
process.umask(0o077);
const { XMPP_DOMAIN, COMPONENT_SECRET, COMPONENT_URL, VAPID_PUBLIC, VAPID_PRIVATE, VAPID_CONTACT } = process.env;
if (!XMPP_DOMAIN || !COMPONENT_URL || !COMPONENT_SECRET || !VAPID_CONTACT || !VAPID_PUBLIC || !VAPID_PRIVATE) throw Error("Run npm run setup first");
setVapidDetails(VAPID_CONTACT, VAPID_PUBLIC, VAPID_PRIVATE);
const db = new DatabaseSync(process.env.DEVICE_DB ?? "devices.sqlite");
const xmpp = component({ service: COMPONENT_URL, domain: `push.${XMPP_DOMAIN}`, password: COMPONENT_SECRET });
attach(xmpp, db, XMPP_DOMAIN, VAPID_PUBLIC, (sub, test) => sendNotification(sub, JSON.stringify({ test }), { TTL: 300, timeout: 6000, urgency: "normal", topic: test ? "taengmo-test" : "taengmo-chat" }));
xmpp.on("error", (e) => console.error("Component connection error", e.code ?? e.name));
xmpp.on("online", () => console.log(`Push bridge online at push.${XMPP_DOMAIN}`));
xmpp.on("offline", () => console.log("Push bridge offline"));
await xmpp.start();
