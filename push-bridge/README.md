# Taengmo Web Push MVP

Next.js registers a browser through an authenticated XMPP IQ sent to push.localhost. The external component returns a random device node. The client enables that node with XEP-0357 on ejabberd. When ejabberd publishes a notification, the bridge sends an encrypted generic alert via the browser's push service. No public HTTP registration endpoint is required.

## Local setup

Use Node 24 or newer and Docker Compose. Start your existing taengmo-ejabberd container first. From the repository root run the following, replacing the email with a real contact for the push provider.

```sh
cd push-bridge
npm ci
npm test
npm run setup -- your-contact@example.com
node configure-push.mjs
```

The setup command creates a private .env once and prints a listener with a generated password. Keep it private. Run `node configure-push.mjs --rotate` to replace an exposed password, then `docker compose up -d --build --force-recreate`. Back up .env securely. Losing the VAPID key requires browsers to resubscribe.

For taengmo-ejabberd the installer reads the running container configuration and the local .env. It backs up the live YAML in the Docker volume, installs the loopback listener, updates mod_push and reloads the configuration. It attempts to restore the backup if reload fails. The installer refuses conflicting settings. Do not copy the live config or backup into Git. The server repository example is not mounted by Compose. Editing that file alone will not change the live server.

**After the installer succeeds, skip steps 1–2 and the reload command. Start with docker compose up -d --build.**

### Manual alternative

1. Back up your running container's ejabberd.yml. Configure ejabberd_service with the password from .env for push.localhost. Port 5347 must be free in the container. Keep the listener on 127.0.0.1. The bridge shares the ejabberd container's network namespace.
2. Under the existing modules section, add or update the following entry. Use ejabberd 23.10 or newer for notify_on.

```yaml
  mod_push:
    notify_on: messages
    include_sender: false
    include_body: "New message"
```

3. Reload and start the bridge from the push-bridge directory.

```sh
docker exec taengmo-ejabberd ejabberdctl reload_config
docker compose up -d --build
docker compose logs --tail=30 push
```

Look for “Push bridge online at push.localhost”. Check ejabberd logs if the connection fails. If your listener change requires a restart, restart ejabberd before starting the bridge. After recreating ejabberd, recreate the bridge with docker compose up -d --force-recreate. Keep changes in the persistent server configuration. Edits inside a container can disappear upon recreation.

4. Start Next.js as usual from the repository root. Use Chrome on http://localhost:3000 (or a secure HTTPS origin). Allow browser and macOS notifications. Enable push as Alice and click **Send test push**. Allow ten seconds between tests. This checks the bridge independently of offline XMPP routing.
5. Close all Alice tabs and other Alice sessions. Keep the browser running. From a different browser or profile send a direct text message from Bob. Allow for stream resumption and server delivery delays. Click the alert to open or focus the app. Sign in to view history. Reconnect as Alice, disable push and repeat to verify opt-out.

## Scope and limitations

- This is browser Web Push. Native Flutter, mobile wake-ups and reliable offline group alerts are outside this MVP. Room notification preferences apply to the existing live client. Background delivery depends on what ejabberd publishes and on the browser, network and OS. Alerts expire after five minutes and may coalesce.
- One account per browser profile and origin. Disconnect leaves push enabled. Disable before switching accounts. The browser stores the bare account and node. The private SQLite volume holds account identifiers, endpoints and subscription keys. Protect access and backups. The service worker only shows generic text.
- The bridge accepts modern Chrome FCM, Firefox, Apple Web Push and Windows push endpoints. Unknown providers are rejected. A 404 or 410 response removes the device from the bridge. Re-enable to renew. Use the same browser origin every time.
- Confirm the server advertises urn:xmpp:push:0 for your account if enabling fails. Check port, component domain and shared password. Do not publish port 5347 externally. For a different XMPP domain set XMPP_DOMAIN before copying the listener and use a matching push subdomain.
- A live bridge and internet access to the browser vendor are required. This single-process development setup has no durable delivery retry queue. Do not commit .env, database files or debug traces with subscription data.
