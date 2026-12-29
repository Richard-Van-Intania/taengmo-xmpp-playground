import assert from "node:assert/strict";
import { randomBytes } from "node:crypto";
import { readFileSync } from "node:fs";
import { DatabaseSync } from "node:sqlite";
import test from "node:test";
import { runInNewContext } from "node:vm";
import { component, xml } from "@xmpp/component";
import { generateRequestDetails, generateVAPIDKeys } from "web-push";
import { attach } from "./bridge.mjs";

const ns = "urn:taengmo:webpush:1";
const alice = "alice@localhost/desktop",
  bob = "bob@localhost/mobile";
const register = (sub) => xml("register", ns, JSON.stringify(sub));
const sub = { endpoint: "https://fcm.googleapis.com/fcm/send/example", keys: { auth: randomBytes(16).toString("base64url"), p256dh: generateVAPIDKeys().publicKey } };
const publish = (node) => xml("pubsub", "http://jabber.org/protocol/pubsub", xml("publish", { node }, xml("item", {}, xml("notification", "urn:xmpp:push:0"))));
function fixture(t, deliver) {
  const db = new DatabaseSync(":memory:");
  t.after(() => db.close());
  const xmpp = component({ domain: "push.localhost", service: "xmpp://127.0.0.1:5347", password: "test" });
  attach(xmpp, db, "localhost", "publicKey", deliver);
  return (from, child, type = "set") =>
    new Promise((resolve, reject) => {
      xmpp.send = async (reply) => resolve(reply);
      xmpp.removeAllListeners("error");
      xmpp.once("error", reject);
      xmpp.emit("element", xml("iq", { type, id: "id1", from, to: "push.localhost" }, child));
    });
}
test("local device registration, account isolation, server delivery and opt-out", async (t) => {
  const calls = [];
  const send = fixture(t, async (device, isTest) => calls.push({ device, isTest }));
  assert.equal((await send(alice, xml("key", ns), "get")).getChildText("key"), "publicKey");
  assert.equal((await send("bob@remote.org/mobile", register(sub))).attrs.type, "error");
  assert.equal((await send(alice, register({ ...sub, endpoint: "https://localhost/" }))).attrs.type, "error");
  const node = (await send(alice, register(sub))).getChild("registered").attrs.node;
  assert.equal((await send(alice, register(sub))).getChild("registered").attrs.node, node);
  assert.equal((await send(bob, register(sub))).attrs.type, "error");
  assert.equal((await send(bob, xml("test", { xmlns: ns, node }))).attrs.type, "error");
  await send(bob, xml("remove", { xmlns: ns, node }));
  assert.equal((await send(alice, xml("test", { xmlns: ns, node }))).attrs.type, "result");
  assert.equal((await send(bob, publish(node))).attrs.type, "error");
  assert.equal((await send("localhost", publish(node))).attrs.type, "result");
  assert.deepEqual(calls, [
    { device: sub, isTest: true },
    { device: sub, isTest: false },
  ]);
  await send(alice, xml("remove", { xmlns: ns, node }));
  assert.equal((await send("localhost", publish(node))).attrs.type, "error");
});
test("expired subscriptions are deleted", async (t) => {
  let count = 0;
  const send = fixture(t, () => {
    count++;
    throw Object.assign(new Error("gone"), { statusCode: 410 });
  });
  const node = (await send(alice, register(sub))).getChild("registered").attrs.node;
  for (let i = 0; i < 2; i++) assert.equal((await send("localhost", publish(node))).attrs.type, "error");
  assert.equal(count, 1);
});
test("Web Push request can be generated without sending it", () => {
  const request = generateRequestDetails(sub, "test", { vapidDetails: { subject: "mailto:test@example.org", ...generateVAPIDKeys() } });
  assert.ok(request.headers.Authorization);
  assert.ok(request.body.length);
});
test("worker ignores message content and opens only the app", async () => {
  const listeners = {},
    alerts = [];
  let opened, waiting;
  const self = {
    registration: { showNotification: (...args) => alerts.push(args) },
    location: { origin: "https://example.org" },
    clients: {
      matchAll: async () => [],
      openWindow: (url) => {
        opened = url;
      },
    },
    addEventListener: (name, fn) => {
      listeners[name] = fn;
    },
  };
  runInNewContext(readFileSync(new URL("../public/taengmo-push.js", import.meta.url), "utf8"), { self, URL });
  const waitUntil = (p) => {
    waiting = p;
  };
  listeners.push({ waitUntil, data: { json: () => ({ body: "private" }) } });
  await waiting;
  assert.equal(alerts[0][1].body, "New message");
  listeners.notificationclick({ notification: { close() {} }, waitUntil });
  await waiting;
  assert.equal(opened, "https://example.org/");
});
