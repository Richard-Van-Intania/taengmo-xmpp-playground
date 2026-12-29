import { randomBytes } from "node:crypto";
import { xml } from "@xmpp/component";

const NS = "urn:taengmo:webpush:1";
const push = "urn:xmpp:push:0";
const pubsub = "http://jabber.org/protocol/pubsub";
const error = (condition, type = "cancel") => xml("error", { type }, xml(condition, "urn:ietf:params:xml:ns:xmpp-stanzas"));

function subscription(raw) {
  if (raw.length > 5000) return;
  try {
    const { endpoint, keys } = JSON.parse(raw);
    const url = new URL(endpoint);
    const valid =
      (url.hostname === "fcm.googleapis.com" && /^\/(fcm\/send|wp\/[^/]+)\/.+/.test(url.pathname)) ||
      (url.hostname === "updates.push.services.mozilla.com" && url.pathname.startsWith("/wpush/")) ||
      (url.hostname === "web.push.apple.com" && url.pathname.length > 1) ||
      (url.hostname.endsWith(".notify.windows.com") && url.pathname.startsWith("/w/"));
    if (!valid || url.protocol !== "https:" || url.port || url.username || url.password || url.hash || url.href !== endpoint) return;
    if (!/^[\w-]{87}$/.test(keys.p256dh) || !/^[\w-]{22}$/.test(keys.auth)) return;
    return { endpoint, keys: { auth: keys.auth, p256dh: keys.p256dh } };
  } catch {
    return;
  }
}

export function attach(xmpp, db, domain, publicKey, deliver) {
  const service = `push.${domain}`;
  const iq = xmpp.iqCallee;
  db.exec("CREATE TABLE IF NOT EXISTS devices (node TEXT PRIMARY KEY, account TEXT NOT NULL, endpoint TEXT UNIQUE NOT NULL, data TEXT NOT NULL, tested INTEGER DEFAULT 0)");
  const lookup = db.prepare("SELECT * FROM devices WHERE node = ?");
  const remove = db.prepare("DELETE FROM devices WHERE node = ?");
  // The component trusts the connected XMPP server to supply the sender.
  // Never accept an account identity from the browser subscription payload.
  function owner({ stanza, from }) {
    if (!stanza.attrs.from || stanza.attrs.to !== service || from?.domain !== domain || !from.local || !from.resource) return;
    return from.bare().toString();
  }
  iq.get(NS, "key", (ctx) => (owner(ctx) ? xml("key", NS, publicKey) : error("forbidden", "auth")));
  iq.set(NS, "register", (ctx) => {
    const account = owner(ctx);
    if (!account) return error("forbidden", "auth");
    const sub = subscription(ctx.element.getText());
    if (!sub) return error("not-acceptable", "modify");
    const existing = db.prepare("SELECT * FROM devices WHERE endpoint=?").get(sub.endpoint);
    if (existing && existing.account !== account) return error("conflict");
    if (!existing && db.prepare("SELECT count(*) AS n FROM devices WHERE account=?").get(account).n >= 10) return error("resource-constraint", "wait");
    const node = existing?.node ?? randomBytes(32).toString("hex");
    db.prepare("INSERT INTO devices(node,account,endpoint,data) VALUES(?,?,?,?) ON CONFLICT(node) DO UPDATE SET data=excluded.data").run(node, account, sub.endpoint, JSON.stringify(sub));
    return xml("registered", { xmlns: NS, node });
  });
  iq.set(NS, "remove", (ctx) => {
    const account = owner(ctx);
    if (!account) return error("forbidden", "auth");
    db.prepare("DELETE FROM devices WHERE node=? AND account=?").run(ctx.element.attrs.node ?? "", account);
    return true;
  });
  async function send(row, test) {
    try {
      await deliver(JSON.parse(row.data), test);
      return true;
    } catch (e) {
      if (e.statusCode === 404 || e.statusCode === 410) {
        remove.run(row.node);
        return error("item-not-found");
      }
      console.warn("Push delivery failed", Number(e.statusCode) || "transport");
      return error("service-unavailable", "wait");
    }
  }
  iq.set(NS, "test", (ctx) => {
    const account = owner(ctx);
    const row = lookup.get(ctx.element.attrs.node ?? "");
    if (!account || row?.account !== account) return error("item-not-found");
    if (Date.now() - row.tested < 10000) return error("resource-constraint", "wait");
    db.prepare("UPDATE devices SET tested=? WHERE node=?").run(Date.now(), row.node);
    return send(row, true);
  });
  iq.set(pubsub, "pubsub", (ctx) => {
    if (ctx.stanza.attrs.from !== domain || ctx.stanza.attrs.to !== service) return error("forbidden", "auth");
    const publish = ctx.element.getChild("publish", pubsub);
    if (!publish?.getChild("item", pubsub)?.getChild("notification", push)) return error("bad-request", "modify");
    const row = lookup.get(publish.attrs.node ?? "");
    if (!row) return error("item-not-found");
    return send(row, false);
  });
  iq.get("http://jabber.org/protocol/disco#info", "query", () => xml("query", "http://jabber.org/protocol/disco#info", xml("identity", { category: "pubsub", type: "push" }), xml("feature", { var: push })));
  iq.get("urn:xmpp:ping", "ping", () => true);
}
