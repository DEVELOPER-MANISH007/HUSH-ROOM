# hush

Private, temporary rooms for two people. hush is a React + TypeScript web client backed by Cloudflare Workers and Durable Objects. Room invitations are high-entropy URLs; there is no room-code entry flow. Chat is relayed live through a WebSocket and retained only in the active room's temporary Durable Object storage. Video and audio use WebRTC peer connections.

## Local development

Requirements: Node.js 20+ and npm.

```sh
npm install
npm run dev
```

`npm run dev` builds the client and starts the complete app in Wrangler's local Cloudflare runtime at `http://localhost:8787`. `npm run dev:vite` is available for UI-only iteration; it does not provide the Worker APIs.

To start the Worker manually after building:

```sh
npm run build
npx wrangler dev
```

Open the URL printed by Wrangler. Local Durable Object state is under `.wrangler/` and can be removed when stopping local development.

## Configuration

`wrangler.toml` contains non-secret settings:

| Setting | Purpose | Default |
| --- | --- | --- |
| `ROOM_TTL_SECONDS` | Room lifetime, clamped to 5 minutes–24 hours | `3600` |
| `TURN_URLS` | Comma-separated TURN URLs returned only for active rooms | Empty (public STUN fallback only) |
| `MAX_ATTACHMENT_SIZE_MB` | Maximum accepted file size, capped at 25 MB | `25` |

Optional TURN relay credentials are secrets, never shipped in the client bundle:

```sh
npx wrangler secret put TURN_SHARED_SECRET
```

The Worker issues HMAC-SHA1 REST credentials from `TURN_SHARED_SECRET` that expire with the room (capped at 24 hours); the secret never reaches the browser. Set `TURN_URLS` to your provider's TURN endpoints. Without a TURN provider, peers use public STUN fallback. Direct peer calls may reveal network addresses to the other peer; TURN relay can hide peer IP addresses from one another.

## Deploy

1. Authenticate with `npx wrangler login`.
2. Review the Worker name, compatibility date, and Durable Object SQLite migration in `wrangler.toml`.
3. Set `ROOM_TTL_SECONDS` and your provider's `TURN_URLS` in `wrangler.toml`; run `npx wrangler secret put TURN_SHARED_SECRET` for TURN relay support.
4. Configure a custom domain, SSL/TLS mode **Full (strict)**, and **Always Use HTTPS**. The Worker also redirects public HTTP requests to HTTPS; local loopback remains HTTP for development.
5. Review Cloudflare Workers logs/Logpush settings. Do not capture request paths containing invitation tokens, WebSocket payloads, or request bodies; keep operational logs access controlled and short lived.
6. Deploy with `npm run deploy`.

The Worker serves the built SPA and handles `/api/rooms` endpoints on the same origin. Configure a custom domain through Cloudflare after deployment if desired.

## Identity and moderation

- Creating and joining asks for a display name (1–24 visible characters). The Worker sanitizes names and adds a numeric suffix when the guest chooses the owner's name.
- The Worker issues a random, room-scoped HttpOnly/SameSite cookie that preserves identity across refreshes without browser storage. Owner authorization is based on the server-side Durable Object participant record, never a client role flag.
- Only the owner can end the room, remove the guest, or mute chat/microphone transmission. A removed guest credential is revoked, and the single invitee slot is not reassigned. Chat-muted users can read, but the server rejects their messages, edits, forwards, and reactions.
- Microphone moderation removes the guest's audio track from its WebRTC sender and blocks local unmute while the policy is active. It cannot switch off another device's physical microphone; the muted participant may still see a local capture indicator.

## Privacy and lifecycle

- A room URL contains 256 bits of cryptographic random entropy and is the only invitation mechanism. The server validates every room request.
- A room permits at most two participants. Transcript messages and references are held in room-scoped temporary Durable Object storage so reconnects survive isolate eviction. Small attachments remain inline; larger uploads use bounded binary requests and room-scoped 48 KiB chunks under `attachment:<id>:chunk:<n>`, with metadata under `attachment:<id>:meta`. Messages keep only the opaque file ID and metadata. Downloads require a participant cookie and return private no-store responses; they never use public file URLs. The Worker limits room attachment storage to twice the configured per-file limit.
- The Durable Object also stores owner/participant authorization and moderation records as temporary room keys. Orphan uploads are removed by the room alarm after 60 seconds. Room termination and expiry close sockets, delete the alarm, and clear all conversation, participant, and attachment keys. There is no permanent chat database or browser chat storage.
- Chat contents are not included in application logs. WebSocket messages have size and rate limits and are JSON-validated.
- The app uses no third-party font requests and sends no referrer when an invite is opened. Static pages include a restrictive content security policy and standard browser security headers.
- Browsers close WebSockets on tab termination. Clients send 10-second heartbeats; the Durable Object closes silent sockets after 30 seconds and starts the same 15-second reconnect grace period used for tab closes.
- The client does not use localStorage, sessionStorage, or IndexedDB for identity or chat data. Its opaque room credential is an HttpOnly cookie scoped to that room's API path.

## Checks

```sh
npm test
npm run test:e2e
npm run lint
npm run build
npm audit
```

The Playwright suite uses installed Chrome with fake camera/microphone devices for local call negotiation; it does not validate physical camera hardware, public-network traversal, or a production TURN provider.

