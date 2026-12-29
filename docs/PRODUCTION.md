# From playground to production

Start by tracing one private message. Then disconnect the browser at different points in its journey. The resulting XML explains why the client keeps several IDs, counters and delivery states.

## 1. Trace a message

1. In [page.tsx](../src/app/page.tsx), find `handleSendMessage`. Compare the options passed to the client with the optimistic UI row. A reply can look correct locally even if the caller forgets to pass `reply` to the serializer.
2. In [message.ts](../src/xmpp/message.ts), inspect the outgoing XML. A reply needs a target ID and a fallback for older clients. A receipt request and a markable flag request different responses. Test a quote containing an emoji so the fallback boundary crosses a surrogate pair.
3. In [stream-management.ts](../src/xmpp/stream-management.ts), follow the outgoing queue. Suppose the last ACK was 10 and stanza 11 was sent just before disconnect. If the server resumes with h=11, remove 11 from the queue. If it resumes with h=10, replay 11 once with its original ID and sequence. If resumption fails, use any valid final handled count before deciding what remains uncertain.
4. On Bob's side, compare a receipt with a displayed marker. A stream ACK means the peer handled a stanza. A receipt means a receiving client reported delivery. A displayed marker reports display through a message. None proves a person read the text.
5. Open Alice on a second device and compare the carbon copy with the original. Reload and compare the forwarded archive result. Both paths should converge in [conversation.ts](../src/xmpp/conversation.ts). Preserve edits, reactions and retractions even if their targets arrive on an older page.

### Keep the identifiers separate

| Value | What it identifies | Common mistake |
| --- | --- | --- |
| Full JID | One bound resource, such as a browser tab | Saving it as the permanent contact address |
| Message id | Sender's stanza in context | Treating a locally generated UI key as a valid marker target |
| origin-id | Sender-assigned identity across copies | Trusting an arbitrary sender to identify another user's message |
| stanza-id and by | ID assigned by a particular entity | Trusting a room ID without checking the assigning room |
| MAM result id | Row in one archive | Sorting opaque IDs numerically or passing a personal cursor to a room |
| MAM queryid and IQ id | Streamed results and final IQ response respectively | Mixing simultaneous history requests |
| SM h | Cumulative handled stanza count in one direction | Treating it as a message ID or delivery receipt |

## 2. Read the code alongside the standards

File names below refer to [src/xmpp](../src/xmpp) unless a component is named. Start with the linked sections that explain the behavior you are implementing. Check each advertised namespace against [namespaces.ts](../src/xmpp/namespaces.ts). An advertised server feature does not establish support on every contact's device.

### Transport and recovery

- [connection.ts](../src/xmpp/connection.ts), authentication.ts and iq.ts — [RFC 7395 §3](https://www.rfc-editor.org/rfc/rfc7395#section-3) covers WebSocket framing. Follow stream restart after SASL, resource binding and IQ routing in [RFC 6120](https://www.rfc-editor.org/rfc/rfc6120). Read [SASL PLAIN](https://www.rfc-editor.org/rfc/rfc4616) and [TLS for XMPP](https://www.rfc-editor.org/rfc/rfc7590) before selecting authentication.
- discovery.ts and index.ts — compare the exported API with [XEP-0030]. Query the domain for services, then ask each service for its identity, features and limits.
- stream-management.ts and recovery.ts — [XEP-0198] covers ACKs, resumption and failed resumption. Preserve the previous session across failed transport attempts. On explicit logout cancel timers and forget it. A fresh bind needs new presence and setup. A successful resume retains the resource.
- ping.ts, client-state.ts and chat-state.ts — distinguish server reachability [XEP-0199], app visibility [XEP-0352] and typing [XEP-0085]. A background tab can still receive messages and its timers can run late.

### Conversations and storage

- [mam.ts](../src/xmpp/mam.ts), carbons.ts and conversation.ts — [XEP-0313], [XEP-0059], [XEP-0280], [XEP-0297] and [XEP-0359]. An empty before element asks for the last page. Use its first archive ID to fetch older rows. A missing result on one page does not establish that a send failed. A manual retry can create a second archive row.
- receipts.ts and markers.ts — [XEP-0184] and [XEP-0333]. Test the selected conversation, document visibility, actual message visibility and blocking before sending a marker. Loading history alone should never mark everything read.
- reply.ts, correction.ts, reactions.ts and retraction.ts — [XEP-0461], [XEP-0428], [XEP-0308], [XEP-0444] and [XEP-0424]. Apply each sender's complete reaction set, including an empty set. Check authorship before applying corrections. Retraction cannot recall a screenshot, notification or downloaded file.
- [page.tsx](../src/app/page.tsx) and MessageSearch — follow scanGap and commitGap. First login seeds a baseline. Later logins replay newer archive events and commit cursor and unread changes together. If the cursor was retracted, timestamp fallback can miss rows with equal timestamps. Test overlapping pages and deduplicate by ID. Search results are limited to loaded or fetched pages.
- upload.ts, FileUpload and MessageAttachment — [XEP-0363] allocates the slot. Upload bytes via HTTP PUT, then share the GET URL using [XEP-0066]. A successful slot IQ says nothing about TLS, browser CORS or PUT success.

### Contacts, profiles and rooms

- roster.ts, subscriptions.ts and presence.ts — [RFC 6121 §§2–4](https://www.rfc-editor.org/rfc/rfc6121#section-2). A roster entry and permission to see presence are separate. Track availability by resource. Closing one tab must leave other resources online. Read [RFC 7622](https://www.rfc-editor.org/rfc/rfc7622) before replacing the playground's simple JID splitting with validated address handling.
- blocking.ts — [XEP-0191] and legacy [XEP-0016]. Synchronize pushes across resources and check the blocklist before sending automatic signals.
- avatar.ts, vcard.ts and bookmarks.ts — [XEP-0084], [XEP-0054], [XEP-0402], [XEP-0163] and [XEP-0060]. Test removal, multi-device updates and visibility from an unrelated account before publishing personal data.
- [muc.ts](../src/xmpp/muc.ts), rooms.ts, room-config.ts, RoomBrowser and RoomSettingsPanel — [XEP-0045] and [XEP-0004]. Status 110 identifies self-presence and 201 signals room creation. A stale bookmark can recreate a room with different privacy settings. Require confirmation and inspect the server's configuration form.
- room-moderation.ts and room-history.ts — [XEP-0045] and [XEP-0425]. A moderator role belongs to an occupant. A member affiliation belongs to an account. A reused nickname cannot establish authorship. Verify server enforcement with an unauthorized account.
- room-tools.ts, GroupChat and RoomMessages — compare room-local drafts and unread state with the direct chat IndexedDB path. Decide which state should follow users across devices. A browser storage write alone cannot do that.

### Web Push

Follow [PushPanel](../src/components/PushPanel.tsx) → [push.ts](../src/xmpp/push.ts) → [bridge.mjs](../push-bridge/bridge.mjs) → [server.mjs](../push-bridge/server.mjs) → [service worker](../public/taengmo-push.js). Registration uses a Taengmo-specific IQ. [XEP-0357] enables or disables the registered node on ejabberd. Another client must implement registration or use its own compatible push service.

Read the [setup guide](../push-bridge/README.md), [Push API](https://developer.mozilla.org/en-US/docs/Web/API/Push_API) and [Web Push protocol](https://www.rfc-editor.org/rfc/rfc8030). A test alert exercises browser delivery. Separately close the tab and send an actual message from Bob to verify ejabberd triggers the bridge. Fetch missed content from MAM after reconnecting. Treat push as a hint that can be delayed, duplicated or lost.

## 3. Before deploying

### First, isolate credentials and environments

- [ ] Treat credentials previously committed in commands.txt and the [ejabberd repository](https://github.com/Richard-Van-Intania/taengmo-ejabberd) as exposed. Rotate any real passwords and component secrets, replace exposed TLS private keys and reissue affected certificates. Review access logs. Removing a file from the latest commit leaves older revisions accessible. Follow [GitHub's cleanup procedure](https://docs.github.com/en/authentication/keeping-your-account-and-data-secure/removing-sensitive-data-from-a-repository) after rotation. Keep development and production secrets separate.
- [ ] Compare the running ejabberd configuration with the checked-in YAML. The Compose configuration volume can retain a different file. Check listener paths, certificates, upload CORS and enabled modules against the [ejabberd configuration reference](https://docs.ejabberd.im/admin/configuration/). Pin the tested image version. Restrict registration, administration, component access and API commands to their intended callers.
- [ ] Replace localhost in connection, discovery, upload checks and Next image configuration. Configure XMPP domain, browser origin, WSS endpoint and allowed file hosts separately. Keep certificate verification enabled. Do not broadly allow private image destinations.
- [ ] Remove raw stanza logging, debug buttons, sample accounts and backup snapshots from release artifacts. Log event types and elapsed times without credentials, device endpoints, message bodies or file URLs. WSS protects transport. The server can still read ordinary archived messages.
- [ ] Enforce file limits, retention and access policy on the server. Test untrusted content and expired links. Deleting a chat message needs a separate file lifecycle policy.

### Then, make recovery and operations repeatable

- [ ] Split page.tsx into account lifetime, conversation state and persistence. Keep socket ownership in one place. Cancel or invalidate old work on account changes. Reject stale responses even when the same socket is used for a different contact.
- [ ] Bound pending IQs, queued messages, history scans and file transfers. Define retry limits, offline retention and a user-visible uncertain state. Test browser storage eviction, simultaneous tabs and logout on a shared device.
- [ ] Define push device ownership, expiry, logout cleanup and permission revocation. Protect the SQLite device database and VAPID key. Before running multiple bridge replicas, design shared device state, bounded retry and deduplication. Test provider throttling and expired subscriptions.
- [ ] Monitor reconnect rate, resume success, ACK timeouts, MAM latency, unread recovery failures and push failures. Back up and restore accounts, rosters, archives, persistent rooms and uploads in a separate environment. Verify access control after restore.

## 4. Release rehearsal

Use Alice in two independent sessions, Bob in a third, and a room with an owner and a regular participant. Repeat after changing ejabberd versions.

| Exercise | Expected result |
| --- | --- |
| Disconnect after send, before ACK, then resume | Same full JID. Replay only the outstanding tail. Check Bob sees one copy. |
| Restart the server so resume is rejected | Fresh bind. Carbons and presence return. Archived sends reconcile before manual retry. |
| Receive while loading older history and switching contacts | No missing messages, cross-contact rows or duplicate unread counts. |
| Read in one tab while the other is hidden | Only visible messages advance read state. Shared unread counts converge. |
| Block Bob, reconnect, then unblock | Blocklist survives reconnect. Typing and read signals stay suppressed while blocked. |
| Edit, react and retract across a page boundary | Reloading older pages never restores the retracted body. |
| Try room moderation as a participant and rejoin after a kick | Server rejects unauthorized operations. A kick and a ban have different rejoin outcomes. |
| Upload on the release origin with an oversized file and a valid file | Oversized file fails cleanly. Valid PUT succeeds and Bob can fetch the shared URL. |
| Close Alice's tab, send from Bob, reopen, then revoke push | Verify a real generic alert, reconcile from history and confirm revoked devices stop receiving alerts. |

Automate parser and state transitions with synthetic XML fixtures. Run the multi-account cases against a disposable ejabberd instance with the release configuration. Save redacted event sequences for regressions.

[XEP-0004]: https://xmpp.org/extensions/xep-0004.html
[XEP-0016]: https://xmpp.org/extensions/xep-0016.html
[XEP-0030]: https://xmpp.org/extensions/xep-0030.html
[XEP-0045]: https://xmpp.org/extensions/xep-0045.html
[XEP-0054]: https://xmpp.org/extensions/xep-0054.html
[XEP-0059]: https://xmpp.org/extensions/xep-0059.html
[XEP-0060]: https://xmpp.org/extensions/xep-0060.html
[XEP-0066]: https://xmpp.org/extensions/xep-0066.html
[XEP-0084]: https://xmpp.org/extensions/xep-0084.html
[XEP-0085]: https://xmpp.org/extensions/xep-0085.html
[XEP-0163]: https://xmpp.org/extensions/xep-0163.html
[XEP-0184]: https://xmpp.org/extensions/xep-0184.html
[XEP-0191]: https://xmpp.org/extensions/xep-0191.html
[XEP-0198]: https://xmpp.org/extensions/xep-0198.html
[XEP-0199]: https://xmpp.org/extensions/xep-0199.html
[XEP-0280]: https://xmpp.org/extensions/xep-0280.html
[XEP-0297]: https://xmpp.org/extensions/xep-0297.html
[XEP-0308]: https://xmpp.org/extensions/xep-0308.html
[XEP-0313]: https://xmpp.org/extensions/xep-0313.html
[XEP-0333]: https://xmpp.org/extensions/xep-0333.html
[XEP-0352]: https://xmpp.org/extensions/xep-0352.html
[XEP-0357]: https://xmpp.org/extensions/xep-0357.html
[XEP-0359]: https://xmpp.org/extensions/xep-0359.html
[XEP-0363]: https://xmpp.org/extensions/xep-0363.html
[XEP-0402]: https://xmpp.org/extensions/xep-0402.html
[XEP-0424]: https://xmpp.org/extensions/xep-0424.html
[XEP-0425]: https://xmpp.org/extensions/xep-0425.html
[XEP-0428]: https://xmpp.org/extensions/xep-0428.html
[XEP-0444]: https://xmpp.org/extensions/xep-0444.html
[XEP-0461]: https://xmpp.org/extensions/xep-0461.html
