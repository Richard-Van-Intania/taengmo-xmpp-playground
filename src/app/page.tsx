/** biome-ignore-all lint/correctness/useExhaustiveDependencies: <> */
"use client";

import { useEffect, useMemo, useRef, useState } from "react";
import { Avatar, AvatarEditor, AvatarProvider } from "@/components/Avatar";
import BlocklistPanel from "@/components/BlocklistPanel";
import ConnectDialog, { type ConnectCredentials } from "@/components/ConnectDialog";
import FileUpload from "@/components/FileUpload";
import GroupChat from "@/components/GroupChat";
import MessageInput from "@/components/MessageInput";
import MessageList from "@/components/MessageList";
import MessageRecoveryPanel from "@/components/MessageRecoveryPanel";
import PersonalPresence from "@/components/PersonalPresence";
import ProfilePanel from "@/components/ProfilePanel";
import PushPanel from "@/components/PushPanel";
import RosterPanel from "@/components/RosterPanel";
import SubscriptionPanel from "@/components/SubscriptionPanel";
import type { ClientState, MessageRetraction, PingResult, RetractionState, RosterItem, SaveRosterItemOptions, UploadService } from "@/xmpp";
import {
  applyCorrection,
  applyCorrectionsToMessages,
  applyReaction,
  applyRetraction,
  applyRetractionsToMessages,
  type ChatState,
  type ConnectionStatus,
  type ConversationMessage,
  type CorrectionState,
  createReplyFallback,
  getBareJid,
  getUserReactions,
  type MessageCorrection,
  markMessageDelivered,
  markMessagesDisplayed,
  mergeMessages,
  NS,
  normalizeMessage,
  type ReactionState,
  type ReactionUpdate,
  type RecoverableMessage,
  type ReplyTarget,
  toggleEmoji,
  XMPPClient,
} from "@/xmpp";
import type { Rooms } from "@/xmpp/rooms";
import { answered, emptyPresence, receivePresence, reconcilePresence } from "@/xmpp/subscriptions";

type UnreadEvent = { kind: "arrival"; peer: string; ids: string[] } | { kind: "read" | "remove"; peer: string; id: string };

type Inbox = Map<string, { pending: string[][]; seen: Set<string> }>;

// Each entry holds aliases for one live message. Archive pages never increment counts.
function updateInbox(previous: Inbox, event: UnreadEvent): Inbox {
  const { peer } = event;
  const current = previous.get(peer) ?? { pending: [] as string[][], seen: new Set<string>() };
  let pending = current.pending;
  let seen = current.seen;
  if (event.kind === "arrival") {
    if (!event.ids.length || event.ids.some((id) => seen.has(id) || pending.some((row) => row.includes(id)))) return previous;
    pending = [...pending, event.ids];
  } else {
    const index = pending.findIndex((row) => row.includes(event.id));
    if (index < 0 && seen.has(event.id)) return previous;
    seen = new Set(seen);
    seen.add(event.id);
    if (index >= 0) {
      const start = event.kind === "read" ? 0 : index;
      for (const ids of pending.slice(start, index + 1)) for (const id of ids) seen.add(id);
      pending = [...pending.slice(0, start), ...pending.slice(index + 1)];
    }
    // Retain recent IDs to ignore late Carbons after an item was read.
    if (seen.size > 2048) seen = new Set(Array.from(seen).slice(-2048));
  }
  return new Map(previous).set(peer, { pending, seen });
}

// Step 23I. A null ID means the archive was empty. Undefined means first use.
type Checkpoint = { id: string | null; time: number };
type ArchiveRow = Awaited<ReturnType<XMPPClient["getHistory"]>>["messages"][number];
function archiveEvents(rows: ArchiveRow[], account: string, peer: string): UnreadEvent[] {
  const events: UnreadEvent[] = [];
  for (const m of rows) {
    if (!m.from || !m.to || getBareJid(m.from) !== peer || getBareJid(m.to) !== account || m.type !== "chat") continue;
    if (m.retractId) {
      events.push({ kind: "remove", peer, id: m.retractId });
      continue;
    }
    if (m.tombstone || !m.body || m.reaction || m.replaceId) continue;
    const ids = [...new Set([m.id, m.originId].filter((id): id is string => !!id))];
    if (!ids.length) ids.push(`mam:${m.archiveId}`);
    events.push({ kind: "arrival", peer, ids });
  }
  return events;
}

// First sync records a baseline without marking the entire archive unread.
// Later syncs walk backwards from the newest page to the saved checkpoint.
async function scanGap(client: XMPPClient, peer: string, prior: Checkpoint | undefined, active: () => boolean) {
  const batches: ArchiveRow[][] = [];
  let before = "";
  let head: Checkpoint | undefined;
  const cursors = new Set<string>();
  while (active()) {
    const page = await client.getHistory({ withJid: peer, max: prior ? 50 : 1, before });
    if (!active()) return;
    const rows = page.messages;
    if (!rows.length && page.last) throw new Error("Unparsed MAM page");
    const latest = rows.at(-1);
    if (!head) head = latest ? { id: latest.archiveId, time: latest.timestamp.getTime() } : { id: null, time: 0 };
    if (!prior) return { head, rows: [] };
    const index = rows.findIndex((m) => m.archiveId === prior.id);
    if (index >= 0) {
      batches.push(rows.slice(index + 1));
      break;
    }
    // A retraction can delete the row used as the previous cursor.
    // Use the server timestamp only if that exact row is missing.
    if (prior.id !== null && rows.some((m) => m.timestamp.getTime() < prior.time)) {
      batches.push(rows.filter((m) => m.timestamp.getTime() > prior.time));
      break;
    }
    batches.push(rows);
    if (page.complete || !rows.length) break;
    if (!page.first || cursors.has(page.first)) throw new Error("MAM cursor did not advance");
    cursors.add(page.first);
    before = page.first;
  }
  if (!active() || !head) return;
  return { head, rows: batches.reverse().flat() };
}

// Step 23H. IndexedDB structured cloning preserves Maps, Sets and identifier aliases.
// One read/modify/write transaction per event avoids stale snapshots from another tab.
function openUnreadStore(account: string, publish: (inbox: Inbox, temporary: boolean) => void) {
  let readyNow!: () => void;
  const ready = new Promise<void>((resolve) => {
    readyNow = resolve;
  });
  let db: IDBDatabase | undefined;
  let channel: BroadcastChannel | undefined;
  let closed = false;
  let temporary = false;
  let local: Inbox = new Map();
  const waiting: UnreadEvent[] = [];
  const transactions = new Map<IDBTransaction, UnreadEvent | undefined>();

  function show(next: Inbox) {
    local = next;
    if (!closed) publish(next, temporary);
  }

  function fallback(error: unknown) {
    if (temporary) return;
    temporary = true;
    readyNow();
    console.warn("Unread storage unavailable", error);
    for (const event of transactions.values()) if (event) local = updateInbox(local, event);
    transactions.clear();
    for (const event of waiting.splice(0)) local = updateInbox(local, event);
    db?.close();
    show(local);
  }

  function run(event?: UnreadEvent) {
    if (temporary) {
      if (event) show(updateInbox(local, event));
      return;
    }
    if (!db) {
      if (event) waiting.push(event);
      return;
    }
    let tx: IDBTransaction;
    try {
      tx = db.transaction("accounts", event ? "readwrite" : "readonly");
    } catch (error) {
      if (event) waiting.push(event);
      fallback(error);
      return;
    }
    transactions.set(tx, event);
    let next: Inbox;
    let changed = false;
    tx.onabort = () => fallback(tx.error);
    tx.oncomplete = () => {
      transactions.delete(tx);
      if (temporary) return;
      show(next);
      if (changed) channel?.postMessage("refresh");
      if (closed && !transactions.size) channel?.close();
    };
    const store = tx.objectStore("accounts");
    const get = store.get(account);
    get.onsuccess = () => {
      const current: Inbox = get.result ?? new Map();
      next = event ? updateInbox(current, event) : current;
      changed = next !== current;
      if (changed) store.put(next, account);
    };
  }
  const refresh = () => {
    if (!closed && db && !temporary) run();
  };
  try {
    if (typeof BroadcastChannel !== "undefined") {
      channel = new BroadcastChannel(`taengmo-unread-v1-${account}`);
      channel.onmessage = refresh;
    }
  } catch (error) {
    console.warn("Unread tab sync unavailable", error);
  }
  window.addEventListener("focus", refresh);
  try {
    const request = indexedDB.open("taengmo-xmpp-unread", 1);
    request.onupgradeneeded = () => request.result.createObjectStore("accounts");
    request.onerror = () => fallback(request.error);
    request.onblocked = () => fallback(new Error("IndexedDB upgrade blocked"));
    request.onsuccess = () => {
      db = request.result;
      readyNow();
      db.onversionchange = () => db?.close();
      db.onclose = () => fallback(new Error("IndexedDB closed"));
      if (temporary) {
        db.close();
        return;
      }
      if (!closed) run();
      for (const event of waiting.splice(0)) run(event);
      if (closed) db.close();
    };
  } catch (error) {
    fallback(error);
  }
  // Account records use string keys. Checkpoints use compound keys in the same
  // object store so a crash cannot save the cursor without saving the counters.
  async function checkpoint(peer: string): Promise<Checkpoint | undefined> {
    await ready;
    if (closed || temporary || !db) throw new Error("Unread storage unavailable");
    const req = db.transaction("accounts").objectStore("accounts").get(["mam", account, peer]);
    return new Promise((resolve, reject) => {
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }
  // Persist unread changes and the checkpoint together. A crash between
  // separate writes could skip unread events on the next login.
  function commitGap(peer: string, prior: Checkpoint | undefined, head: Checkpoint, events: UnreadEvent[], active: () => boolean) {
    if (!db || closed || temporary) throw new Error("Unread storage unavailable");
    const tx = db.transaction("accounts", "readwrite");
    const store = tx.objectStore("accounts");
    const key = ["mam", account, peer];
    const check = store.get(key);
    const read = store.get(account);
    let next: Inbox | undefined;
    let accepted = false;
    return new Promise<boolean>((resolve, reject) => {
      tx.onabort = () => reject(tx.error ?? new Error("Recovery transaction aborted"));
      tx.oncomplete = () => {
        if (next) {
          show(next);
          if (!closed) channel?.postMessage("refresh");
        }
        resolve(accepted);
      };
      read.onsuccess = () => {
        if (!active() || closed || temporary) return;
        // Another tab may already have advanced this checkpoint.
        if (check.result?.id !== prior?.id || check.result?.time !== prior?.time) return;
        const previous: Inbox = read.result ?? new Map();
        let merged = events.reduce(updateInbox, previous);
        // A live copy of the newest stanza may have arrived before the MAM gap.
        // Restore the archive order so reading that stanza also clears older ones.
        const data = merged.get(peer);
        if (data && events.length) {
          const order = new Map<string, number>();
          events.forEach((event, i) => {
            if (event.kind === "arrival") for (const id of event.ids) if (!order.has(id)) order.set(id, i);
          });
          const rank = (ids: string[]) => ids.map((id) => order.get(id)).find((n) => n !== undefined);
          const ranked = data.pending.filter((ids) => rank(ids) !== undefined).sort((a, b) => rank(a)! - rank(b)!);
          let index = 0;
          const pending = data.pending.map((ids) => (rank(ids) === undefined ? ids : ranked[index++]));
          if (pending.some((ids, i) => ids !== data.pending[i])) {
            merged = new Map(merged).set(peer, { ...data, pending });
          }
        }
        if (merged !== previous) {
          next = merged;
          store.put(merged, account);
        }
        store.put(head, key);
        accepted = true;
      };
    });
  }

  return {
    checkpoint,
    commitGap,
    account,
    refresh,
    record(event: UnreadEvent) {
      if (!closed) run(event);
    },
    close() {
      closed = true;
      window.removeEventListener("focus", refresh);
      if (!transactions.size && !waiting.length) channel?.close();
      db?.close();
    },
  };
}

export default function Home() {
  const [muc, setMuc] = useState<Rooms | null>(null);
  const clientRef = useRef<XMPPClient | null>(null);

  const [status, setStatus] = useState<ConnectionStatus>("disconnected");

  const [jid, setJid] = useState<string | null>(null);

  const [messages, setMessages] = useState<ConversationMessage[]>([]);

  const [loadingHistory, setLoadingHistory] = useState(false);

  const [historyCursor, setHistoryCursor] = useState<string | null>(null);

  const [hasMoreHistory, setHasMoreHistory] = useState(true);

  const [typingUsers, setTypingUsers] = useState<Set<string>>(new Set());

  const [recipient, setRecipient] = useState<string | null>(null);

  const recipientRef = useRef<string | null>(null);

  const conversationVersionRef = useRef(0);

  const [replyTo, setReplyTo] = useState<ConversationMessage | null>(null);

  const [reactions, setReactions] = useState<ReactionState>(() => new Map());

  const reactionsRef = useRef<ReactionState>(new Map());

  const historyLoadingRef = useRef(false);
  const historyCursorRef = useRef<string | null>(null);
  const hasMoreHistoryRef = useRef(true);

  const [corrections, setCorrections] = useState<CorrectionState>(() => new Map());

  const [editingId, setEditingId] = useState<string | null>(null);

  const [uploadService, setUploadService] = useState<UploadService | null>(null);

  const [reconnectInfo, setReconnectInfo] = useState<{
    attempt: number;
    delay: number;
  } | null>(null);

  const [recoverableMessages, setRecoverableMessages] = useState<RecoverableMessage[]>([]);

  const [recoveryError, setRecoveryError] = useState<string | null>(null);

  const [retractions, setRetractions] = useState<RetractionState>(() => new Map());

  const [csiSupported, setCsiSupported] = useState(false);

  const [clientState, setClientState] = useState<ClientState>("active");

  const [lastPing, setLastPing] = useState<PingResult | null>(null);

  const [pinging, setPinging] = useState(false);

  const [pingFailures, setPingFailures] = useState(0);

  const [pingError, setPingError] = useState<string | null>(null);

  const [blockedJids, setBlockedJids] = useState<ReadonlySet<string>>(() => new Set());

  const [blocklistLoaded, setBlocklistLoaded] = useState(false);

  const [blockingLoading, setBlockingLoading] = useState(false);

  const [blockingError, setBlockingError] = useState<string | null>(null);

  const [presenceBook, setPresenceBook] = useState(emptyPresence);
  const [roster, setRoster] = useState<RosterItem[]>([]);

  const isRecipientBlocked = recipient ? blockedJids.has(recipient) || blockedJids.has(recipient.split("@")[1]) : false;

  const displayedMessages = useMemo(() => {
    const corrected = applyCorrectionsToMessages(messages, corrections);

    if (!jid || !recipient) {
      return corrected;
    }

    return applyRetractionsToMessages(corrected, retractions, jid, recipient);
  }, [messages, corrections, retractions, jid, recipient]);

  const latestOutgoing = useMemo(() => {
    return [...displayedMessages].reverse().find((message) => message.isMine);
  }, [displayedMessages]);

  const [inbox, setInbox] = useState<Inbox>(() => new Map());
  const unreadCounts = useMemo(() => new Map(Array.from(inbox, ([peer, data]) => [peer, data.pending.length] as const).filter(([, n]) => n > 0)), [inbox]);
  const totalUnread = Array.from(unreadCounts.values()).reduce((a, b) => a + b, 0);
  const storeRef = useRef<ReturnType<typeof openUnreadStore> | null>(null);
  const [temporaryInbox, setTemporaryInbox] = useState(false);

  const [syncNote, setSyncNote] = useState("");
  const [syncAttempt, setSyncAttempt] = useState(0);
  const peerKey = JSON.stringify(roster.map((c) => c.jid).sort());
  useEffect(() => {
    const client = clientRef.current;
    const store = storeRef.current;
    if (status !== "online" || !jid || !client || !store || !blocklistLoaded || temporaryInbox || store.account !== getBareJid(jid)) return;
    let cancelled = false;
    const active = () => !cancelled && clientRef.current === client && storeRef.current === store && client.isOnline && client.jid === jid;
    async function recover(client: XMPPClient, store: ReturnType<typeof openUnreadStore>) {
      const peers: string[] = JSON.parse(peerKey);
      const failed: string[] = [];
      let baselines = 0;
      setSyncNote("Checking offline messages…");
      for (const peer of peers) {
        if (!active()) return;
        if (peer === store.account) continue;
        try {
          for (let attempt = 0; attempt < 3; attempt++) {
            const prior = await store.checkpoint(peer);
            if (!active()) return;
            const gap = await scanGap(client, peer, prior, active);
            if (!gap || !active()) return;
            if (prior && gap.head.id === prior.id) break;
            const events = client.isBlocked(peer) ? [] : archiveEvents(gap.rows, store.account, peer);
            const committed = await store.commitGap(peer, prior, gap.head, events, active);
            if (committed) {
              if (!prior) baselines++;
              break;
            }
            if (attempt === 2) throw new Error("Another tab changed the checkpoint");
          }
        } catch (error) {
          if (!active()) return;
          failed.push(peer);
          console.warn("Unread recovery failed", peer, error);
        }
      }
      if (!active()) return;
      console.log("Offline unread recovery finished", { contacts: peers.length, baselines, failed });
      setSyncNote(failed.length ? `Could not check ${failed.join(", ")}` : "Offline messages checked");
    }
    void recover(client, store);
    return () => {
      cancelled = true;
    };
  }, [status, jid, peerKey, blocklistLoaded, temporaryInbox, syncAttempt, blockedJids]);

  function resetInbox() {
    storeRef.current?.close();
    storeRef.current = null;
    setInbox(new Map());
    setTemporaryInbox(false);
    setSyncNote("");
  }

  function unreadStore(client: XMPPClient) {
    if (!client.jid || clientRef.current !== client) return;
    const account = getBareJid(client.jid);
    if (storeRef.current?.account !== account) {
      storeRef.current?.close();
      storeRef.current = openUnreadStore(account, (next, temporary) => {
        if (clientRef.current !== client) return;
        setInbox(next);
        setTemporaryInbox(temporary);
      });
    }
    return storeRef.current;
  }

  function readThrough(peer: string, id: string) {
    const client = clientRef.current;
    if (!client?.isOnline || peer !== recipientRef.current) return;
    unreadStore(client)?.record({ kind: "read", peer, id });
  }

  function trackIncoming(client: XMPPClient, peer: string, message: Parameters<typeof normalizeMessage>[0]) {
    if (!peer || !client.jid || peer === getBareJid(client.jid) || client.isBlocked(peer)) return;
    if (message.retractId) {
      const id = message.retractId;
      unreadStore(client)?.record({ kind: "remove", peer, id });
      return;
    }
    if (message.type !== "chat" || !message.body || message.replaceId || message.reaction || message.tombstone) return;
    const ids = [message.id, message.originId].filter((id): id is string => !!id);
    if (!ids.length) {
      const archive = message.stanzaIds.find((item) => item.by === getBareJid(client.jid!));
      ids.push(archive ? `mam:${archive.id}` : crypto.randomUUID());
    }
    unreadStore(client)?.record({ kind: "arrival", peer, ids });
  }

  // Switching contacts keeps the same XMPP connection. Pending history
  // requests must also check which conversation is still selected.
  function selectConversation(contact: string) {
    const client = clientRef.current;
    const next = getBareJid(contact);
    if (!client?.isOnline || !client.jid || !next || next === recipientRef.current) return;

    conversationVersionRef.current++;
    recipientRef.current = next;
    setRecipient(next);
    setMessages([]);
    setTypingUsers(new Set());
    setReplyTo(null);
    resetPagination();
    resetReactions();
    resetCorrections();
    setRetractions(new Map());
    setRecoveryError(null);

    console.log("Conversation selected:", next);
    void loadHistory(client, next);
  }

  function connect({ username, password, recipient }: ConnectCredentials) {
    clientRef.current?.disconnect();

    setRecoverableMessages([]);

    resetInbox();
    setRecoveryError(null);
    setRetractions(new Map());
    recipientRef.current = recipient;

    setRecipient(recipient);

    conversationVersionRef.current++;
    setMessages([]);
    setTypingUsers(new Set());
    setReplyTo(null);

    resetPagination();
    resetReactions();
    resetCorrections();
    setUploadService(null);

    setHistoryCursor(null);
    setHasMoreHistory(true);
    setLoadingHistory(false);

    setBlockedJids(new Set());

    setBlocklistLoaded(false);

    setBlockingError(null);

    setBlockingLoading(false);

    const client = new XMPPClient({
      url: "wss://localhost:5443/websocket",
      domain: "localhost",

      username,
      password,

      sendReceipts: true,
      sendDisplayedMarkers: true,

      autoReconnect: true,
      reconnectInitialDelay: 1000,
      reconnectMaxDelay: 30000,
      maxReconnectAttempts: Infinity,

      smMaxPending: 1000,
      smAckTimeout: 30000,

      autoPing: true,
      pingInterval: 60000,
      inactivePingInterval: 300000,
      pingTimeout: 10000,
      maxPingFailures: 2,
    });

    clientRef.current = client;
    setMuc(client.muc);
    setPresenceBook(emptyPresence());
    client.onSubscriptionPresence = (element) => {
      const own = client.jid;
      if (clientRef.current !== client || !own) return;
      setPresenceBook((previous) => receivePresence(previous, element, own));
    };

    client.onStatusChange = (status) => {
      if (clientRef.current !== client) return;

      console.log("Status:", status);

      setStatus(status);
      if (status === "binding" || status === "disconnected" || status === "error") setPresenceBook(emptyPresence());

      if (status === "online" || status === "disconnected" || status === "error") {
        setReconnectInfo(null);
      }

      if (status === "disconnected" || status === "reconnecting" || status === "error") {
        setLastPing(null);
        setPinging(false);
        setPingFailures(0);
        setPingError(null);
      }

      if (status === "disconnected" || status === "error") {
        setJid(null);
        setMuc(null);

        setCsiSupported(false);

        setClientState("active");
      }

      if (status === "reconnecting") {
        conversationVersionRef.current++;
        resetPagination();
        setBlocklistLoaded(false);
      }

      if (status === "disconnected" || status === "error") {
        setBlockedJids(new Set());

        setBlocklistLoaded(false);

        setBlockingError(null);

        setBlockingLoading(false);
      }

      if (status === "disconnected" || status === "error") {
        setRoster([]);
        resetInbox();
      }
    };

    client.onOnline = (jid) => {
      if (clientRef.current !== client) return;

      console.log("Online:", jid);

      console.log("Carbons enabled:", client.carbonsEnabled);

      console.log("CSI supported:", client.csiSupported);

      setJid(jid);
      unreadStore(client)?.refresh();

      setCsiSupported(client.csiSupported);

      setClientState(client.clientState);

      syncClientVisibility(client);

      void discoverServices(client);

      const peer = recipientRef.current;
      if (peer) void loadHistory(client, peer);

      void loadBlocklist(client);
    };

    client.onMessage = (message) => {
      if (!client.jid) return;

      if (clientRef.current !== client) return;

      const incoming = normalizeMessage(message, client.jid);

      if (!incoming) return;

      const peer = getBareJid(incoming.from);
      if (!incoming.isMine) trackIncoming(client, peer, message);
      if (peer !== recipientRef.current) {
        return;
      }

      setMessages((previous) => mergeMessages(previous, [incoming]));
    };

    client.onPresence = (presence) => {
      console.log("Presence:", presence);
    };

    client.onError = (error) => {
      console.error("XMPP error:", error);
    };

    client.onChatState = (notification) => {
      if (clientRef.current !== client) return;
      if (notification.from.split("/")[0] !== recipientRef.current) {
        return;
      }

      console.log("Chat state:", notification);

      const from = notification.from;

      setTypingUsers((previous) => {
        const next = new Set(previous);

        if (notification.state === "composing") {
          next.add(from);
        } else {
          next.delete(from);
        }

        return next;
      });
    };

    client.onReceipt = (receipt) => {
      if (clientRef.current !== client) return;

      if (getBareJid(receipt.from) !== recipientRef.current) {
        return;
      }

      console.log("Delivery receipt:", receipt);

      setMessages((previous) => markMessageDelivered(previous, receipt.id, receipt.from));
    };

    client.onDisplayed = (marker) => {
      if (clientRef.current !== client) return;

      if (getBareJid(marker.from) !== recipientRef.current) {
        return;
      }

      console.log("Displayed marker:", marker);

      setMessages((previous) => markMessagesDisplayed(previous, marker.id, marker.from));
    };

    client.onReaction = (reaction) => {
      if (clientRef.current !== client) return;

      if (getBareJid(reaction.from) !== recipientRef.current) {
        return;
      }

      console.log("Incoming reaction:", reaction);

      updateReaction(reaction);
    };

    client.onCorrection = (correction) => {
      if (clientRef.current !== client) return;

      if (getBareJid(correction.from) !== recipientRef.current) {
        return;
      }

      console.log("Incoming correction:", correction);

      setCorrections((previous) => applyCorrection(previous, correction));
    };

    client.onCarbon = ({ direction, message }) => {
      if (clientRef.current !== client || !client.jid) {
        return;
      }

      const peer = direction === "sent" ? message.to?.split("/")[0] : message.from?.split("/")[0];

      if (peer && direction === "received") trackIncoming(client, peer, message);
      if (peer !== recipientRef.current) {
        return;
      }

      console.log("Message Carbon:", {
        direction,
        id: message.id,
        from: message.from,
        to: message.to,
      });

      console.log("Carbon debug:", {
        direction,
        id: message.id,
        reaction: message.reaction,
        replaceId: message.replaceId,
        body: message.body,
      });

      if (message.retractId && message.from) {
        const retraction: MessageRetraction = {
          targetId: message.retractId,

          eventId: message.id ?? message.originId ?? crypto.randomUUID(),

          from: getBareJid(message.from),

          timestamp: message.delayStamp ? new Date(message.delayStamp) : new Date(),
        };

        console.log("Carbon retraction:", {
          direction,
          retraction,
        });

        setRetractions((previous) => applyRetraction(previous, retraction));

        return;
      }

      if (message.reaction && message.from) {
        const reaction = message.reaction;
        const from = message.from.split("/")[0];

        const update: ReactionUpdate = {
          messageId: reaction.messageId,
          eventId: message.id ?? crypto.randomUUID(),
          from,
          emojis: reaction.emojis,
          timestamp: message.delayStamp ? new Date(message.delayStamp) : new Date(),
        };

        setReactions((previous) => applyReaction(previous, update));

        return;
      }

      if (message.replaceId && message.from && message.body !== null) {
        const correction: MessageCorrection = {
          targetId: message.replaceId,
          eventId: message.id ?? crypto.randomUUID(),
          from: message.from.split("/")[0],
          body: message.body,
          timestamp: message.delayStamp ? new Date(message.delayStamp) : new Date(),
        };

        setCorrections((previous) => applyCorrection(previous, correction));

        console.log("Carbon correction:", {
          direction,
          correction,
        });

        return;
      }

      const incoming = normalizeMessage(message, client.jid);

      if (!incoming) return;

      setMessages((previous) => mergeMessages(previous, [incoming]));
    };

    client.onReconnecting = (info) => {
      if (clientRef.current !== client) return;

      console.log("Reconnecting:", info);

      setReconnectInfo(info);
    };

    client.onResumed = (jid) => {
      if (clientRef.current !== client) return;

      console.log("Session resumed:", jid);
      const peer = recipientRef.current;
      if (peer) void loadHistory(client, peer);

      setJid(jid);
      unreadStore(client)?.refresh();

      setReconnectInfo(null);

      setCsiSupported(client.csiSupported);

      setClientState(client.clientState);

      syncClientVisibility(client);

      void loadBlocklist(client);
    };

    client.onRecovery = ({ reason, messages }) => {
      if (clientRef.current !== client) return;

      console.warn("Message recovery required:", {
        reason,
        count: messages.length,
      });

      console.table(
        messages.map((message) => ({
          id: message.id,
          to: message.to,
          status: message.status,
          sentAt: message.sentAt,
        })),
      );
    };

    client.onRecoveryChange = (messages) => {
      if (clientRef.current !== client) return;

      setRecoverableMessages([...messages]);
    };

    client.onReconciled = (result) => {
      if (clientRef.current !== client) return;

      console.log("Recovery reconciliation completed:", {
        checked: result.checked,
        resolved: result.resolved.length,
        remaining: result.remaining,
      });

      if (result.resolved.length > 0) {
        console.table(
          result.resolved.map((message) => ({
            id: message.id,
            originId: message.originId,
            to: message.to,
            status: "archived",
          })),
        );
      }
    };

    client.onRetraction = (retraction) => {
      if (clientRef.current !== client) return;

      const peer = getBareJid(retraction.from);
      unreadStore(client)?.record({ kind: "remove", peer, id: retraction.targetId });
      if (peer !== recipientRef.current) return;

      setRetractions((previous) => applyRetraction(previous, retraction));
    };

    client.onClientStateChange = (state) => {
      if (clientRef.current !== client) return;

      setClientState(state);
    };

    client.onPong = (result) => {
      if (clientRef.current !== client) return;

      setLastPing(result);

      setPingFailures(0);

      setPingError(null);

      console.log("Pong received:", result);
    };

    client.onPingTimeout = (failures) => {
      if (clientRef.current !== client) return;

      setPingFailures(failures);

      setPingError(`Ping timeout (${failures})`);
    };

    client.onBlocklistChange = (jids) => {
      if (clientRef.current !== client) return;

      setBlockedJids(new Set(jids));
      const blockedNow = new Set(jids);
      setPresenceBook((previous) => {
        const requests = new Set(previous.requests);
        const resources = new Map(previous.resources);
        for (const peer of [...requests, ...resources.keys()]) {
          if (blockedNow.has(peer) || blockedNow.has(peer.split("@")[1])) {
            requests.delete(peer);
            resources.delete(peer);
          }
        }
        return { ...previous, requests, resources };
      });

      console.table(
        Array.from(jids).map((jid) => ({
          jid,
        })),
      );
    };

    client.onBlockingPush = (push) => {
      if (clientRef.current !== client) return;

      console.log("Blocklist synchronized:", push);
    };

    client.onRosterChange = (contacts) => {
      if (clientRef.current !== client) return;

      setRoster(contacts);
      setPresenceBook((previous) => reconcilePresence(previous, contacts));

      console.table(
        contacts.map((contact) => ({
          jid: contact.jid,
          name: contact.name,
          subscription: contact.subscription,
          groups: contact.groups.join(", "),
          pending: contact.pendingSubscription,
        })),
      );
    };

    client.onRosterPush = (push) => {
      if (clientRef.current !== client) return;

      console.log("Roster synchronized:", push);
    };

    client.openConnection();
  }

  async function discoverServices(client: XMPPClient) {
    try {
      const [info, items] = await Promise.all([client.discoverInfo("localhost"), client.discoverItems("localhost")]);

      console.log("Server identities:", info.identities);
      console.log("Server features:", info.features);

      console.table({
        messageArchive: info.features.has(NS.MAM),
        messageCarbons: info.features.has(NS.CARBONS),
        ping: info.features.has(NS.PING),
        blocking: info.features.has(NS.BLOCKING),
      });

      console.table(items);

      console.table({
        messageArchive: info.features.has(NS.MAM),

        messageCarbons: info.features.has(NS.CARBONS),

        ping: info.features.has(NS.PING),

        blocking: info.features.has(NS.BLOCKING),

        messageRetraction: info.features.has(NS.RETRACT),

        retractionTombstone: info.features.has(NS.RETRACT_TOMBSTONE),
      });

      const services = items.filter((item) => item.node === null);

      const results = await Promise.allSettled(
        services.map(async (service) => {
          const info = await client.discoverInfo(service.jid);

          return {
            jid: service.jid,
            features: info.features,
            identities: info.identities,
            maxFileSize: info.maxFileSize,
          };
        }),
      );

      if (clientRef.current !== client || !client.isOnline) {
        return;
      }

      for (const result of results) {
        if (result.status === "rejected") {
          console.warn(result.reason);
          continue;
        }

        const service = result.value;

        if (service.features.has(NS.UPLOAD)) {
          const upload: UploadService = {
            jid: service.jid,
            maxFileSize: service.maxFileSize,
          };

          setUploadService(upload);

          console.log("Upload service discovered:", upload);
        }

        if (service.features.has(NS.MUC)) {
          console.log("MUC service:", service.jid);
          if (clientRef.current === client) client.muc.setService(service.jid);
        }

        if (service.features.has(NS.PUBSUB)) {
          console.log("PubSub service:", service.jid);
        }
      }
    } catch (error) {
      console.error("Discovery failed:", error);
    }
  }

  function handleSendMessage(body: string) {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid || !recipient || recipient !== recipientRef.current) {
      return;
    }

    const reply: ReplyTarget | undefined = replyTo?.replyTargetId
      ? {
          id: replyTo.replyTargetId,
          to: replyTo.from,
          body: replyTo.body,
        }
      : undefined;

    let id: string;

    try {
      id = client.sendMessage({
        to: recipient,
        body,
        reply,
      });
    } catch (error) {
      console.error("Message could not be sent:", error);

      return;
    }

    const outgoing: ConversationMessage = {
      id,
      protocolId: id,
      archiveId: null,
      originId: id,
      from: getBareJid(client.jid),
      to: recipient,
      body,
      timestamp: new Date(),
      isMine: true,
      deliveryStatus: "sent",
      markable: true,
      noStore: false,

      replyTargetId: id,

      reply: reply
        ? {
            id: reply.id,
            to: reply.to,
            fallbackText: createReplyFallback(reply),
          }
        : null,

      editedAt: null,
      lastCorrectionId: null,
    };

    setMessages((previous) => mergeMessages(previous, [outgoing]));

    setReplyTo(null);
  }

  function handleChatState(state: ChatState) {
    if (!recipient || recipient !== recipientRef.current) return;

    clientRef.current?.sendChatState(recipient, state);
  }

  function disconnect() {
    resetInbox();
    clientRef.current?.disconnect();
    clientRef.current = null;
    setRecoverableMessages([]);
    setRetractions(new Map());
  }

  useEffect(() => {
    return () => {
      storeRef.current?.close();
      storeRef.current = null;
      clientRef.current?.disconnect();
      clientRef.current = null;
      setRecoverableMessages([]);
      setRetractions(new Map());
    };
  }, []);

  async function loadHistory(client: XMPPClient, recipient: string, before?: string) {
    if (!client.isOnline || !client.jid) return;
    if (recipientRef.current !== recipient) return;
    if (historyLoadingRef.current) return;
    if (before && !hasMoreHistoryRef.current) return;

    const myJid = client.jid;

    const version = conversationVersionRef.current;

    historyLoadingRef.current = true;

    setLoadingHistory(true);

    try {
      const result = await client.getHistory({
        withJid: recipient,
        max: 20,
        before,
      });

      if (clientRef.current !== client || !client.isOnline || recipientRef.current !== recipient || conversationVersionRef.current !== version) {
        return;
      }

      client.reconcileRecoveryQueue(result.messages, recipient);
      // client.reconcileRecoveryQueue([], recipient);

      // XEP-0424 — Restore archived retractions

      const archivedRetractions: MessageRetraction[] = [];

      for (const archived of result.messages) {
        if (archived.type !== "chat" || !archived.from || !archived.to) {
          continue;
        }

        const sender = getBareJid(archived.from);
        const receiver = getBareJid(archived.to);
        const myBareJid = getBareJid(myJid);

        const belongsToConversation = (sender === myBareJid && receiver === recipient) || (sender === recipient && receiver === myBareJid);

        if (!belongsToConversation) continue;

        if (archived.retractId) {
          archivedRetractions.push({
            targetId: archived.retractId,
            eventId: archived.id ?? archived.archiveId,
            from: sender,
            timestamp: archived.timestamp,
          });

          continue;
        }

        if (archived.tombstone && archived.id) {
          archivedRetractions.push({
            targetId: archived.replaceId ?? archived.id,

            eventId: archived.tombstone.eventId ?? archived.archiveId,

            from: sender,

            timestamp: archived.tombstone.stamp ? new Date(archived.tombstone.stamp) : archived.timestamp,
          });
        }
      }

      if (archivedRetractions.length > 0) {
        setRetractions((previous) => {
          let next = previous;

          for (const retraction of archivedRetractions) {
            next = applyRetraction(next, retraction);
          }

          return next;
        });

        console.log("Archived retractions restored:", archivedRetractions.length);
      }

      // XEP-0308 — Restore archived corrections

      const archivedCorrections: MessageCorrection[] = [];

      for (const archived of result.messages) {
        if (archived.type !== "chat" || !archived.replaceId || !archived.id || !archived.from || archived.body === null) {
          continue;
        }

        const sender = getBareJid(archived.from);

        if (sender !== getBareJid(myJid) && sender !== recipient) {
          continue;
        }

        archivedCorrections.push({
          targetId: archived.replaceId,
          eventId: archived.id,
          from: sender,
          body: archived.body,
          timestamp: archived.timestamp,
        });
      }

      if (archivedCorrections.length > 0) {
        setCorrections((previous) => {
          let next = previous;

          for (const correction of archivedCorrections) {
            next = applyCorrection(next, correction);
          }

          return next;
        });
      }

      const history = result.messages.map((message) => normalizeMessage(message, myJid)).filter((message): message is ConversationMessage => message !== null);

      // Restore archived reactions.

      let restoredReactions = reactionsRef.current;

      const myBareJid = getBareJid(myJid);

      for (const archived of result.messages) {
        if (!archived.reaction || !archived.from || archived.type !== "chat") {
          continue;
        }

        const sender = getBareJid(archived.from);

        if (sender !== myBareJid && sender !== recipient) {
          continue;
        }

        restoredReactions = applyReaction(restoredReactions, {
          messageId: archived.reaction.messageId,
          emojis: archived.reaction.emojis,
          from: sender,
          eventId: archived.originId ?? archived.id ?? archived.archiveId,
          timestamp: archived.timestamp,
        });
      }

      reactionsRef.current = restoredReactions;

      setReactions(restoredReactions);

      setMessages((previous) => mergeMessages(previous, history));

      const hasMore = !result.complete && result.first !== null && result.first !== before;

      historyCursorRef.current = result.first;
      hasMoreHistoryRef.current = hasMore;

      setHistoryCursor(result.first);
      setHasMoreHistory(hasMore);

      console.log("History loaded:", {
        retrieved: result.messages.length,
        displayed: history.length,
        total: result.count,
        first: result.first,
        last: result.last,
        complete: result.complete,
        hasMore,
      });
      return hasMore ? result.first : null;
    } catch (error) {
      if (clientRef.current === client && conversationVersionRef.current === version) {
        console.error("History loading failed:", error);
      }
    } finally {
      if (clientRef.current === client && conversationVersionRef.current === version) {
        historyLoadingRef.current = false;

        setLoadingHistory(false);
      }
    }
  }

  function loadOlderMessages() {
    const client = clientRef.current;
    const cursor = historyCursorRef.current;

    if (!client?.isOnline) return;
    if (!recipient) return;
    if (!cursor) return;
    if (historyLoadingRef.current) return;
    if (!hasMoreHistoryRef.current) return;

    return loadHistory(client, recipient, cursor);
  }

  function resetPagination() {
    historyLoadingRef.current = false;
    historyCursorRef.current = null;
    hasMoreHistoryRef.current = true;

    setHistoryCursor(null);
    setHasMoreHistory(true);
    setLoadingHistory(false);
  }

  function handleDisplayed(messageId: string): boolean {
    const client = clientRef.current;

    if (!client?.isOnline || !recipient || recipient !== recipientRef.current) {
      return false;
    }

    if (document.visibilityState !== "visible") return false;
    if (!inbox.get(recipient)?.pending.some((ids) => ids.includes(messageId))) return false;
    const sent = client.markDisplayed(recipient, messageId);

    if (sent) {
      readThrough(recipient, messageId);
      console.log("Displayed marker sent:", messageId);
    }

    return sent;
  }

  function handleReply(message: ConversationMessage) {
    if (!message.replyTargetId) return;

    setReplyTo(message);
  }

  function cancelReply() {
    setReplyTo(null);
  }

  function updateReaction(update: ReactionUpdate) {
    const next = applyReaction(reactionsRef.current, update);

    reactionsRef.current = next;

    setReactions(next);
  }

  function resetReactions() {
    reactionsRef.current = new Map();

    setReactions(reactionsRef.current);
  }

  function handleReaction(message: ConversationMessage, emoji: string) {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid || !recipient || !message.replyTargetId) {
      return;
    }

    const myJid = getBareJid(client.jid);

    const messageId = message.replyTargetId;

    const current = getUserReactions(reactionsRef.current, messageId, myJid);

    const emojis = toggleEmoji(current, emoji);

    const eventId = client.sendReactions(recipient, messageId, emojis, !message.noStore);

    updateReaction({
      messageId,
      emojis,
      from: myJid,
      eventId,
      timestamp: new Date(),
    });

    console.log("Outgoing reaction:", {
      messageId,
      emojis,
      eventId,
    });
  }

  function handleEdit(message: ConversationMessage) {
    if (!message.isMine || !message.protocolId || message.protocolId !== latestOutgoing?.protocolId) {
      return;
    }

    setReplyTo(null);

    setEditingId(message.protocolId);
  }

  function cancelEdit() {
    setEditingId(null);
  }

  function handleSaveEdit(message: ConversationMessage, body: string) {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid || !recipient || !message.isMine || !message.protocolId || message.protocolId !== latestOutgoing?.protocolId || getBareJid(client.jid) !== message.from) {
      return;
    }

    if (!body.trim() || body === message.body) {
      return;
    }

    let reply: ReplyTarget | undefined;

    if (message.reply?.to) {
      const original = displayedMessages.find((item) => item.replyTargetId === message.reply?.id && item.from === getBareJid(message.reply?.to ?? ""));

      const fallbackBody = message.reply.fallbackText
        ?.replace(/^> [^\n]+ wrote:\n/, "")
        .replace(/^> ?/gm, "")
        .trim();

      reply = {
        id: message.reply.id,
        to: message.reply.to,
        body: original?.body ?? fallbackBody ?? "Original message unavailable",
      };
    }

    const eventId = client.sendMessage({
      to: recipient,
      body,
      replaceId: message.protocolId,
      reply,
      noStore: message.noStore,
    });

    const correction: MessageCorrection = {
      targetId: message.protocolId,
      eventId,
      from: getBareJid(client.jid),
      body,
      timestamp: new Date(),
    };

    setCorrections((previous) => applyCorrection(previous, correction));

    setEditingId(null);

    console.log("Outgoing correction:", correction);
  }

  function resetCorrections() {
    setCorrections(new Map());
    setEditingId(null);
  }

  async function handleUploadFile(file: File, onProgress: (progress: number) => void, signal: AbortSignal): Promise<void> {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid || !recipient || !uploadService) {
      throw new Error("Upload service unavailable");
    }

    const version = conversationVersionRef.current;
    const uploaded = await client.uploadFile({
      file,
      service: uploadService,
      onProgress,
      signal,
    });

    signal.throwIfAborted();
    if (version !== conversationVersionRef.current || recipient !== recipientRef.current) {
      throw new Error("Conversation changed during upload");
    }

    if (clientRef.current !== client || !client.isOnline || !client.jid) {
      throw new Error("Connection changed during upload");
    }

    const id = client.sendMessage({
      to: recipient,
      body: uploaded.url,
      attachmentUrl: uploaded.url,
    });

    const outgoing: ConversationMessage = {
      id,
      protocolId: id,
      archiveId: null,
      originId: id,
      from: getBareJid(client.jid),
      to: recipient,
      body: uploaded.url,
      timestamp: new Date(),
      isMine: true,
      deliveryStatus: "sent",
      markable: true,
      noStore: false,

      reply: null,
      replyTargetId: id,

      editedAt: null,
      lastCorrectionId: null,
    };

    setMessages((previous) => mergeMessages(previous, [outgoing]));

    console.log("Attachment sent:", {
      id,
      filename: uploaded.filename,
      size: uploaded.size,
      contentType: uploaded.contentType,
    });
  }

  function handleRetryMessage(id: string) {
    const client = clientRef.current;

    if (!client?.isOnline) return;

    setRecoveryError(null);

    try {
      const retried = client.retryMessage(id);

      if (!retried) {
        console.log("Message already resolved or retry in progress");
      }
    } catch (error) {
      setRecoveryError(error instanceof Error ? error.message : "Unable to retry message");
    }
  }

  function handleDismissMessage(id: string) {
    const client = clientRef.current;

    if (!client) return;

    setRecoveryError(null);

    client.dismissMessage(id);
  }

  function handleRetractMessage(message: ConversationMessage) {
    const client = clientRef.current;

    if (!client?.isOnline || !client.jid) return;

    if (!message.isMine) return;

    if (message.retractedAt) return;

    if (!message.protocolId) return;

    if (getBareJid(message.from) !== getBareJid(client.jid)) {
      return;
    }

    if (getBareJid(message.to) !== recipient) {
      return;
    }

    const confirmed = window.confirm("Unsend this message? Some devices may retain a copy.");

    if (!confirmed) return;

    try {
      const eventId = client.retractMessage({
        to: recipient,
        messageId: message.protocolId,
      });

      const retraction: MessageRetraction = {
        targetId: message.protocolId,
        eventId,
        from: getBareJid(client.jid),
        timestamp: new Date(),
      };

      setRetractions((previous) => applyRetraction(previous, retraction));

      // Prevent accidental retry of the original message.
      client.removeRecoverableMessage(message.protocolId);

      console.log("Retraction sent:", retraction);
    } catch (error) {
      console.error("Retraction failed:", error);
    }
  }

  useEffect(() => {
    function handleVisibilityChange() {
      const client = clientRef.current;

      if (!client?.isOnline) return;

      console.log("Document visibility:", document.visibilityState);

      syncClientVisibility(client);
    }

    document.addEventListener("visibilitychange", handleVisibilityChange);

    return () => {
      document.removeEventListener("visibilitychange", handleVisibilityChange);
    };
  }, []);

  async function handlePing() {
    const client = clientRef.current;

    if (!client?.isOnline || pinging) return;

    setPinging(true);

    setPingError(null);

    try {
      await client.pingServer();
    } catch (error) {
      if (clientRef.current !== client || !client.isOnline) {
        return;
      }

      setPingError(error instanceof Error ? error.message : "Ping failed");
    } finally {
      if (clientRef.current === client) {
        setPinging(false);
      }
    }
  }

  async function loadBlocklist(client: XMPPClient) {
    setBlocklistLoaded(false);
    setBlockingError(null);

    try {
      await client.loadBlocklist();

      if (clientRef.current !== client || !client.isOnline) {
        return;
      }

      setBlocklistLoaded(true);
    } catch (error) {
      if (clientRef.current !== client || !client.isOnline) {
        return;
      }

      setBlockingError(error instanceof Error ? error.message : "Unable to load blocklist");
    }
  }

  async function handleBlock(jid: string) {
    const client = clientRef.current;

    if (!client?.isOnline || blockingLoading) {
      return;
    }

    const confirmed = window.confirm(`Block ${jid}? You will no longer be able to exchange messages.`);

    if (!confirmed) return;

    setBlockingLoading(true);
    setBlockingError(null);

    try {
      await client.block(jid);
    } catch (error) {
      if (clientRef.current !== client) return;

      setBlockingError(error instanceof Error ? error.message : "Unable to block user");
    } finally {
      if (clientRef.current === client) {
        setBlockingLoading(false);
      }
    }
  }

  async function handleUnblock(jid: string) {
    const client = clientRef.current;

    if (!client?.isOnline || blockingLoading) {
      return;
    }

    setBlockingLoading(true);
    setBlockingError(null);

    try {
      await client.unblock(jid);
    } catch (error) {
      if (clientRef.current !== client) return;

      setBlockingError(error instanceof Error ? error.message : "Unable to unblock user");
    } finally {
      if (clientRef.current === client) {
        setBlockingLoading(false);
      }
    }
  }

  async function handleUnblockAll() {
    const client = clientRef.current;

    if (!client?.isOnline || blockingLoading) {
      return;
    }

    const confirmed = window.confirm("Unblock everyone on your blocklist?");

    if (!confirmed) return;

    setBlockingLoading(true);
    setBlockingError(null);

    try {
      await client.unblockAll();
    } catch (error) {
      if (clientRef.current !== client) return;

      setBlockingError(error instanceof Error ? error.message : "Unable to unblock users");
    } finally {
      if (clientRef.current === client) {
        setBlockingLoading(false);
      }
    }
  }

  async function handleSaveContact(options: SaveRosterItemOptions) {
    const client = clientRef.current;

    if (!client?.isOnline) {
      throw new Error("XMPP is offline");
    }

    await client.saveContact(options);
  }

  async function handleRemoveContact(jid: string) {
    const client = clientRef.current;

    if (!client?.isOnline) {
      throw new Error("XMPP is offline");
    }

    await client.removeContact(jid);
  }

  async function handleRefreshRoster() {
    const client = clientRef.current;

    if (!client?.isOnline) {
      throw new Error("XMPP is offline");
    }

    await client.loadRoster();
  }

  const messagingDisabled = !recipient || status !== "online" || !blocklistLoaded || isRecipientBlocked || blockingLoading;

  const playground = (
    <main className="flex flex-col items-center gap-4 p-10">
      <h1 className="text-2xl font-bold">XMPP Playground</h1>

      <p>Status: {status}</p>

      {status === "reconnecting" && reconnectInfo && (
        <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">
          <p className="font-semibold">Connection lost</p>

          <p>
            Reconnecting in {(reconnectInfo.delay / 1000).toFixed(1)} seconds. Attempt #{reconnectInfo.attempt}
          </p>
        </div>
      )}

      {jid && status === "online" && <ProfilePanel key={`profile-${jid}`} clientRef={clientRef} account={getBareJid(jid)} />}
      {jid && status === "online" && <AvatarEditor key={`avatar-${getBareJid(jid)}`} account={getBareJid(jid)} clientRef={clientRef} />}
      {jid && status === "online" && <PushPanel key={`push-${jid}`} account={getBareJid(jid)} clientRef={clientRef} />}
      {jid && <PersonalPresence key={`presence-${getBareJid(jid)}`} clientRef={clientRef} online={status === "online"} />}

      {status === "resuming" && (
        <div className="rounded-lg border border-blue-300 bg-blue-50 px-4 py-3 text-sm text-blue-800">
          <p className="font-semibold">Restoring your session...</p>
        </div>
      )}

      {status === "online" && (
        <div className="w-full max-w-2xl rounded-xl border border-gray-200 bg-white p-4 text-gray-900">
          <div className="flex items-center justify-between">
            <h2 className="font-semibold">Connection Health</h2>

            <button type="button" onClick={() => void handlePing()} disabled={pinging} className="cursor-pointer rounded-lg bg-blue-600 px-4 py-2 text-sm text-white hover:bg-blue-700 disabled:cursor-not-allowed disabled:opacity-50">
              {pinging ? "Pinging..." : "Ping Server"}
            </button>
          </div>

          <div className="mt-4 grid grid-cols-3 gap-4">
            <div>
              <p className="text-xs text-gray-500">Latency</p>

              <p className="mt-1 font-semibold">{lastPing ? `${lastPing.latency} ms` : "—"}</p>
            </div>

            <div>
              <p className="text-xs text-gray-500">Last pong</p>

              <p className="mt-1 font-semibold">{lastPing ? lastPing.timestamp.toLocaleTimeString() : "—"}</p>
            </div>

            <div>
              <p className="text-xs text-gray-500">Timeouts</p>

              <p className="mt-1 font-semibold">{pingFailures}</p>
            </div>
          </div>

          {pingError && <p className="mt-3 text-sm text-red-600">{pingError}</p>}
        </div>
      )}

      {status === "online" && !temporaryInbox && blocklistLoaded && (
        <div className="flex gap-3 items-center text-sm">
          <span role="status">{syncNote}</span>
          <button type="button" className="text-blue-600 cursor-pointer" onClick={() => setSyncAttempt((n) => n + 1)}>
            Check again
          </button>
        </div>
      )}
      {temporaryInbox && <p role="status">Unread counts are temporary because browser storage is unavailable.</p>}
      {status === "online" && totalUnread > 0 && (
        <div aria-live="polite" className="flex flex-wrap items-center gap-2">
          Unread ({totalUnread})
          {Array.from(unreadCounts, ([peer, count]) => (
            <button type="button" key={peer} className="rounded bg-blue-100 px-3 py-1 text-blue-900" onClick={() => selectConversation(peer)}>
              {peer} ({count})
            </button>
          ))}
        </div>
      )}
      {status === "online" && blocklistLoaded && (
        <SubscriptionPanel
          contacts={roster}
          state={presenceBook}
          blocked={blockedJids}
          send={(peer, action) => {
            const client = clientRef.current;
            if (!client?.isOnline || client.jid !== jid) throw new Error("Connection changed");
            client.sendPresenceSubscription(peer, action);
            if (action === "subscribed" || action === "unsubscribed") {
              setPresenceBook((previous) => answered(previous, peer));
            }
          }}
          onDismiss={(peer) => {
            setPresenceBook((previous) => answered(previous, peer));
          }}
        />
      )}
      {muc && jid && status === "online" && <GroupChat service={uploadService} key={`muc-${jid}`} session={muc} username={jid.split("@")[0]} />}
      <RosterPanel
        unreadCounts={unreadCounts}
        selectedJid={recipient}
        onSelect={selectConversation}
        key={`roster-${jid ?? "offline"}`}
        contacts={roster}
        blockedJids={blockedJids}
        disabled={status !== "online"}
        onSave={handleSaveContact}
        onRemove={handleRemoveContact}
        onRefresh={handleRefreshRoster}
      />

      {status === "online" && (
        <BlocklistPanel
          blockedJids={blockedJids}
          loading={blockingLoading}
          loaded={blocklistLoaded}
          error={blockingError}
          onUnblock={handleUnblock}
          onUnblockAll={handleUnblockAll}
          onRefresh={() => {
            const client = clientRef.current;

            if (client?.isOnline) {
              void loadBlocklist(client);
            }
          }}
        />
      )}

      <p>JID: {jid ?? "-"}</p>

      <p>Recipient: {recipient || "-"}</p>

      {status === "online" && (
        <div className="flex items-center gap-2 text-sm">
          <span>Client State:</span>

          {!csiSupported ? (
            <span className="rounded-full bg-gray-100 px-3 py-1 text-gray-600">Unsupported</span>
          ) : (
            <span className={clientState === "active" ? "rounded-full bg-green-100 px-3 py-1 text-green-700" : "rounded-full bg-amber-100 px-3 py-1 text-amber-700"}>{clientState === "active" ? "Active" : "Inactive"}</span>
          )}
        </div>
      )}

      <ConnectDialog onConnect={connect} disabled={status !== "disconnected" && status !== "error"} />

      <button type="button" onClick={disconnect} disabled={status === "disconnected"} className="cursor-pointer rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50">
        Disconnect
      </button>

      <MessageRecoveryPanel
        messages={recoverableMessages.filter((message) => getBareJid(message.to) === recipient)}
        disabled={messagingDisabled || loadingHistory || !clientRef.current?.streamManagement?.enabled}
        error={recoveryError}
        onRetry={handleRetryMessage}
        onDismiss={handleDismissMessage}
      />

      {status === "online" && jid && recipient && blocklistLoaded && !isRecipientBlocked && recipient !== getBareJid(jid) && (
        <ProfilePanel key={`contact-profile-${jid}-${recipient}`} clientRef={clientRef} account={getBareJid(jid)} peer={recipient} />
      )}
      {status === "online" && recipient && (
        <div className="flex w-full max-w-2xl items-center justify-between">
          <span className="flex items-center gap-2 font-medium">
            <Avatar jid={recipient} />
            {recipient}
          </span>

          {blockedJids.has(recipient) ? (
            <button type="button" disabled={blockingLoading || !blocklistLoaded} onClick={() => void handleUnblock(recipient)} className="cursor-pointer rounded-lg bg-green-600 px-4 py-2 text-sm text-white disabled:opacity-50">
              Unblock
            </button>
          ) : (
            <button
              type="button"
              disabled={blockingLoading || !blocklistLoaded || isRecipientBlocked}
              onClick={() => void handleBlock(recipient)}
              className="cursor-pointer rounded-lg bg-red-600 px-4 py-2 text-sm text-white disabled:opacity-50"
            >
              Block
            </button>
          )}
        </div>
      )}

      {status === "online" && (
        <>
          <div className="flex w-full max-w-5xl items-center justify-between text-sm text-gray-500">
            <span>{messages.length} messages</span>
            {recipient && unreadCounts.has(recipient) && (
              <button
                type="button"
                className="cursor-pointer text-blue-600"
                onClick={() => {
                  const last = inbox.get(recipient)?.pending.at(-1)?.[0];
                  if (last && recipient === recipientRef.current) readThrough(recipient, last);
                }}
              >
                Mark as read ({unreadCounts.get(recipient)})
              </button>
            )}

            <span>{historyCursor && hasMoreHistory ? "More history available" : ""}</span>
          </div>

          <MessageList
            key={`list-${jid}-${recipient}`}
            peer={recipient ?? ""}
            messages={displayedMessages}
            loadingHistory={loadingHistory}
            hasMoreHistory={hasMoreHistory}
            onLoadOlder={loadOlderMessages}
            onDisplayed={handleDisplayed}
            onReply={handleReply}
            myJid={jid ?? ""}
            reactions={reactions}
            onReact={handleReaction}
            editingId={editingId}
            editableMessageId={latestOutgoing?.protocolId ?? null}
            onEdit={handleEdit}
            onCancelEdit={cancelEdit}
            onSaveEdit={handleSaveEdit}
            onRetract={handleRetractMessage}
          />
        </>
      )}

      <div aria-live="polite" className="min-h-5 w-full max-w-5xl text-sm text-gray-500">
        {Array.from(typingUsers).map((from) => (
          <p key={from}>{from.split("@")[0]} is typing...</p>
        ))}
      </div>

      {replyTo && (
        <div className="flex w-full max-w-5xl items-center gap-3 rounded-lg border-l-4 border-blue-500 bg-blue-50 p-3 dark:bg-blue-950">
          <div className="min-w-0 flex-1">
            <p className="text-sm font-semibold text-blue-600 dark:text-blue-300">Replying to {replyTo.isMine ? "yourself" : replyTo.from.split("@")[0]}</p>

            <p className="truncate text-sm text-gray-600 dark:text-gray-300">{replyTo.body}</p>
          </div>

          <button type="button" onClick={cancelReply} aria-label="Cancel reply" className="cursor-pointer rounded-full px-3 py-1 text-xl text-gray-500 hover:bg-gray-200 dark:hover:bg-neutral-700">
            ×
          </button>
        </div>
      )}

      <FileUpload key={`upload-${jid ?? "offline"}-${recipient}`} service={uploadService} onUpload={handleUploadFile} disabled={messagingDisabled || editingId !== null || replyTo !== null} />

      {isRecipientBlocked && <div className="w-full max-w-2xl rounded-xl border border-red-200 bg-red-50 p-4 text-center text-sm text-red-700">You've blocked communication with {recipient}. Unblock them to continue messaging.</div>}

      <MessageInput key={`message-${jid ?? "offline"}-${recipient}`} onSend={handleSendMessage} onChatState={handleChatState} disabled={messagingDisabled || editingId !== null} />

      <button
        type="button"
        disabled={status !== "online"}
        onClick={() => {
          const sm = clientRef.current?.streamManagement;

          if (!sm) return;

          console.table({
            enabled: sm.enabled,
            resumable: sm.resumable,
            max: sm.max,
            sent: sm.sent,
            received: sm.received,
            acknowledged: sm.acknowledged,
            pending: sm.pending,
          });
        }}
        className="cursor-pointer rounded bg-purple-600 px-4 py-2 text-white disabled:opacity-50"
      >
        Inspect Stream Management
      </button>

      {process.env.NODE_ENV === "development" && (
        <button type="button" disabled={status !== "online"} onClick={() => clientRef.current?.simulateNetworkFailure()} className="cursor-pointer rounded bg-orange-600 px-4 py-2 text-white disabled:opacity-50">
          Simulate Network Failure
        </button>
      )}

      {process.env.NODE_ENV === "development" && (
        <button type="button" disabled={status !== "online"} onClick={() => clientRef.current?.simulateAckTimeout()} className="cursor-pointer rounded bg-purple-600 px-4 py-2 text-white disabled:opacity-50">
          Simulate ACK Timeout
        </button>
      )}

      <button
        type="button"
        onClick={() => {
          const client = clientRef.current;

          if (!client) return;

          console.log("Recovery queue size:", client.recoveryQueueSize);

          console.table(
            client.recoverableMessages.map((message) => ({
              id: message.id,
              originId: message.originId,
              to: message.to,
              status: message.status,
              attempts: message.attempts,
              sentAt: message.sentAt,
            })),
          );
        }}
        className="cursor-pointer rounded bg-amber-600 px-4 py-2 text-white"
      >
        Inspect Recovery Queue
      </button>

      {process.env.NODE_ENV === "development" && (
        <button type="button" disabled={status !== "online"} onClick={() => clientRef.current?.simulateRecoveryFailure()} className="cursor-pointer rounded bg-rose-600 px-4 py-2 text-white disabled:opacity-50">
          Simulate Recovery Failure
        </button>
      )}

      {process.env.NODE_ENV === "development" && (
        <div className="flex gap-2">
          <button
            type="button"
            disabled={status !== "online" || !csiSupported || clientState === "active"}
            onClick={() => clientRef.current?.setActive()}
            className="cursor-pointer rounded bg-green-600 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Set Active
          </button>

          <button
            type="button"
            disabled={status !== "online" || !csiSupported || clientState === "inactive"}
            onClick={() => clientRef.current?.setInactive()}
            className="cursor-pointer rounded bg-amber-600 px-4 py-2 text-white disabled:cursor-not-allowed disabled:opacity-50"
          >
            Set Inactive
          </button>
        </div>
      )}

      {process.env.NODE_ENV === "development" && (
        <button
          type="button"
          disabled={status !== "online" || !blocklistLoaded}
          onClick={() => {
            void clientRef.current?.block(["bob@localhost", "charlie@localhost", "david@localhost"]).catch(console.error);
          }}
          className="cursor-pointer rounded bg-red-600 px-4 py-2 text-white disabled:opacity-50"
        >
          Block 3 Users
        </button>
      )}
    </main>
  );

  const account = jid && status === "online" ? getBareJid(jid) : null;
  const peers = blocklistLoaded ? [...roster.map((contact) => contact.jid), ...(recipient ? [recipient] : [])].filter((peer) => !blockedJids.has(peer) && !blockedJids.has(peer.split("@")[1])) : [];
  return (
    <AvatarProvider clientRef={clientRef} account={account} peers={peers}>
      {playground}
    </AvatarProvider>
  );
}

function syncClientVisibility(client: XMPPClient): void {
  if (!client.isOnline) return;

  if (!client.csiSupported) return;

  if (document.hidden) {
    client.setInactive();
  } else {
    client.setActive();
  }
}
