import type { IQManager } from "./iq";

// Only enable and disable use XEP-0357. Device registration and tests
// use a private protocol shared with push-bridge/bridge.mjs.
const bridge = "urn:taengmo:webpush:1";
const push = "urn:xmpp:push:0";
export type PushCommand = { name: "key" } | { name: "register"; subscription: PushSubscriptionJSON } | { name: "enable" | "disable" | "remove" | "test"; node: string };
export async function pushCommand(iq: IQManager, account: string, command: PushCommand) {
  const server = command.name === "enable" || command.name === "disable";
  const service = `push.${account.split("@")[1]}`;
  const payload = document.createElementNS(server ? push : bridge, command.name);
  if (server) payload.setAttribute("jid", service);
  if ("node" in command) payload.setAttribute("node", command.node);
  if (command.name === "register") payload.textContent = JSON.stringify(command.subscription);
  const reply = await iq.request({ type: command.name === "key" ? "get" : "set", ...(server ? { expectedFrom: account } : { to: service }), payload, timeout: 15000 });
  const result = reply.firstElementChild;
  if (command.name === "key") {
    if (result?.namespaceURI !== bridge || result.localName !== "key" || !result.textContent) throw Error("Push bridge did not return a public key");
    return result.textContent;
  }
  if (command.name === "register") {
    const node = result?.getAttribute("node");
    if (result?.namespaceURI !== bridge || result.localName !== "registered" || !node || !/^[a-f0-9]{64}$/.test(node)) throw Error("Unexpected push registration result");
    return node;
  }
  return "";
}
