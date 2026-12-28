export const NS = {
  // Core
  CLIENT: "jabber:client",
  STREAM: "http://etherx.jabber.org/streams",
  FRAMING: "urn:ietf:params:xml:ns:xmpp-framing",
  SASL: "urn:ietf:params:xml:ns:xmpp-sasl",
  BIND: "urn:ietf:params:xml:ns:xmpp-bind",
  SESSION: "urn:ietf:params:xml:ns:xmpp-session",

  // XEP-0054
  VCARD: "vcard-temp",

  // XEP-0030
  DISCO_INFO: "http://jabber.org/protocol/disco#info",
  DISCO_ITEMS: "http://jabber.org/protocol/disco#items",

  // Messaging
  CHAT_STATES: "http://jabber.org/protocol/chatstates",
  RECEIPTS: "urn:xmpp:receipts",
  MARKERS: "urn:xmpp:chat-markers:0",
  REACTIONS: "urn:xmpp:reactions:0",
  REPLY: "urn:xmpp:reply:0",
  FALLBACK: "urn:xmpp:fallback:0",
  CORRECT: "urn:xmpp:message-correct:0",
  RETRACT: "urn:xmpp:message-retract:1",
  RETRACT_TOMBSTONE: "urn:xmpp:message-retract:1#tombstone",
  SID: "urn:xmpp:sid:0",
  HINTS: "urn:xmpp:hints",

  // Archive and synchronization
  MAM: "urn:xmpp:mam:2",
  RSM: "http://jabber.org/protocol/rsm",
  CARBONS: "urn:xmpp:carbons:2",
  FORWARD: "urn:xmpp:forward:0",
  DELAY: "urn:xmpp:delay",
  DATA_FORMS: "jabber:x:data",

  // Connection
  SM: "urn:xmpp:sm:3",
  CSI: "urn:xmpp:csi:0",
  PING: "urn:xmpp:ping",

  // Services
  UPLOAD: "urn:xmpp:http:upload:0",
  OOB: "jabber:x:oob",
  BLOCKING: "urn:xmpp:blocking",
  BLOCKING_ERRORS: "urn:xmpp:blocking:errors",
  MUC: "http://jabber.org/protocol/muc",
  PUBSUB: "http://jabber.org/protocol/pubsub",
  ROSTER: "jabber:iq:roster",

  // XMPP Ping (XEP-0199)
  STANZAS: "urn:ietf:params:xml:ns:xmpp-stanzas",

  // XEP-0016 — Privacy list push
  PRIVACY: "jabber:iq:privacy",
} as const;
