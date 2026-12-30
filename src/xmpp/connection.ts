import { authenticatePlain, getAuthMechanisms } from "./authentication";
import { type Avatar, answerCapabilities, avatarEvent, capabilityVersion, fetchAvatar, publishAvatar } from "./avatar";
import { acknowledgeBlockingPush, applyBlockingPush, type BlockingPush, blockUsers, getBlocklist, parseBlockingPush, unblockAllUsers, unblockUsers } from "./blocking";
import { type CarbonMessage, enableCarbons, isCarbonMessage, parseCarbonMessage } from "./carbons";
import { type ChatState, type ChatStateNotification, parseChatState, sendChatState } from "./chat-state";
import { type ClientState, sendClientState, supportsClientState } from "./client-state";
import type { MessageCorrection } from "./correction";
import { type DiscoInfo, type DiscoItem, discoverInfo, discoverItems } from "./discovery";
import { IQManager, IQTimeoutError } from "./iq";
import { type ArchivedMessage, MAMManager, type MAMQueryOptions, type MAMResult } from "./mam";
import { type DisplayedMarker, parseDisplayedMarker, sendDisplayedMarker } from "./markers";
import { type ChatMessage, parseMessage, type SendMessageOptions, sendMessage } from "./message";
import { NS } from "./namespaces";
import { isPingRequest, type PingResult, respondToPing, sendPing } from "./ping";
import { type Presence, type PresenceOptions, parsePresence, sendPresence, sendUnavailablePresence } from "./presence";
import { type PushCommand, pushCommand } from "./push";
import { type ReactionUpdate, sendReactions } from "./reactions";
import { type DeliveryReceipt, parseReceipt, requestsReceipt, sendReceipt } from "./receipts";
import { buildRetryXml, MessageRecoveryQueue, type ReconciliationResult, type RecoverableMessage, type RecoveryEvent, type RecoveryReason } from "./recovery";
import { type MessageRetraction, type SendRetractionOptions, sendRetraction } from "./retraction";
import { Rooms } from "./rooms";
import { acknowledgeRosterPush, parseRosterPush, type RosterItem, type RosterPush, removeRosterItem, requestRoster, type SaveRosterItemOptions, saveRosterItem } from "./roster";
import { createManagedSocket, type PendingStanza, type StreamManagement, type StreamManagementInfo } from "./stream-management";
import { type SubscriptionAction, sendSubscription } from "./subscriptions";
import { type UploadedFile, type UploadOptions, uploadFile } from "./upload";
import { getProfile, saveOwnProfile, type UserProfile } from "./vcard";

export type ConnectionStatus = "disconnected" | "connecting" | "connected" | "authenticating" | "authenticated" | "binding" | "resuming" | "online" | "reconnecting" | "error";

export interface XMPPClientOptions {
  url: string;
  domain: string;
  username: string;
  password: string;
  sendReceipts?: boolean;
  sendDisplayedMarkers?: boolean;
  autoReconnect?: boolean;
  reconnectInitialDelay?: number;
  reconnectMaxDelay?: number;
  maxReconnectAttempts?: number;
  smMaxPending?: number;
  smAckTimeout?: number;
  autoPing?: boolean;
  pingInterval?: number;
  inactivePingInterval?: number;
  pingTimeout?: number;
  maxPingFailures?: number;
}

export class XMPPClient {
  public onSubscriptionPresence?: (element: Element) => void;

  public sendPresenceSubscription(peer: string, action: SubscriptionAction): void {
    const socket = this.socket;
    if (!this.isOnline || !this.jid || !socket || socket.readyState !== WebSocket.OPEN) {
      throw new Error("XMPP is offline");
    }
    if (peer === this.jid.split("/")[0] || this.isBlocked(peer)) {
      throw new Error("Presence action unavailable for this contact");
    }
    sendSubscription(socket, peer, action);
  }

  private socket: WebSocket | null = null;

  private iq: IQManager | null = null;

  private readonly options: XMPPClientOptions;

  private _status: ConnectionStatus = "disconnected";

  private _jid: string | null = null;

  private readonly lastChatStates = new Map<string, ChatState>();

  private readonly chatStatePeers = new Set<string>();

  private mam: MAMManager | null = null;

  private _carbonsEnabled = false;

  private sm: StreamManagement | null = null;

  private smSupported = false;

  private reconnectTimer: ReturnType<typeof setTimeout> | null = null;

  private reconnectAttempts = 0;

  private manualDisconnect = false;

  private reconnectBlocked = false;

  private connectedBefore = false;

  private previousSm: StreamManagement | null = null;

  private previousSmDisconnectedAt: number | null = null;

  private previousJid: string | null = null;

  private previousCarbonsEnabled = false;

  private readonly recoveryQueue = new MessageRecoveryQueue();

  private debugSkipNextResume = false;

  private _csiSupported = false;

  private _clientState: ClientState = "active";

  private pingTimer: ReturnType<typeof setTimeout> | null = null;

  private pingInFlight: Promise<PingResult> | null = null;

  private lastIncomingAt = 0;

  private consecutivePingFailures = 0;

  private _lastPing: PingResult | null = null;

  private pingGeneration = 0;

  private _blockedJids = new Set<string>();

  private _blocklistLoaded = false;

  private blocklistVersion = 0;

  // RFC 6121 — Roster Management

  private _roster = new Map<string, RosterItem>();

  private _rosterLoaded = false;

  private rosterRequestId = 0;

  public onStatusChange?: (status: ConnectionStatus) => void;

  public onMessage?: (message: ChatMessage) => void;

  public onPresence?: (presence: Presence) => void;

  public onError?: (error: Error) => void;

  public readonly muc = new Rooms(
    () => {
      if (!this.socket || !this.iq || !this.isOnline) throw new Error("Offline");
      return { socket: this.socket, iq: this.iq };
    },
    (peer) => this.isBlocked(peer),
  );
  public onOnline?: (jid: string) => void;

  public onChatState?: (notification: ChatStateNotification) => void;

  public onReceipt?: (receipt: DeliveryReceipt) => void;

  public onDisplayed?: (marker: DisplayedMarker) => void;

  public onReaction?: (reaction: ReactionUpdate) => void;

  public onCorrection?: (correction: MessageCorrection) => void;

  public onRecovery?: (event: RecoveryEvent) => void;

  public onRecoveryChange?: (messages: RecoverableMessage[]) => void;

  public onReconciled?: (result: ReconciliationResult) => void;

  public onRetraction?: (retraction: MessageRetraction) => void;

  public onClientStateChange?: (state: ClientState) => void;

  public onPong?: (result: PingResult) => void;

  public onPingTimeout?: (failures: number) => void;

  public onBlocklistChange?: (blockedJids: ReadonlySet<string>) => void;

  public onBlockingPush?: (push: BlockingPush) => void;

  public onRosterChange?: (contacts: RosterItem[]) => void;

  public onRosterPush?: (push: RosterPush) => void;

  onCarbon?: (carbon: CarbonMessage) => void;

  onReconnecting?: (info: { attempt: number; delay: number }) => void;

  onResumed?: (jid: string) => void;

  constructor(options: XMPPClientOptions) {
    this.options = options;
  }

  public get recoverableMessages(): RecoverableMessage[] {
    return this.recoveryQueue.all;
  }

  public get recoveryQueueSize(): number {
    return this.recoveryQueue.size;
  }

  public get csiSupported(): boolean {
    return this._csiSupported;
  }

  public get clientState(): ClientState {
    return this._clientState;
  }

  public get lastPing(): PingResult | null {
    return this._lastPing;
  }

  public get pingFailures(): number {
    return this.consecutivePingFailures;
  }

  public get isPinging(): boolean {
    return this.pingInFlight !== null;
  }

  public get blockedJids(): ReadonlySet<string> {
    return new Set(this._blockedJids);
  }

  public get blocklistLoaded(): boolean {
    return this._blocklistLoaded;
  }

  public getRecoverableMessages(recipient: string): RecoverableMessage[] {
    return this.recoveryQueue.getByRecipient(recipient);
  }

  get streamManagement(): StreamManagementInfo | null {
    return this.sm?.info ?? null;
  }

  get status(): ConnectionStatus {
    return this._status;
  }

  get jid(): string | null {
    return this._jid;
  }

  get isOnline(): boolean {
    return this._status === "online";
  }

  get carbonsEnabled(): boolean {
    return this._carbonsEnabled;
  }

  private setStatus(status: ConnectionStatus): void {
    this._status = status;

    this.onStatusChange?.(status);
  }

  public openConnection(): void {
    if (this.socket) return;

    this.setStatus("connecting");

    let socket: WebSocket;

    try {
      const { socket: sk, sm } = createManagedSocket(this.options.url, {
        maxPending: this.options.smMaxPending ?? 1000,
        ackTimeout: this.options.smAckTimeout ?? 30000,
      });

      socket = sk;
      this.sm = sm;
      this.smSupported = false;

      this._csiSupported = false;
      this._clientState = "active";

      sm.onAcknowledged = (stanzas) => {
        if (this.sm !== sm && this.previousSm !== sm) {
          return;
        }

        this.handleAcknowledgedStanzas(stanzas);
      };

      sm.onAckTimeout = () => {
        if (this.socket !== socket) return;

        if (this.manualDisconnect) return;

        if (socket.readyState !== WebSocket.OPEN) return;

        console.warn("Closing WebSocket because SM acknowledgement timed out");

        socket.close(4002, "SM acknowledgement timeout");
      };

      sm.onQueueOverflow = () => {
        if (this.socket !== socket) return;

        if (this.manualDisconnect) return;

        if (socket.readyState !== WebSocket.OPEN) return;

        console.warn("Closing WebSocket because SM pending queue is full");

        socket.close(4003, "SM queue overflow");
      };
    } catch (error) {
      this.onError?.(error instanceof Error ? error : new Error(String(error)));

      if (this.canReconnect()) {
        this.scheduleReconnect();
      } else {
        this.setStatus("error");
      }

      return;
    }

    this.socket = socket;
    socket.addEventListener("message", (event: MessageEvent) => {
      if (this.socket !== socket || !this.jid || typeof event.data !== "string") return;
      if (!/^\s*<(?:[\w.-]+:)?presence(?=[\s/>])/.test(event.data)) return;
      const element = new DOMParser().parseFromString(event.data, "application/xml").documentElement;
      if (element.localName === "presence" && element.namespaceURI === "jabber:client") {
        if (element.getElementsByTagNameNS(NS.MUC + "#user", "x").length) return;
        this.onSubscriptionPresence?.(element);
      }
    });

    const iq = new IQManager(socket, this.options.domain);

    this.iq = iq;

    socket.onopen = () => {
      if (this.socket !== socket) return;

      if (socket.protocol !== "xmpp") {
        this.reconnectBlocked = true;
        this.fail(new Error("XMPP subprotocol not negotiated"));
        return;
      }

      this.setStatus("connected");

      this.openStream(socket);
    };

    socket.onmessage = (event) => {
      if (this.socket !== socket) return;

      void this.handleStanza(event.data, socket, iq).catch((error) => {
        if (this.socket !== socket) return;

        if (this.manualDisconnect) return;

        console.error("XMPP processing error:", error);

        this.onError?.(error instanceof Error ? error : new Error(String(error)));

        socket.close(4000, "XMPP processing error");
      });
    };

    socket.onerror = () => {
      if (this.socket !== socket) return;

      console.warn("WebSocket transport error:", {
        readyState: socket.readyState,
      });
    };

    socket.onclose = (event) => {
      const current = this.socket === socket;

      iq.clear();

      if (!current) return;

      this.stopAutoPing();

      this._lastPing = null;

      console.log("WebSocket closed:", {
        code: event.code,
        reason: event.reason,
        wasClean: event.wasClean,
        manualDisconnect: this.manualDisconnect,
      });

      this.socket = null;
      this.iq = null;

      this.sm?.suspend();

      if (!this.manualDisconnect && !this.reconnectBlocked && this.sm?.enabled && this.sm.resumable && this._jid) {
        this.clearPreviousStreamManagement();

        this.previousSm = this.sm;

        this.previousSmDisconnectedAt = Date.now();

        this.previousJid = this._jid;

        this.previousCarbonsEnabled = this._carbonsEnabled;

        console.log("Previous SM session preserved:", {
          jid: this.previousJid,
          pending: this.sm.info.pending,
          received: this.sm.info.received,
          acknowledged: this.sm.info.acknowledged,
          max: this.sm.info.max,
        });
      } else {
        if (!this.manualDisconnect && this.sm?.enabled && this._jid) {
          this.captureRecoverableMessages(this.sm, this._jid, "sm-unavailable");
        }

        this.sm?.reset();
      }

      this.sm = null;
      this.smSupported = false;

      this._jid = null;

      this._carbonsEnabled = false;

      this.lastChatStates.clear();
      this.chatStatePeers.clear();

      this.mam?.clear();
      this.mam = null;

      if (this.manualDisconnect) {
        this.setStatus("disconnected");
        return;
      }

      if (this.canReconnect()) {
        this.scheduleReconnect();
        return;
      }

      this.recoverPreviousSession("reconnect-exhausted");

      this.setStatus("error");

      this._csiSupported = false;
      this._clientState = "active";

      this._blocklistLoaded = false;

      this.blocklistVersion += 1;
    };
  }

  private openStream(socket: WebSocket): void {
    const open = document.createElementNS(NS.FRAMING, "open");

    open.setAttribute("to", this.options.domain);
    open.setAttribute("version", "1.0");

    socket.send(new XMLSerializer().serializeToString(open));
  }

  private async handleStanza(data: string, socket: WebSocket, iq: IQManager): Promise<void> {
    if (socket !== this.socket) return;

    const doc = new DOMParser().parseFromString(data, "application/xml");

    const root = doc.documentElement;

    if (root.localName === "parsererror") {
      throw new Error("Invalid incoming XMPP XML");
    }

    this.lastIncomingAt = performance.now();

    const sm = this.sm;

    if (sm?.handle(root)) return;

    // Capture whether this stanza arrived under SM.
    const shouldCount = sm?.enabled ?? false;

    await this.processStanza(data, root, socket, iq);

    if (shouldCount && this.socket === socket) {
      sm?.trackIncoming(root);
    }
  }

  private async processStanza(data: string, root: Element, socket: WebSocket, iq: IQManager): Promise<void> {
    if (iq.handleResponse(root)) return;
    if (this.muc.bookmarks.handle(root)) return;
    if (this.muc.handle(root)) return;
    if (this.capsVersion && answerCapabilities(socket, root, this.capsVersion)) return;

    // RFC 6121 — Roster push

    if (root.localName === "iq" && this._jid) {
      const push = parseRosterPush(root, this._jid);

      if (push) {
        if (push.action === "remove") {
          this._roster.delete(push.jid);
        } else {
          this._roster.set(push.item.jid, push.item);
        }

        acknowledgeRosterPush(socket, root);

        console.log("Roster push:", push);

        this.onRosterChange?.(this.roster);

        this.onRosterPush?.(push);

        return;
      }
    }

    // XEP-0016 — Privacy list push
    if (root.localName === "iq" && root.namespaceURI === NS.CLIENT && root.getAttribute("type") === "set" && root.getAttribute("id")) {
      const query = root.firstElementChild;

      if (query?.localName === "query" && query.namespaceURI === NS.PRIVACY && root.children.length === 1 && query.children.length === 1) {
        const from = root.getAttribute("from");
        const myBareJid = this._jid?.split("/")[0];

        if (!myBareJid || (from !== null && from !== myBareJid && from !== this.options.domain)) {
          return;
        }

        const list = query.firstElementChild;

        if (list?.localName === "list" && list.namespaceURI === NS.PRIVACY && list.hasAttribute("name")) {
          acknowledgeBlockingPush(socket, root);

          console.log("Privacy list updated:", list.getAttribute("name"));

          return;
        }
      }
    }

    // XEP-0191 — Blocking push
    const blockingPush = parseBlockingPush(root);

    if (blockingPush) {
      const from = root.getAttribute("from");

      const myBareJid = this._jid?.split("/")[0];

      if (!myBareJid) return;

      // Only accept pushes from our server or account.
      if (from !== null && from !== myBareJid && from !== this.options.domain) {
        console.warn("Rejected unauthorized blocking push");

        return;
      }

      const next = applyBlockingPush(this._blockedJids, blockingPush);

      this.updateBlocklist(next);

      acknowledgeBlockingPush(socket, root);

      console.log("Blocking push:", blockingPush);

      this.onBlockingPush?.(blockingPush);

      return;
    }

    // XEP-0199 — Incoming ping request
    if (isPingRequest(root)) {
      const from = root.getAttribute("from");

      const myBareJid = this._jid?.split("/")[0];

      const allowed = !from || from === this.options.domain || (myBareJid !== undefined && from.split("/")[0] === myBareJid);

      console.log("Incoming XMPP ping:", {
        from,
        allowed,
      });

      respondToPing(socket, root, allowed);

      return;
    }

    switch (root.localName) {
      case "open": {
        console.log("XMPP stream opened");

        break;
      }

      case "features": {
        if (root.namespaceURI !== NS.STREAM) break;

        await this.handleFeatures(root, socket, iq);

        break;
      }

      case "success": {
        if (root.namespaceURI !== NS.SASL || this._status !== "authenticating") {
          break;
        }

        this.setStatus("authenticated");

        this.openStream(socket);

        break;
      }

      case "failure": {
        if (root.namespaceURI === NS.SASL) {
          this.reconnectBlocked = true;

          throw new Error("Authentication failed");
        }

        break;
      }

      case "presence": {
        if (root.namespaceURI !== NS.CLIENT) break;

        const presence = parsePresence(root);

        this.onPresence?.(presence);

        break;
      }

      case "message": {
        if (root.namespaceURI !== NS.CLIENT) break;

        if (this.mam?.handleMessage(root)) break;
        const owner = avatarEvent(root);
        if (owner && !this.isBlocked(owner)) this.onAvatarChange?.(owner);

        // XEP-0280 Message Carbons
        if (isCarbonMessage(root)) {
          if (!this._jid) break;

          const carbon = parseCarbonMessage(root, this._jid);

          if (!carbon) break;

          const { direction, element } = carbon;

          // XEP-0333 Displayed Markers
          const displayed = parseDisplayedMarker(element);

          if (displayed) {
            if (direction === "received") {
              console.log("Carbon displayed:", displayed);

              this.onDisplayed?.(displayed);
            }

            break;
          }

          // XEP-0184 Delivery Receipts
          const receipt = parseReceipt(element);

          if (receipt) {
            if (direction === "received") {
              console.log("Carbon receipt:", receipt);

              this.onReceipt?.(receipt);
            }

            break;
          }

          // Ordinary messages, reactions and corrections
          this.onCarbon?.(carbon);

          break;
        }

        // XEP-0333 — Displayed markers

        const displayed = parseDisplayedMarker(root);

        if (displayed) {
          this.onDisplayed?.(displayed);
          break;
        }

        // XEP-0184 — Delivery receipts

        const receipt = parseReceipt(root);

        if (receipt) {
          this.onReceipt?.(receipt);
        }

        // XEP-0085 — Chat state notifications

        const notification = parseChatState(root);

        if (notification) {
          const bareJid = notification.from.split("/")[0];

          this.chatStatePeers.add(bareJid);

          this.onChatState?.(notification);
        }

        // Parse normal messages

        const message = parseMessage(root);

        if (message.retractId) {
          if (message.type !== "chat" || !message.from) {
            break;
          }

          const retraction: MessageRetraction = {
            targetId: message.retractId,

            eventId: message.id ?? message.originId ?? crypto.randomUUID(),

            from: message.from.split("/")[0],

            timestamp: message.delayStamp ? new Date(message.delayStamp) : new Date(),
          };

          console.log("Incoming retraction:", retraction);

          this.onRetraction?.(retraction);

          break;
        }

        // XEP-0444 — Message reactions

        if (message.type === "chat" && message.reaction && message.from) {
          const delay = Array.from(root.children).find((element) => element.namespaceURI === NS.DELAY && element.localName === "delay");

          const stamp = delay?.getAttribute("stamp");

          const timestamp = stamp ? new Date(stamp) : new Date();

          if (Number.isNaN(timestamp.getTime())) {
            break;
          }

          this.onReaction?.({
            messageId: message.reaction.messageId,
            emojis: message.reaction.emojis,
            from: message.from.split("/")[0],
            eventId: message.originId ?? message.id ?? crypto.randomUUID(),
            timestamp,
          });

          break;
        }

        // XEP-0184 — Automatically acknowledge delivery

        if (this.options.sendReceipts === true && !receipt && message.type === "chat" && message.body !== null && message.id && message.from && requestsReceipt(root) && !this.isBlocked(message.from)) {
          sendReceipt(socket, message.from, message.id);
        }

        // XEP-0308 — Last Message Correction

        if (message.type === "chat" && message.replaceId && message.id && message.from && message.body !== null) {
          const timestamp = message.delayStamp ? new Date(message.delayStamp) : new Date();

          if (Number.isNaN(timestamp.getTime())) {
            break;
          }

          this.onCorrection?.({
            targetId: message.replaceId,
            eventId: message.id,
            from: message.from.split("/")[0],
            body: message.body,
            timestamp,
          });

          break;
        }

        this.onMessage?.(message);

        break;
      }

      case "iq": {
        console.log("Unhandled IQ:", data);

        break;
      }

      case "close": {
        if (root.namespaceURI !== NS.FRAMING) break;

        socket.close(1000);

        break;
      }

      case "error": {
        if (root.namespaceURI !== NS.STREAM) break;

        throw new Error("XMPP stream error");
      }
    }
  }

  private async handleFeatures(root: Element, socket: WebSocket, iq: IQManager): Promise<void> {
    if (this._status === "connected") {
      const mechanisms = getAuthMechanisms(root);

      if (!mechanisms.includes("PLAIN")) {
        throw new Error("SASL PLAIN is unavailable");
      }

      this.setStatus("authenticating");

      authenticatePlain(socket, this.options.username, this.options.password);

      return;
    }

    if (this._status !== "authenticated") return;

    // XEP-0198 — Stream Management
    this.smSupported = Array.from(root.children).some((child) => child.localName === "sm" && child.namespaceURI === NS.SM);

    // XEP-0352 — Client State Indication
    this._csiSupported = supportsClientState(root);

    console.log("SM supported:", this.smSupported);
    console.log("CSI supported:", this._csiSupported);

    const bind = root.getElementsByTagNameNS(NS.BIND, "bind");

    if (bind.length === 0) {
      throw new Error("Resource binding is unavailable");
    }

    console.log("SM supported:", this.smSupported);

    const skipResume = process.env.NODE_ENV === "development" && this.debugSkipNextResume && this.previousSm !== null;

    if (skipResume) {
      this.debugSkipNextResume = false;

      console.warn("Debug: skipping session resumption");
    }

    // XEP-0198 resumes an already bound resource. Binding first would create
    // a new session and lose the chance to reconcile the old stanza counters.
    const canResume = !skipResume && this.canResumeSession();

    if (canResume) {
      const resumed = await this.tryResumeSession(socket, iq);

      if (this.socket !== socket) return;

      if (resumed) {
        return;
      }
    }

    // Previous session could not be restored.
    if (this.previousSm) {
      let reason: RecoveryReason;

      if (skipResume) {
        reason = "resume-failed";
      } else if (!this.smSupported) {
        reason = "sm-unavailable";
      } else if (!canResume) {
        reason = "session-expired";
      } else {
        reason = "resume-failed";
      }

      this.recoverPreviousSession(reason);
    }

    // Continue existing fresh login.
    this.setStatus("binding");

    const jid = await this.bindResource(iq);

    if (this.socket !== socket) return;

    this._jid = jid;

    this.mam = new MAMManager(iq, jid);

    if (this.smSupported && this.sm) {
      const enabled = await this.sm.enable();

      if (this.socket !== socket) return;

      console.log("Stream Management enabled:", enabled);
    }

    try {
      await enableCarbons(iq, jid);

      if (this.socket !== socket) return;

      this._carbonsEnabled = true;

      console.log("Message Carbons enabled");
    } catch (error) {
      if (this.socket !== socket) return;

      this._carbonsEnabled = false;

      console.warn("Failed to enable Message Carbons:", error);
    }

    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    // RFC 6121 — Retrieve roster before initial presence

    this._rosterLoaded = false;

    try {
      await this.loadRoster();
    } catch (error) {
      console.warn("Failed to load roster:", error);
    }

    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    this.capsVersion = await capabilityVersion();
    if (this.socket !== socket || socket.readyState !== WebSocket.OPEN) return;
    sendPresence(socket, this.currentPresence, this.capsVersion);

    const recovered = this.reconnectAttempts > 0;

    this.connectedBefore = true;

    this.reconnectAttempts = 0;

    this.clearReconnectTimer();

    if (recovered) {
      console.log("Successfully reconnected");
    }

    this.setStatus("online");

    this.startAutoPing();

    this.muc.resetRoom(true);
    this.muc.startBookmarks(jid);
    this.onOnline?.(jid);
  }

  private async bindResource(iq: IQManager): Promise<string> {
    const bind = document.createElementNS(NS.BIND, "bind");

    const response = await iq.request({
      type: "set",
      payload: bind,
    });

    const jid = response.getElementsByTagNameNS(NS.BIND, "jid")[0]?.textContent;

    if (!jid) {
      throw new Error("Resource binding returned no JID");
    }

    return jid;
  }

  public sendMessage(options: SendMessageOptions): string {
    if (!this.socket || !this.isOnline) {
      throw new Error("Client is offline");
    }

    this.assertNotBlocked(options.to);

    const id = sendMessage(this.socket, options);

    if ((options.type ?? "chat") === "chat") {
      const bareJid = options.to.split("/")[0];

      this.lastChatStates.set(bareJid, "active");
    }

    return id;
  }

  public async getProfile(jid?: string): Promise<UserProfile> {
    const account = this.jid?.split("/")[0];
    const peer = jid?.split("/")[0];
    if (!this.isOnline || !this.iq || !account) throw new Error("XMPP is offline");
    if (peer && this.isBlocked(peer)) throw new Error("Contact is blocked");
    return getProfile(this.iq, account, peer);
  }

  public async saveProfile(original: UserProfile, draft: UserProfile): Promise<UserProfile> {
    const account = this.jid?.split("/")[0];
    if (!this.isOnline || !this.iq || !account) throw new Error("XMPP is offline");
    return saveOwnProfile(this.iq, account, original, draft);
  }

  private capsVersion?: string;
  public onAvatarChange?: (peer: string) => void;

  public async getAvatar(peer: string, cached?: Avatar): Promise<Avatar | null> {
    if (!this.isOnline || !this.iq || this.isBlocked(peer)) return null;
    return fetchAvatar(this.iq, peer, cached, peer === this.jid?.split("/")[0]);
  }

  public async setAvatar(png: Blob | null): Promise<void> {
    const iq = this.iq;
    const owner = this.jid?.split("/")[0];
    if (!this.isOnline || !iq || !owner) throw new Error("XMPP is offline");
    await publishAvatar(iq, owner, png);
    if (this.iq === iq) this.onAvatarChange?.(owner);
  }

  private currentPresence: PresenceOptions = {};

  public sendPresence(options: PresenceOptions = {}): void {
    if (!this.socket || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    sendPresence(this.socket, options, this.capsVersion);
    this.currentPresence = { ...options };
  }

  public async webPush(command: PushCommand): Promise<string> {
    if (!this.isOnline || !this.iq || !this.jid) throw Error("XMPP is offline");
    return pushCommand(this.iq, this.jid.split("/")[0], command);
  }

  public async discoverInfo(to: string, node?: string): Promise<DiscoInfo> {
    if (!this.iq || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    return discoverInfo(this.iq, to, node);
  }

  public async discoverItems(to: string, node?: string): Promise<DiscoItem[]> {
    if (!this.iq || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    return discoverItems(this.iq, to, node);
  }

  private fail(error: Error): void {
    this.setStatus("error");

    this.socket?.close();

    this.onError?.(error);
  }

  public disconnect(): void {
    this.muc.bookmarks.clear();
    this.muc.resetRoom();
    this.currentPresence = {};
    this.stopAutoPing();

    this._lastPing = null;

    this.manualDisconnect = true;
    this.reconnectBlocked = true;

    this.clearReconnectTimer();

    this.reconnectAttempts = 0;
    this.connectedBefore = false;

    const socket = this.socket;

    if (socket?.readyState === WebSocket.OPEN) {
      try {
        if (this.isOnline) {
          sendUnavailablePresence(socket);
        }

        socket.send(`<close xmlns="${NS.FRAMING}"/>`);
      } catch (error) {
        console.warn("Graceful disconnect failed:", error);
      }
    }

    this.socket = null;

    this.iq?.clear();
    this.iq = null;

    this._jid = null;

    this.lastChatStates.clear();
    this.chatStatePeers.clear();

    this.mam?.clear();
    this.mam = null;

    this._carbonsEnabled = false;

    this.sm?.reset();
    this.sm = null;
    this.smSupported = false;

    this.clearPreviousStreamManagement();

    this.clearRecoveryQueue();

    if (socket?.readyState === WebSocket.OPEN) {
      const closeSocket = () => {
        clearTimeout(timeout);

        socket.removeEventListener("message", handleClose);

        if (socket.readyState === WebSocket.OPEN) {
          socket.close(1000, "User disconnected");
        }
      };

      const handleClose = (event: MessageEvent) => {
        const root = new DOMParser().parseFromString(event.data, "application/xml").documentElement;

        if (root.localName === "close" && root.namespaceURI === NS.FRAMING) {
          closeSocket();
        }
      };

      // Fallback if the server doesn't respond.
      const timeout = setTimeout(closeSocket, 3000);

      socket.addEventListener("message", handleClose);

      socket.addEventListener("close", closeSocket, {
        once: true,
      });
    } else if (socket?.readyState === WebSocket.CONNECTING) {
      socket.close();
    }

    this.setStatus("disconnected");

    this.debugSkipNextResume = false;

    this._csiSupported = false;
    this._clientState = "active";

    this._blockedJids.clear();

    this._blocklistLoaded = false;

    this.blocklistVersion += 1;

    this.rosterRequestId++;

    this._roster.clear();

    this._rosterLoaded = false;

    this.onRosterChange?.([]);
  }

  public sendChatState(to: string, state: ChatState): void {
    if (!this.socket || !this.isOnline) return;

    if (this.isBlocked(to)) return;

    const bareJid = to.split("/")[0];

    console.log("Chat state debug:", {
      to: bareJid,
      state,
      supported: this.chatStatePeers.has(bareJid),
      previous: this.lastChatStates.get(bareJid),
    });

    if (!this.chatStatePeers.has(bareJid)) {
      console.log("Chat state skipped: unknown support");
      return;
    }

    if (this.lastChatStates.get(bareJid) === state) {
      console.log("Chat state skipped: duplicate");
      return;
    }

    sendChatState(this.socket, to, state);

    this.lastChatStates.set(bareJid, state);

    console.log("Chat state sent:", state);
  }

  public async getHistory(options: MAMQueryOptions): Promise<MAMResult> {
    if (!this.mam || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    return this.mam.query(options);
  }

  public markDisplayed(to: string, messageId: string): boolean {
    console.log("Displayed marker debug:", {
      to,
      messageId,
      online: this.isOnline,
      enabled: this.options.sendDisplayedMarkers,
      blocked: this.isBlocked(to),
      blocklistLoaded: this.blocklistLoaded,
    });

    if (!this.socket || !this.isOnline || this.options.sendDisplayedMarkers !== true) {
      return false;
    }

    if (this.isBlocked(to)) return false;

    sendDisplayedMarker(this.socket, to, messageId);

    return true;
  }

  public sendReactions(to: string, messageId: string, emojis: string[], store = true): string {
    if (!this.socket || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    return sendReactions(this.socket, to, messageId, emojis, store);
  }

  public async uploadFile(options: UploadOptions): Promise<UploadedFile> {
    if (!this.iq || !this.isOnline) {
      throw new Error("XMPP client is offline");
    }

    return uploadFile(this.iq, options);
  }

  private getReconnectDelay(): number {
    const initialDelay = this.options.reconnectInitialDelay ?? 1000;

    const maxDelay = this.options.reconnectMaxDelay ?? 30000;

    const exponentialDelay = Math.min(initialDelay * 2 ** Math.min(this.reconnectAttempts, 30), maxDelay);

    // Random delay between 80% and 100%.
    const jitter = 0.8 + Math.random() * 0.2;

    return Math.floor(exponentialDelay * jitter);
  }

  private clearReconnectTimer(): void {
    if (this.reconnectTimer !== null) {
      clearTimeout(this.reconnectTimer);
      this.reconnectTimer = null;
    }
  }

  private canReconnect(): boolean {
    if (this.manualDisconnect) return false;

    if (this.reconnectBlocked) return false;

    if (!this.connectedBefore) return false;

    if (this.options.autoReconnect === false) {
      return false;
    }

    const maxAttempts = this.options.maxReconnectAttempts ?? Infinity;

    return this.reconnectAttempts < maxAttempts;
  }

  private scheduleReconnect(): void {
    if (!this.canReconnect()) {
      if (!this.manualDisconnect) {
        this.setStatus("error");
      }

      return;
    }

    if (this.reconnectTimer !== null) return;

    if (this.socket) return;

    const delay = this.getReconnectDelay();

    this.reconnectAttempts += 1;

    const attempt = this.reconnectAttempts;

    console.log("Scheduling reconnect:", {
      attempt,
      delay,
    });

    this.reconnectTimer = setTimeout(() => {
      this.reconnectTimer = null;

      if (this.manualDisconnect) return;
      if (this.reconnectBlocked) return;
      if (this.socket) return;

      console.log("Reconnecting:", attempt);

      try {
        this.openConnection();
      } catch (error) {
        console.warn("Reconnect failed:", error);

        this.scheduleReconnect();
      }
    }, delay);

    this.setStatus("reconnecting");

    this.onReconnecting?.({
      attempt,
      delay,
    });
  }

  private clearPreviousStreamManagement(): void {
    this.previousSm?.reset();

    this.previousSm = null;

    this.previousSmDisconnectedAt = null;

    this.previousJid = null;

    this.previousCarbonsEnabled = false;
  }

  public connect(): void {
    if (this.socket) return;

    this.clearReconnectTimer();

    this.manualDisconnect = false;
    this.reconnectBlocked = false;

    this.reconnectAttempts = 0;
    this.connectedBefore = false;

    this.clearPreviousStreamManagement();

    this.openConnection();
  }

  public simulateNetworkFailure(): void {
    if (process.env.NODE_ENV !== "development") {
      return;
    }

    if (!this.socket || !this.isOnline) {
      return;
    }

    console.warn("Simulating network interruption");

    this.socket.close(4001, "Simulated network failure");
  }

  private canResumeSession(): boolean {
    if (!this.smSupported) return false;

    if (!this.previousSm?.resumable) return false;

    if (!this.previousJid) return false;

    if (this.previousSmDisconnectedAt === null) {
      return false;
    }

    const max = this.previousSm.info.max;

    if (max !== null) {
      const elapsed = Date.now() - this.previousSmDisconnectedAt;

      if (elapsed >= max * 1000) {
        console.warn("Previous SM session expired");

        return false;
      }
    }

    return true;
  }

  private async tryResumeSession(socket: WebSocket, iq: IQManager): Promise<boolean> {
    if (!this.canResumeSession()) {
      return false;
    }

    const sm = this.sm;
    const previousSm = this.previousSm;
    const previousJid = this.previousJid;

    if (!sm || !previousSm || !previousJid) {
      return false;
    }

    this.setStatus("resuming");

    console.log("Attempting session resumption:", {
      jid: previousJid,
      disconnectedFor: Date.now() - (this.previousSmDisconnectedAt ?? Date.now()),
    });

    const resumed = await sm.resume(previousSm);

    if (this.socket !== socket) {
      return false;
    }

    if (!resumed) {
      console.warn("Session resumption rejected. Falling back to resource binding.");

      return false;
    }

    // Restore previous resource.
    this._jid = previousJid;

    // Restore previous Carbons state.
    this._carbonsEnabled = this.previousCarbonsEnabled;

    this._clientState = "active";

    // Use the new IQ manager for future MAM queries.
    this.mam = new MAMManager(iq, previousJid);

    this.connectedBefore = true;

    this.reconnectAttempts = 0;

    this.clearReconnectTimer();

    // The new SM instance has copied the previous state.
    this.clearPreviousStreamManagement();

    console.log("Successfully resumed XMPP session:", {
      jid: this._jid,
      carbonsEnabled: this._carbonsEnabled,
      sent: sm.info.sent,
      received: sm.info.received,
      acknowledged: sm.info.acknowledged,
      pending: sm.info.pending,
    });

    this.setStatus("online");

    if (!this._rosterLoaded) {
      void this.loadRoster().catch((error) => {
        console.warn("Roster recovery failed:", error);
      });
    }

    this.startAutoPing();

    this.muc.startBookmarks(previousJid, true);
    this.onResumed?.(previousJid);

    return true;
  }

  public simulateAckTimeout(): void {
    if (process.env.NODE_ENV !== "development") {
      return;
    }

    if (!this.sm?.enabled) return;

    this.sm.debugIgnoreAcknowledgements = true;

    console.warn("Simulating missing SM acknowledgements");
  }

  private captureRecoverableMessages(sm: StreamManagement, jid: string, reason: RecoveryReason): void {
    const pending = sm.unacknowledged;

    if (pending.length === 0) {
      return;
    }

    const messages = this.recoveryQueue.capture(pending, jid);

    if (messages.length === 0) {
      return;
    }

    console.warn("Outgoing messages require recovery:", {
      reason,
      captured: messages.length,
      total: this.recoveryQueue.size,
    });

    this.onRecovery?.({
      reason,
      messages,
    });

    this.onRecoveryChange?.(this.recoveryQueue.all);
  }

  private recoverPreviousSession(reason: RecoveryReason): void {
    if (this.previousSm && this.previousJid) {
      this.captureRecoverableMessages(this.previousSm, this.previousJid, reason);
    }

    this.clearPreviousStreamManagement();
  }

  public removeRecoverableMessage(id: string): void {
    const removed = this.recoveryQueue.remove(id);

    if (!removed) return;

    this.onRecoveryChange?.(this.recoveryQueue.all);
  }

  private clearRecoveryQueue(): void {
    this.recoveryQueue.clear();

    this.onRecoveryChange?.([]);
  }

  public simulateRecoveryFailure(): void {
    if (process.env.NODE_ENV !== "development") {
      return;
    }

    if (!this.sm?.enabled || !this.isOnline) {
      return;
    }

    this.debugSkipNextResume = true;

    this.sm.debugIgnoreAcknowledgements = true;

    console.warn("Simulating missing acknowledgements and unavailable session recovery");
  }

  public reconcileRecoveryQueue(messages: readonly ArchivedMessage[], recipient: string): ReconciliationResult {
    if (!this._jid || this.recoveryQueue.size === 0) {
      return {
        checked: 0,
        resolved: [],
        remaining: this.recoveryQueue.size,
      };
    }

    const result = this.recoveryQueue.reconcile(messages, this._jid, recipient);

    if (result.checked === 0) {
      return result;
    }

    console.log("MAM reconciliation:", {
      checked: result.checked,
      resolved: result.resolved.length,
      remaining: result.remaining,
    });

    if (result.resolved.length > 0) {
      this.onRecoveryChange?.(this.recoveryQueue.all);
    }

    this.onReconciled?.(result);

    return result;
  }

  private handleAcknowledgedStanzas(stanzas: readonly PendingStanza[]): void {
    let changed = false;

    for (const stanza of stanzas) {
      if (stanza.type !== "message" || !stanza.id) {
        continue;
      }

      const resolved = this.recoveryQueue.resolveRetry(stanza.id);

      if (!resolved) continue;

      changed = true;

      console.log("Retried message acknowledged:", {
        id: stanza.id,
        sequence: stanza.sequence,
      });
    }

    if (changed) {
      this.onRecoveryChange?.(this.recoveryQueue.all);
    }
  }

  public retryMessage(id: string): boolean {
    const socket = this.socket;

    if (!socket || socket.readyState !== WebSocket.OPEN || !this.isOnline || !this._jid) {
      throw new Error("Client is offline");
    }

    if (!this.sm?.enabled) {
      throw new Error("Stream Management is required for tracked retries");
    }

    const existing = this.recoveryQueue.get(id);

    if (!existing) {
      return false;
    }

    if (existing.status === "retrying") {
      return false;
    }

    if (existing.from !== this._jid.split("/")[0]) {
      throw new Error("Recovery account mismatch");
    }

    this.assertNotBlocked(existing.to);

    const xml = buildRetryXml(existing);

    const message = this.recoveryQueue.markRetrying(id);

    if (!message) {
      return false;
    }

    try {
      // Use the managed socket so this fresh-session
      // transmission receives a new SM sequence number.
      socket.send(xml);
    } catch (error) {
      // If transmission was already tracked, keep it
      // retrying until SM resolves the pending stanza.
      const tracked = this.sm?.unacknowledged.some((stanza) => stanza.type === "message" && stanza.id === id);

      if (!tracked) {
        this.recoveryQueue.markUncertain(id);
      }

      this.onRecoveryChange?.(this.recoveryQueue.all);

      throw error;
    }

    this.onRecoveryChange?.(this.recoveryQueue.all);

    console.log("Manual message retry:", {
      id: message.id,
      to: message.to,
      attempts: message.attempts,
    });

    return true;
  }

  public dismissMessage(id: string): boolean {
    const message = this.recoveryQueue.get(id);

    if (!message) {
      return false;
    }

    if (message.status === "retrying") {
      return false;
    }

    this.removeRecoverableMessage(id);

    console.log("Recovery message dismissed:", {
      id,
    });

    return true;
  }

  public retractMessage(options: SendRetractionOptions): string {
    if (!this.socket || !this.isOnline) {
      throw new Error("Client is offline");
    }

    return sendRetraction(this.socket, options);
  }

  public setClientState(state: ClientState): boolean {
    const socket = this.socket;

    if (!socket || !this.isOnline) {
      return false;
    }

    if (socket.readyState !== WebSocket.OPEN) {
      return false;
    }

    if (!this._csiSupported) {
      return false;
    }

    if (this._clientState === state) {
      return false;
    }

    sendClientState(socket, state);

    this._clientState = state;

    console.log("CSI state:", state);

    this.onClientStateChange?.(state);

    // Adjust automatic ping frequency.
    if (state === "active") {
      const idleFor = performance.now() - this.lastIncomingAt;

      const remaining = this.getPingInterval() - idleFor;

      this.scheduleNextPing(Math.max(0, remaining));
    } else {
      this.scheduleNextPing();
    }

    return true;
  }

  public setActive(): boolean {
    return this.setClientState("active");
  }

  public setInactive(): boolean {
    return this.setClientState("inactive");
  }

  public async pingServer(): Promise<PingResult> {
    const iq = this.iq;
    const socket = this.socket;

    if (!iq || !socket || !this.isOnline || socket.readyState !== WebSocket.OPEN) {
      throw new Error("Client is offline");
    }

    if (this.pingInFlight) {
      return this.pingInFlight;
    }

    const request = sendPing(iq, this.options.domain, this.options.pingTimeout ?? 10000);

    this.pingInFlight = request;

    try {
      const result = await request;

      if (this.socket !== socket) {
        throw new Error("Connection changed during ping");
      }

      this._lastPing = result;

      this.consecutivePingFailures = 0;

      console.log("XMPP Pong:", {
        to: result.to,
        latency: `${result.latency} ms`,
      });

      this.onPong?.(result);

      return result;
    } finally {
      if (this.pingInFlight === request) {
        this.pingInFlight = null;
      }
    }
  }

  private getPingInterval(): number {
    if (this._clientState === "inactive") {
      return this.options.inactivePingInterval ?? 300000;
    }

    return this.options.pingInterval ?? 60000;
  }

  private clearPingTimer(): void {
    if (this.pingTimer !== null) {
      clearTimeout(this.pingTimer);

      this.pingTimer = null;
    }
  }

  private startAutoPing(): void {
    this.stopAutoPing();

    if (this.options.autoPing === false) return;

    this.lastIncomingAt = performance.now();

    this.consecutivePingFailures = 0;

    this.scheduleNextPing();

    console.log("Automatic XMPP Ping started:", {
      interval: this.getPingInterval(),
      timeout: this.options.pingTimeout ?? 10000,
    });
  }

  private stopAutoPing(): void {
    this.clearPingTimer();

    this.pingGeneration += 1;

    this.pingInFlight = null;

    this.consecutivePingFailures = 0;
  }

  private scheduleNextPing(delay?: number): void {
    this.clearPingTimer();

    if (this.options.autoPing === false) return;

    if (!this.isOnline) return;

    const generation = this.pingGeneration;

    const interval = delay ?? this.getPingInterval();

    this.pingTimer = setTimeout(() => {
      this.pingTimer = null;

      if (generation !== this.pingGeneration) {
        return;
      }

      void this.runAutoPing();
    }, interval);
  }

  private async runAutoPing(): Promise<void> {
    const socket = this.socket;

    const generation = this.pingGeneration;

    if (!socket || !this.isOnline || socket.readyState !== WebSocket.OPEN) {
      return;
    }

    const interval = this.getPingInterval();

    const idleFor = performance.now() - this.lastIncomingAt;

    // Recent incoming traffic already confirms
    // that the connection is alive.
    if (this.consecutivePingFailures === 0 && idleFor < interval) {
      this.scheduleNextPing(Math.max(1000, interval - idleFor));

      return;
    }

    const activityBeforePing = this.lastIncomingAt;

    let nextDelay: number | undefined;

    try {
      console.log("Sending automatic XMPP ping");

      await this.pingServer();
    } catch (error) {
      if (this.socket !== socket || generation !== this.pingGeneration || this.manualDisconnect) {
        return;
      }

      if (error instanceof IQTimeoutError) {
        // The server may acknowledge the IQ through SM
        // without returning a pong. Incoming traffic
        // still demonstrates transport activity.
        if (this.lastIncomingAt > activityBeforePing) {
          console.warn("Ping timed out, but incoming traffic was received");

          this.consecutivePingFailures = 0;

          return;
        }

        this.consecutivePingFailures += 1;

        console.warn("XMPP Ping timeout:", {
          failures: this.consecutivePingFailures,
        });

        this.onPingTimeout?.(this.consecutivePingFailures);

        const maximum = this.options.maxPingFailures ?? 2;

        if (this.consecutivePingFailures >= maximum) {
          console.warn("Closing unresponsive XMPP connection");

          if (socket.readyState === WebSocket.OPEN) {
            socket.close(4004, "XMPP Ping timeout");
          }

          return;
        }

        // Retry sooner after a timeout.
        nextDelay = 5000;
      } else {
        // IQ error responses do not automatically
        // indicate transport failure.
        console.warn("XMPP Ping failed:", error);
      }
    } finally {
      if (this.socket === socket && generation === this.pingGeneration && this.isOnline && socket.readyState === WebSocket.OPEN) {
        this.scheduleNextPing(nextDelay);
      }
    }
  }

  public isBlocked(jid: string): boolean {
    const bareJid = jid.split("/")[0];

    const domain = bareJid.includes("@") ? bareJid.split("@")[1] : bareJid;

    return this._blockedJids.has(jid) || this._blockedJids.has(bareJid) || this._blockedJids.has(domain);
  }

  private updateBlocklist(blockedJids: ReadonlySet<string>): void {
    this._blockedJids = new Set(blockedJids);

    this.blocklistVersion += 1;

    this.onBlocklistChange?.(new Set(this._blockedJids));
  }

  public async loadBlocklist(): Promise<ReadonlySet<string>> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("Client is offline");
    }

    const myBareJid = jid.split("/")[0];

    const version = this.blocklistVersion;

    const result = await getBlocklist(iq, myBareJid);

    if (this.iq !== iq) {
      throw new Error("Connection changed");
    }

    // A newer push arrived while loading.
    // Fetch an authoritative snapshot again.
    if (version !== this.blocklistVersion) {
      return this.loadBlocklist();
    }

    this._blocklistLoaded = true;

    this.updateBlocklist(result);

    console.log("Blocklist loaded:", {
      count: result.size,
    });

    return this.blockedJids;
  }

  public async block(target: string | string[]): Promise<void> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("Client is offline");
    }

    const jids = Array.isArray(target) ? target : [target];

    await blockUsers(iq, jid.split("/")[0], jids);

    if (this.iq !== iq) return;

    await this.loadBlocklist();

    console.log("Block command successful");
  }

  public async unblock(target: string | string[]): Promise<void> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("Client is offline");
    }

    const jids = Array.isArray(target) ? target : [target];

    await unblockUsers(iq, jid.split("/")[0], jids);

    if (this.iq !== iq) return;

    await this.loadBlocklist();

    console.log("Unblock command successful");
  }

  public async unblockAll(): Promise<void> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("Client is offline");
    }

    await unblockAllUsers(iq, jid.split("/")[0]);

    if (this.iq !== iq) return;

    await this.loadBlocklist();

    console.log("All users unblocked");
  }

  private assertNotBlocked(jid: string): void {
    if (this.isBlocked(jid)) {
      throw new Error(`Communication with ${jid} is blocked`);
    }
  }

  public get roster(): RosterItem[] {
    return Array.from(this._roster.values()).sort((a, b) => (a.name || a.jid).localeCompare(b.name || b.jid));
  }

  public get rosterLoaded(): boolean {
    return this._rosterLoaded;
  }

  public getContact(jid: string): RosterItem | undefined {
    return this._roster.get(jid.split("/")[0]);
  }

  public hasContact(jid: string): boolean {
    return this._roster.has(jid.split("/")[0]);
  }

  public async loadRoster(): Promise<RosterItem[]> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid) {
      throw new Error("XMPP session is unavailable");
    }

    const requestId = ++this.rosterRequestId;

    const contacts = await requestRoster(iq, jid);

    if (this.iq !== iq || this._jid !== jid || requestId !== this.rosterRequestId) {
      return this.roster;
    }

    this._roster = new Map(contacts.map((contact) => [contact.jid, contact]));

    this._rosterLoaded = true;

    this.onRosterChange?.(this.roster);

    console.log("Roster loaded:", {
      count: this._roster.size,
    });

    return this.roster;
  }

  public async saveContact(options: SaveRosterItemOptions): Promise<void> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("XMPP is offline");
    }

    await saveRosterItem(iq, jid, options);

    console.log("Contact saved:", options.jid);
  }

  public async removeContact(contactJid: string): Promise<void> {
    const iq = this.iq;
    const jid = this._jid;

    if (!iq || !jid || !this.isOnline) {
      throw new Error("XMPP is offline");
    }

    const bareJid = contactJid.split("/")[0];

    if (!this._roster.has(bareJid)) {
      throw new Error("Contact does not exist");
    }

    await removeRosterItem(iq, jid, bareJid);

    console.log("Contact removed:", bareJid);
  }
}
