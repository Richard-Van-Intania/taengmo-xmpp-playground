# Taengmo XMPP Playground

A Next.js client for learning how chat works over an ejabberd WebSocket. Start with two test accounts and follow one message from the composer to the archive.

**Building a production client?** Read the [production guide](docs/PRODUCTION.md) for a source map, RFC and XEP references, deployment risks and a test plan. This playground logs private message XML and includes deliberate connection failure controls. Use disposable data.

## Run locally

1. Start a local [ejabberd instance](https://github.com/Richard-Van-Intania/taengmo-ejabberd) with fresh credentials and a trusted development certificate for localhost. Create two local accounts. Avoid reusing example keys or passwords.
2. Verify the running TLS listener maps `/websocket` to `ejabberd_http_ws` on port 5443. The client expects `wss://localhost:5443/websocket` and the XMPP domain `localhost`.
3. From this repository's root, with Node 24 and npm installed, run the following.

```sh
npm ci
npm run dev
```

Open [localhost:3000](http://localhost:3000) in two browser profiles. Connect Alice to Bob and Bob to Alice. Send a message, open Bob's conversation, then reload Alice's page and reconnect. Check that the message appears once. In DevTools, inspect Network → WS → Messages to compare the live and archived XML. Keep authentication frames private.

[Web Push setup](push-bridge/README.md) is optional. Ordinary chat works without the bridge.

## Where to start

- [Page](src/app/page.tsx) wires the UI to one client per login.
- [Connection](src/xmpp/connection.ts) handles stream negotiation, routing and reconnects.
- [Protocol modules](src/xmpp) build and parse XML. [Components](src/components) present the resulting state.
- [Production guide](docs/PRODUCTION.md) explains which decisions to revisit before shipping.

## Checks

```sh
npx next typegen
npx tsc --noEmit
npm run lint
npm run build
(cd push-bridge && npm ci && npm test)
```

The bridge tests exercise the component in isolation. Use a running server and two browsers for delivery, recovery and notification tests.
