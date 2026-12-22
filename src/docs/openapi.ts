/**
 * Public OpenAPI 3.1 description of the WapiX customer API.
 *
 * Scope: customer-facing routes only. Admin routes (/api/admin/*) are
 * deliberately excluded from this public spec. There is no GET webhook
 * endpoint, so none is documented here.
 */

type JsonSchema = Record<string, unknown>;

const ref = (name: string): JsonSchema => ({ $ref: `#/components/schemas/${name}` });

const json = (schema: JsonSchema) => ({
  content: { 'application/json': { schema } },
});

const ok = (description: string, schema: JsonSchema) => ({ description, ...json(schema) });

/** Error response using the API's actual error shape. */
const err = (description: string) => ok(description, ref('Error'));

const body = (schema: JsonSchema, required = true) => ({
  required,
  content: { 'application/json': { schema } },
});

/** Either credential works: API key (server-to-server) or dashboard JWT. */
const eitherAuth = [{ ApiKeyAuth: [] }, { BearerAuth: [] }];
/** Dashboard JWT only (API keys are rejected on these routes). */
const jwtOnly = [{ BearerAuth: [] }];

const unauthorized = err('Missing or invalid credentials.');
const tooMany = err('Rate limit exceeded. See "Rate limits" in the API description.');
const badRequest = err('Validation failed.');

export const openApiSpec: Record<string, unknown> = {
  openapi: '3.1.0',
  info: {
    title: 'WapiX WhatsApp Gateway API',
    version: '0.3.0',
    description: [
      'Send WhatsApp messages from your own connected WhatsApp number via a simple HTTP API.',
      '',
      '## Honest limitations — read first',
      '',
      '- **Opt-in only.** Every send must include `recipientOptIn: true`, meaning the recipient has',
      '  agreed to receive messages from you. Do not use this API for cold outreach or bulk',
      '  unsolicited ("spam") messaging.',
      '- **No anti-ban guarantee.** Rate-limiting / anti-ban middleware reduces risk, but nobody can',
      '  promise 100% protection. WhatsApp may still restrict or ban a number that sends unwanted',
      '  messages or behaves like a bot.',
      '- **Unofficial connection.** Your number is linked as a WhatsApp companion ("linked device")',
      '  session, not through the official WhatsApp Business Platform. WhatsApp may change or',
      '  block unofficial clients at any time; delivery is not guaranteed.',
      '',
      '## Quick start',
      '',
      '1. `POST /api/auth/register`, then create an API key with `POST /api/api-keys` (JWT only).',
      '   The full key is shown once — store it server-side, never in a browser or mobile app.',
      '2. Connect WhatsApp: `POST /api/sessions/connect` and scan the QR from',
      '   `GET /api/sessions/status`, **or** use a pairing code:',
      '   `POST /api/sessions/pairing-code`, then on the phone open',
      '   **WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead**',
      '   and enter the code.',
      '3. Send with `POST /api/send-message` using the `x-api-key` header.',
      '',
      '## Multiple WhatsApp sessions (numbers)',
      '',
      'One account can connect several WhatsApp numbers ("sessions"), up to its plan limit',
      '(`max_sessions`: Free 1, Basic 5, Pro 25, Custom = as agreed). Every account has one',
      '**default session**; the legacy endpoints (`/api/sessions/connect`, `/pairing-code`,',
      '`/restart`, `/status`, `/disconnect`) and sends without a session selector use it, so',
      'single-number integrations keep working unchanged.',
      '',
      'Platform example — one session per end user:',
      '',
      '```http',
      'POST /api/sessions            { "name": "User 123", "externalId": "user_123" }  -> 201 { session }',
      'POST /api/sessions/{id}/pairing-code  { "phone": "919999999999" }               -> { code, sessionId }',
      'POST /api/send-message        { "to": "918888888888", "text": "hi",',
      '                                "recipientOptIn": true, "externalId": "user_123" } -> 202 { messageId, sessionId }',
      '```',
      '',
      '`externalId` is your own id for the session (unique per account, 409 on duplicate);',
      'sends accept `sessionId` and/or `externalId` (both together must name the same session).',
      'Deleting the default session promotes the oldest remaining session to default; deleting',
      'the only session recreates a fresh empty default. Incoming-message webhooks include',
      '`sessionId`, `externalId` and `sessionPhone` so you can route replies to the right user.',
      '',
      '## Plans & limits',
      '',
      'Plans cap both monthly messages and connected sessions (`GET /api/plans`, `GET /api/usage`).',
      'The **Custom** plan is contact-sales (`is_custom: true`, `price_inr: 0` is a sentinel —',
      'display "Custom", not ₹0); its effective limits are agreed per account and are what',
      '`GET /api/usage` reports (`monthlyLimit`, `maxSessions`, `sessions: {used, limit}`).',
      '',
      '## Authentication',
      '',
      '- `x-api-key: <key>` — for server-to-server calls (send, messages, sessions, usage).',
      '- `Authorization: Bearer <JWT>` — dashboard token from register/login. Required for API-key',
      '  management and webhook settings; also accepted wherever an API key is.',
      '',
      '## Rate limits',
      '',
      '- All `/api/*` routes: **120 requests/minute** per IP + API key (600/minute per IP',
      '  total across keys; 429 when exceeded).',
      '- Credential routes (`POST /api/auth/register`, `POST /api/auth/login`):',
      '  **10 requests/minute** per IP + email (50/minute per IP total).',
      '- Pairing codes: **1 per 30 seconds, 5 per hour** per session (50/hour per account).',
      '- Sends are also capped by your plan\'s monthly message limit (429 when exhausted) and by',
      '  WhatsApp-safe sending pace limits on the connected number.',
      '',
      '## Idempotency',
      '',
      '`POST /api/send-message` accepts an optional `Idempotency-Key` header (8–128 chars,',
      '`[A-Za-z0-9_-]`). Replaying the same key with the same payload returns the original',
      'message (200, `idempotentReplay: true`) instead of sending twice. Reusing the key with a',
      'different payload is a 409 conflict. Use one key per logical message (e.g. your order id).',
      '',
      '## Webhooks',
      '',
      'Set a webhook with `PUT /api/tenant/webhook` (JWT only; there is no GET endpoint — the',
      'current URL is visible as `tenant.webhook_url` in `GET /api/auth/me`). Events are',
      'POSTed to your URL as JSON with the same envelope `{ tenantId, event, data, sentAt }`:',
      '',
      '- `message.received` — incoming WhatsApp message (button/list taps in `data.buttonReply` / `data.listReply`)',
      '- `opt_out` / `opt_in` — a number sent STOP/UNSUBSCRIBE or START/JOIN (state changes only)',
      '- `message.status` — your sent message was `delivered` or `read` (direct chats)',
      '- `session.status` — a number went `connected` / `disconnected` / `logged_out` (transitions only)',
      '',
      'Example:',
      '',
      '```json',
      '{ "tenantId": "...", "event": "message.received",',
      '  "data": { "from": "919999999999@s.whatsapp.net", "messageId": "...", "text": "hi",',
      '            "sessionId": "...", "externalId": "user_123", "sessionPhone": "917777777777" },',
      '  "sentAt": "2026-12-21T00:00:00.000Z" }',
      '```',
      '',
      'Headers: `x-gateway-event`, `x-gateway-delivery` (unique delivery id), and',
      '`x-gateway-signature: sha256=<hex HMAC-SHA256 of the raw request body, keyed with your',
      'webhook secret>`. Verify the signature against the **raw** body before trusting a delivery,',
      'and reject deliveries whose `sentAt` is stale (replay protection).',
      'Deliveries retry up to 3 attempts on network errors, 408, 429 and 5xx; other 4xx responses',
      'are final. Redirects are refused. In production the URL must be public HTTPS (private /',
      'loopback / link-local targets are blocked).',
      '',
      '## Errors',
      '',
      'Errors are JSON: `{ "error": "message", "details": { ... }, "requestId": "..." }`',
      '(`details` and `requestId` may be absent; unknown routes return `{ "error": "Not found" }`).',
    ].join('\n'),
  },
  servers: [
    { url: 'https://wapix-gateway.onrender.com', description: 'Production' },
    { url: 'http://localhost:3000', description: 'Local development' },
  ],
  tags: [
    { name: 'Auth', description: 'Register, log in, current account.' },
    { name: 'Plans & usage', description: 'Public plans and your monthly usage.' },
    { name: 'API keys', description: 'Manage server-to-server API keys (JWT only).' },
    { name: 'Sessions', description: 'Connect/disconnect WhatsApp numbers (sessions) via QR or pairing code. Legacy endpoints use the default session.' },
    { name: 'Messages', description: 'Send messages and inspect delivery status.' },
    { name: 'Webhooks', description: 'Configure the incoming-message webhook (JWT only).' },
  ],
  paths: {
    '/api/auth/register': {
      post: {
        tags: ['Auth'],
        summary: 'Register a new account',
        security: [],
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 8, maxLength: 128 },
            businessName: { type: 'string', minLength: 1, maxLength: 120, default: 'My Business', description: 'Defaults to "My Business" if omitted.' },
          },
        }),
        responses: {
          201: ok('Account created; use `token` as the Bearer JWT.', ref('AuthResponse')),
          400: badRequest,
          409: err('An account with this email already exists.'),
          429: tooMany,
        },
      },
    },
    '/api/auth/login': {
      post: {
        tags: ['Auth'],
        summary: 'Log in',
        security: [],
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['email', 'password'],
          properties: {
            email: { type: 'string', format: 'email' },
            password: { type: 'string', minLength: 1, maxLength: 128 },
          },
        }),
        responses: {
          200: ok('Logged in; use `token` as the Bearer JWT.', ref('LoginResponse')),
          400: badRequest,
          401: err('Invalid email or password.'),
          429: tooMany,
        },
      },
    },
    '/api/auth/me': {
      get: {
        tags: ['Auth'],
        summary: 'Current user and tenant',
        security: jwtOnly,
        responses: {
          200: ok('Current account.', {
            type: 'object',
            required: ['user', 'tenant'],
            properties: { user: ref('UserWithCreatedAt'), tenant: ref('TenantDetail') },
          }),
          401: unauthorized,
          404: err('Account not found.'),
          429: tooMany,
        },
      },
    },
    '/api/plans': {
      get: {
        tags: ['Plans & usage'],
        summary: 'List plans (public)',
        security: [],
        responses: {
          200: ok('Available plans: Free 100 msgs/1 session/₹0, Basic 5,000/5/₹499, Pro 50,000/25/₹1,999 per month, Custom (contact sales, is_custom=true, price_inr 0 sentinel).', {
            type: 'object',
            required: ['plans'],
            properties: { plans: { type: 'array', items: ref('Plan') } },
          }),
          429: tooMany,
        },
      },
    },
    '/api/usage': {
      get: {
        tags: ['Plans & usage'],
        summary: 'This month\'s message usage',
        security: eitherAuth,
        responses: {
          200: ok('Usage for the current calendar month (UTC).', ref('Usage')),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/api-keys': {
      post: {
        tags: ['API keys'],
        summary: 'Create an API key (JWT only)',
        description: 'The full `apiKey` is returned **once** — store it securely. Maximum 10 active keys per account.',
        security: jwtOnly,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: 'string', maxLength: 80, default: 'Default' },
          },
        }, false),
        responses: {
          201: ok('Key created.', ref('ApiKeyCreated')),
          400: badRequest,
          401: unauthorized,
          403: err('Account is disabled.'),
          429: err('Rate limit exceeded, or 10 active API keys already exist (revoke one first).'),
        },
      },
      get: {
        tags: ['API keys'],
        summary: 'List API keys (JWT only)',
        description: 'Keys are never shown again — only name, prefix and timestamps.',
        security: jwtOnly,
        responses: {
          200: ok('Your API keys.', {
            type: 'object',
            required: ['apiKeys'],
            properties: { apiKeys: { type: 'array', items: ref('ApiKey') } },
          }),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/api-keys/{id}': {
      delete: {
        tags: ['API keys'],
        summary: 'Revoke an API key (JWT only)',
        security: jwtOnly,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('Key revoked; it stops working immediately.', ref('Ok')),
          401: unauthorized,
          404: err('No such API key on your account.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions': {
      post: {
        tags: ['Sessions'],
        summary: 'Create a WhatsApp session (number slot)',
        description: [
          'Creates an additional session up to your plan\'s `max_sessions` limit (the default',
          'session counts). The session starts disconnected; connect it via',
          '`POST /api/sessions/{id}/connect` (QR) or `/{id}/pairing-code`.',
          '`externalId` is your own unique id for this session (e.g. your end-user id).',
        ].join('\n'),
        security: eitherAuth,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          properties: {
            name: { type: ['string', 'null'], minLength: 1, maxLength: 80, example: 'User 123' },
            externalId: {
              type: ['string', 'null'], minLength: 1, maxLength: 128,
              pattern: '^[A-Za-z0-9._:@+-]+$', example: 'user_123',
            },
          },
        }, false),
        responses: {
          201: ok('Session created.', {
            type: 'object', required: ['session'],
            properties: { session: ref('Session') },
          }),
          400: badRequest,
          401: unauthorized,
          403: err('Account is disabled, or the plan session limit is reached (upgrade to add more numbers).'),
          409: err('A session with this externalId already exists on your account.'),
          429: tooMany,
        },
      },
      get: {
        tags: ['Sessions'],
        summary: 'List your WhatsApp sessions',
        description: 'All sessions, default first, with session usage against your plan limit.',
        security: eitherAuth,
        responses: {
          200: ok('Your sessions.', {
            type: 'object', required: ['sessions', 'usage'],
            properties: {
              sessions: { type: 'array', items: ref('Session') },
              usage: {
                type: 'object', required: ['used', 'limit'],
                properties: {
                  used: { type: 'integer', example: 2 },
                  limit: { type: 'integer', example: 5 },
                },
              },
            },
          }),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/sessions/{id}': {
      get: {
        tags: ['Sessions'],
        summary: 'Get one session',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('The session.', {
            type: 'object', required: ['session'],
            properties: { session: ref('Session') },
          }),
          401: unauthorized,
          404: err('No such session on your account.'),
          429: tooMany,
        },
      },
      delete: {
        tags: ['Sessions'],
        summary: 'Delete a session (logout + remove stored credentials)',
        description: 'Logs the number out and deletes its stored credentials. Deleting the default session promotes the oldest remaining session to default; deleting the only session recreates a fresh empty default.',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('Deleted.', {
            type: 'object', required: ['ok'],
            properties: {
              ok: { type: 'boolean', const: true },
              deletedSessionId: { type: 'string' },
              defaultSessionId: { type: ['string', 'null'] },
            },
          }),
          401: unauthorized,
          404: err('No such session on your account.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/{id}/connect': {
      post: {
        tags: ['Sessions'],
        summary: 'Start connecting one session (QR flow)',
        description: 'Starts (or resumes) this session. Poll `GET /api/sessions/{id}` for the QR code (`qrDataUrl`) to scan, until `status` is `open`. No request body.',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('Session object.', ref('Session')),
          401: unauthorized,
          403: err('Account is disabled, or this session is beyond your plan session limit (downgrade).'),
          404: err('No such session on your account.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/{id}/pairing-code': {
      post: {
        tags: ['Sessions'],
        summary: 'Get a pairing code for one session',
        description: 'Rate limit: 1 per 30 seconds, 5 per hour per session (50/hour per account).',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['phone'],
          properties: {
            phone: { type: 'string', example: '+91 99999 99999' },
          },
        }),
        responses: {
          200: ok('Pairing code; enter it promptly before it expires.', ref('PairingCodeResult')),
          400: err('Invalid phone number (must include country code).'),
          401: unauthorized,
          403: err('Account is disabled, or this session is beyond your plan session limit (downgrade).'),
          404: err('No such session on your account.'),
          409: err('This session is already connected.'),
          429: err('Pairing-code rate limit exceeded.'),
          503: err('WhatsApp session was not ready in time; retry shortly.'),
        },
      },
    },
    '/api/sessions/{id}/restart': {
      post: {
        tags: ['Sessions'],
        summary: 'Reconnect one session from its saved credentials',
        description: '409 if no saved session exists for it. No request body.',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('Session object after restart was initiated.', ref('Session')),
          401: unauthorized,
          403: err('Account is disabled, or this session is beyond your plan session limit (downgrade).'),
          404: err('No such session on your account.'),
          409: err('No saved WhatsApp session to restart.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/{id}/disconnect': {
      post: {
        tags: ['Sessions'],
        summary: 'Disconnect one session',
        description: 'With `logout: true` its saved credentials are also deleted, so reconnecting requires a new QR scan or pairing code. Other sessions are unaffected.',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          properties: { logout: { type: 'boolean', default: false } },
        }, false),
        responses: {
          200: ok('Disconnected.', ref('DisconnectResult')),
          401: unauthorized,
          404: err('No such session on your account.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/connect': {
      post: {
        tags: ['Sessions'],
        summary: 'Start connecting WhatsApp (QR flow, default session)',
        description: 'Legacy single-session endpoint: operates on your default session. Starts (or resumes) it; poll `GET /api/sessions/status` for the QR code (`qrDataUrl`) to scan, until `status` is `open`. No request body.',
        security: eitherAuth,
        responses: {
          200: ok('Session status.', ref('SessionStatus')),
          401: unauthorized,
          403: err('Account is disabled, or the default session is beyond your plan session limit.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/pairing-code': {
      post: {
        tags: ['Sessions'],
        summary: 'Get a pairing code (QR alternative, default session)',
        description: [
          'Returns an 8-character code to enter on the phone:',
          '**WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead**.',
          'Rate limit: 1 request per 30 seconds, 5 per hour per session (50/hour per account).',
        ].join('\n'),
        security: eitherAuth,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['phone'],
          properties: {
            phone: {
              type: 'string',
              description: 'Your WhatsApp number in international format with country code (10–15 digits; `+`, spaces and dashes are accepted and stripped).',
              example: '+91 99999 99999',
            },
          },
        }),
        responses: {
          200: ok('Pairing code; enter it promptly before it expires.', ref('PairingCodeResult')),
          400: err('Invalid phone number (must include country code).'),
          401: unauthorized,
          403: err('Account is disabled, or the default session is beyond your plan session limit.'),
          409: err('WhatsApp is already connected for this account.'),
          429: err('Pairing-code rate limit (1/30s, 5/hour) or global rate limit exceeded.'),
          503: err('WhatsApp session was not ready in time; retry shortly.'),
        },
      },
    },
    '/api/sessions/restart': {
      post: {
        tags: ['Sessions'],
        summary: 'Reconnect the default session from saved credentials (no QR/pairing)',
        description: 'Restores the previously paired WhatsApp session from encrypted stored credentials. 409 if no saved session exists (pair again via QR or pairing code). No request body.',
        security: eitherAuth,
        responses: {
          200: ok('Session status after restart was initiated.', ref('SessionStatus')),
          401: unauthorized,
          403: err('Account is disabled, or the default session is beyond your plan session limit.'),
          409: err('No saved WhatsApp session to restart.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/status': {
      get: {
        tags: ['Sessions'],
        summary: 'Default session status (legacy)',
        security: eitherAuth,
        responses: {
          200: ok('Current session status.', ref('SessionStatus')),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/sessions/disconnect': {
      post: {
        tags: ['Sessions'],
        summary: 'Disconnect the default session (legacy)',
        description: 'With `logout: true` the saved session is also deleted, so reconnecting requires a new QR scan or pairing code.',
        security: eitherAuth,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          properties: {
            logout: { type: 'boolean', default: false },
          },
        }, false),
        responses: {
          200: ok('Disconnected.', ref('DisconnectResult')),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/send-message': {
      post: {
        tags: ['Messages'],
        summary: 'Queue a WhatsApp text message',
        description: [
          'Queues a message to a recipient who has **opted in** (`recipientOptIn` must be the',
          'literal `true`). Returns 202 once queued; poll `GET /api/messages/{id}` for the final',
          'status. Sending pace is limited to WhatsApp-safe rates, so `sent` may lag `queued`.',
          'Choose the sending number with `sessionId` and/or `externalId`; omit both to send',
          'from your default session. Optional `imageUrl` sends image + caption; optional',
          '`buttons` adds up to 3 EXPERIMENTAL interactive buttons (url/reply/copy/call;',
          'reply buttons cannot mix with the others — WhatsApp renders one kind only), or',
          '`list` sends a single_select list. Rendering is not guaranteed and ban risk is',
          'higher — test on your own number first. Numbers that reply STOP/UNSUBSCRIBE are',
          'opted out automatically: further sends to them return 403 until they send',
          'START/JOIN or you remove them via DELETE /api/opt-outs/{phone}.',
        ].join('\n'),
        security: eitherAuth,
        parameters: [
          {
            name: 'Idempotency-Key',
            in: 'header',
            required: false,
            description: 'Optional deduplication key (8–128 chars, `[A-Za-z0-9_-]`). Same key + same payload replays the original result; same key + different payload is a 409.',
            schema: { type: 'string', minLength: 8, maxLength: 128, pattern: '^[A-Za-z0-9_-]+$' },
          },
        ],
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['to', 'text', 'recipientOptIn'],
          properties: {
            to: {
              type: 'string',
              description: 'Recipient number in international format with country code (10–15 digits; `+`, spaces and dashes are accepted and stripped).',
              example: '919999999999',
            },
            text: {
              type: 'string', minLength: 1, maxLength: 4096,
              description: 'Message body, or the caption when imageUrl/button is present.',
            },
            imageUrl: {
              type: 'string', maxLength: 2048,
              description: 'Optional image from a public https URL (private/internal hosts are rejected). Sent as image + caption, or as the header image when button is present.',
              example: 'https://example.com/offer.jpg',
            },
            button: {
              type: 'object',
              additionalProperties: false,
              required: ['text', 'url'],
              description: 'EXPERIMENTAL interactive CTA URL button under the text (and optional header image). This is not an official Business API template: WhatsApp may not render it on every phone, and button messages carry higher restriction/ban risk. Test on your own number first; opt-in recipients only.',
              properties: {
                text: { type: 'string', minLength: 1, maxLength: 20, example: 'Open offer' },
                url: { type: 'string', maxLength: 2048, example: 'https://example.com/offer' },
              },
            },
            buttons: {
              type: 'array', minItems: 1, maxItems: 3,
              description: 'EXPERIMENTAL native-flow buttons. type url {text,url https} opens a link; reply {text,id} sends the id back (webhook buttonReply; id STOP opts the number out); copy {text,copyCode}; call {text,phone}. Reply buttons cannot mix with url/copy/call. Not an official Business API template; rendering not guaranteed.',
              items: {
                type: 'object', additionalProperties: false, required: ['type', 'text'],
                properties: {
                  type: { type: 'string', enum: ['url', 'reply', 'copy', 'call'] },
                  text: { type: 'string', minLength: 1, maxLength: 20 },
                  url: { type: 'string', maxLength: 2048, description: 'https URL (type=url)' },
                  id: { type: 'string', maxLength: 64, description: 'Reply id returned in webhook (type=reply)' },
                  copyCode: { type: 'string', maxLength: 128, description: 'Text copied on tap (type=copy)' },
                  phone: { type: 'string', description: 'Number to call, international format (type=call)' },
                },
              },
            },
            list: {
              type: 'object', additionalProperties: false, required: ['buttonText', 'sections'],
              description: 'EXPERIMENTAL single_select list (phone apps only). Mutually exclusive with buttons. Row taps arrive as webhook listReply.',
              properties: {
                buttonText: { type: 'string', minLength: 1, maxLength: 20 },
                sections: {
                  type: 'array', minItems: 1, maxItems: 10,
                  items: {
                    type: 'object', additionalProperties: false, required: ['rows'],
                    properties: {
                      title: { type: 'string', maxLength: 24 },
                      rows: {
                        type: 'array', minItems: 1, maxItems: 10,
                        items: {
                          type: 'object', additionalProperties: false, required: ['id', 'title'],
                          properties: {
                            id: { type: 'string', maxLength: 64 },
                            title: { type: 'string', maxLength: 24 },
                            description: { type: 'string', maxLength: 72 },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
            recipientOptIn: {
              type: 'boolean',
              const: true,
              description: 'Must be exactly `true`: you confirm the recipient opted in to messages from you.',
            },
            stopAutoReply: {
              type: 'boolean',
              default: true,
              description: 'When this recipient later taps Stop or texts STOP/START, send them one confirmation message (wording via PUT /api/tenant/auto-reply). Default true; the latest send to that number decides. The confirmation is not charged against your plan.',
            },
            sessionId: {
              type: 'string',
              description: 'Id of the session (number) to send from. Omit to use the default session.',
            },
            externalId: {
              type: 'string',
              example: 'user_123',
              description: 'Your externalId for the session to send from. If both sessionId and externalId are given they must refer to the same session (else 400).',
            },
          },
        }),
        responses: {
          202: ok('Message queued.', ref('SendResult')),
          200: ok('Idempotent replay of an earlier send with the same Idempotency-Key; no new message was queued.', {
            allOf: [ref('SendResult'), {
              type: 'object',
              properties: { idempotentReplay: { type: 'boolean', const: true } },
            }],
          }),
          400: err('Validation failed (bad number, empty/overlong text, missing opt-in, bad Idempotency-Key, or sessionId/externalId naming different sessions).'),
          401: unauthorized,
          403: err('Account is disabled, the recipient opted out (STOP), or the chosen session is beyond your plan session limit (downgrade).'),
          404: err('No such session (sessionId/externalId) on your account.'),
          409: err('The chosen WhatsApp session is not connected (`details.messageId` identifies the recorded message, `details.sessionId` the session), or the Idempotency-Key was already used with a different payload.'),
          429: err('Monthly plan limit reached, or rate limit exceeded.'),
        },
      },
    },
    '/api/opt-outs': {
      get: {
        tags: ['Messages'],
        summary: 'List opted-out numbers (STOP)',
        description: 'Numbers that sent STOP/UNSUBSCRIBE (button or text). Sends to them return 403. START/JOIN from the number, or DELETE here, opts them back in.',
        security: eitherAuth,
        responses: {
          200: ok('Opted-out numbers, newest first.', {
            type: 'object', required: ['optOuts'],
            properties: {
              optOuts: {
                type: 'array',
                items: {
                  type: 'object', required: ['id', 'phone', 'source', 'created_at'],
                  properties: {
                    id: { type: 'string' }, phone: { type: 'string', example: '919999999999' },
                    source: { type: 'string', enum: ['button', 'text'] },
                    created_at: { type: 'string' },
                  },
                },
              },
            },
          }),
          401: unauthorized, 429: tooMany,
        },
      },
    },
    '/api/opt-outs/{phone}': {
      delete: {
        tags: ['Messages'],
        summary: 'Remove an opt-out (opt the number back in)',
        security: eitherAuth,
        parameters: [{ name: 'phone', in: 'path', required: true, schema: { type: 'string' }, example: '919999999999' }],
        responses: {
          200: ok('Removed.', { type: 'object', properties: { ok: { type: 'boolean' }, phone: { type: 'string' } } }),
          400: err('Bad phone number.'), 401: unauthorized,
          404: err('Opt-out not found.'), 429: tooMany,
        },
      },
    },
    '/api/messages': {
      get: {
        tags: ['Messages'],
        summary: 'List messages',
        security: eitherAuth,
        parameters: [
          { name: 'limit', in: 'query', required: false, schema: { type: 'integer', minimum: 1, maximum: 200, default: 50 } },
          { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, maximum: 100000, default: 0 } },
          {
            name: 'status', in: 'query', required: false,
            schema: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed', 'blocked'] },
          },
        ],
        responses: {
          200: ok('Messages, newest first.', {
            type: 'object',
            required: ['messages', 'pagination'],
            properties: {
              messages: { type: 'array', items: ref('Message') },
              pagination: {
                type: 'object',
                required: ['limit', 'offset', 'total'],
                properties: {
                  limit: { type: 'integer' },
                  offset: { type: 'integer' },
                  total: { type: 'integer' },
                },
              },
            },
          }),
          400: err('Invalid limit/offset/status.'),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/messages/{id}': {
      get: {
        tags: ['Messages'],
        summary: 'Get one message',
        security: eitherAuth,
        parameters: [{ name: 'id', in: 'path', required: true, schema: { type: 'string' } }],
        responses: {
          200: ok('The message.', {
            type: 'object',
            required: ['message'],
            properties: { message: ref('Message') },
          }),
          401: unauthorized,
          404: err('No such message on your account.'),
          429: tooMany,
        },
      },
    },
    '/api/tenant/webhook': {
      put: {
        tags: ['Webhooks'],
        summary: 'Set the incoming-message webhook (JWT only)',
        description: [
          'Replaces any existing webhook. In production the URL must be public HTTPS; private,',
          'loopback and link-local targets are blocked (SSRF protection). If `secret` is omitted',
          'one is generated. The secret is returned here — save it to verify',
          '`x-gateway-signature` on deliveries. There is no GET endpoint for the webhook; the',
          'current URL appears as `tenant.webhook_url` in `GET /api/auth/me`.',
        ].join('\n'),
        security: jwtOnly,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          required: ['url'],
          properties: {
            url: { type: 'string', format: 'uri', maxLength: 2048, example: 'https://example.com/webhooks/whatsapp' },
            secret: { type: 'string', minLength: 16, maxLength: 256, description: 'Optional; generated if omitted.' },
          },
        }),
        responses: {
          200: ok('Webhook saved.', {
            type: 'object',
            required: ['ok', 'webhookUrl', 'webhookSecret', 'note'],
            properties: {
              ok: { type: 'boolean', const: true },
              webhookUrl: { type: 'string', format: 'uri' },
              webhookSecret: { type: 'string', description: 'Save this now; used to sign deliveries.' },
              note: { type: 'string' },
            },
          }),
          400: err('Invalid or unsafe webhook URL, or invalid secret.'),
          401: unauthorized,
          403: err('Account is disabled.'),
          429: tooMany,
        },
      },
      delete: {
        tags: ['Webhooks'],
        summary: 'Remove the webhook (JWT only)',
        security: jwtOnly,
        responses: {
          200: ok('Webhook removed.', ref('Ok')),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
    '/api/tenant/auto-reply': {
      get: {
        tags: ['Webhooks'],
        summary: 'STOP/START auto-reply wording',
        description: 'Current custom texts (null = built-in default) plus the defaults. Whether a confirmation is sent is decided per send by `stopAutoReply` on POST /api/send-message (default true).',
        security: eitherAuth,
        responses: {
          200: ok('Auto-reply settings.', {
            type: 'object',
            required: ['stopReplyText', 'startReplyText', 'defaults'],
            properties: {
              stopReplyText: { type: ['string', 'null'] },
              startReplyText: { type: ['string', 'null'] },
              defaults: {
                type: 'object',
                required: ['stopReplyText', 'startReplyText'],
                properties: {
                  stopReplyText: { type: 'string', example: 'You will no longer receive messages from us. Reply START to resume.' },
                  startReplyText: { type: 'string', example: 'You are subscribed again. Reply STOP to stop messages.' },
                },
              },
            },
          }),
          401: unauthorized,
          429: tooMany,
        },
      },
      put: {
        tags: ['Webhooks'],
        summary: 'Set STOP/START auto-reply wording',
        description: 'Set either text (max 500 chars); null or empty restores the default. Omitted fields are left unchanged.',
        security: eitherAuth,
        requestBody: body({
          type: 'object',
          additionalProperties: false,
          properties: {
            stopReplyText: { type: ['string', 'null'], maxLength: 500 },
            startReplyText: { type: ['string', 'null'], maxLength: 500 },
          },
        }),
        responses: {
          200: ok('Auto-reply settings saved.', {
            type: 'object',
            required: ['ok', 'stopReplyText', 'startReplyText'],
            properties: {
              ok: { type: 'boolean', const: true },
              stopReplyText: { type: ['string', 'null'] },
              startReplyText: { type: ['string', 'null'] },
            },
          }),
          400: err('Invalid auto-reply text.'),
          401: unauthorized,
          429: tooMany,
        },
      },
    },
  },
  webhooks: {
    messageReceived: {
      post: {
        summary: 'Incoming WhatsApp message (sent to your webhook URL)',
        description: [
          'Delivered to the URL set via `PUT /api/tenant/webhook` when a WhatsApp message arrives.',
          'Verify `x-gateway-signature` = `sha256=` + hex HMAC-SHA256(webhook secret, raw body).',
          'Respond 2xx to acknowledge; network errors, 408, 429 and 5xx are retried (3 attempts',
          'total), other 4xx are final, and redirects are refused.',
        ].join('\n'),
        parameters: [
          { name: 'x-gateway-event', in: 'header', required: true, schema: { type: 'string', const: 'message.received' } },
          { name: 'x-gateway-delivery', in: 'header', required: true, description: 'Unique delivery id.', schema: { type: 'string' } },
          {
            name: 'x-gateway-signature', in: 'header', required: false,
            description: '`sha256=<hex HMAC-SHA256 of the raw body>`; present when a webhook secret is set (always set via the API).',
            schema: { type: 'string', pattern: '^sha256=[0-9a-f]{64}$' },
          },
        ],
        requestBody: body({
          type: 'object',
          required: ['tenantId', 'event', 'data', 'sentAt'],
          properties: {
            tenantId: { type: 'string' },
            event: { type: 'string', const: 'message.received' },
            data: {
              type: 'object',
              required: ['from', 'messageId', 'text', 'sessionId', 'externalId', 'sessionPhone'],
              properties: {
                from: { type: 'string', description: 'Sender WhatsApp JID, or the group JID for group messages (see participant).', example: '919999999999@s.whatsapp.net' },
                participant: { type: ['string', 'null'], description: 'Actual sender JID for group messages; null for direct chats.' },
                messageId: { type: 'string' },
                text: { type: ['string', 'null'], description: 'Message text, or null for non-text messages.' },
                sessionId: { type: 'string', description: 'Session (number) that received the message.' },
                externalId: { type: ['string', 'null'], description: 'Your externalId for that session, if set.', example: 'user_123' },
                sessionPhone: { type: ['string', 'null'], description: 'The receiving WhatsApp number (digits), if known.' },
                buttonReply: {
                  type: ['object', 'null'],
                  description: 'Set when the sender tapped a reply button: {id, text}. id STOP also opts the number out.',
                  properties: { id: { type: 'string' }, text: { type: 'string' } },
                },
                listReply: {
                  type: ['object', 'null'],
                  description: 'Set when the sender picked a list row: {id, title, description}.',
                  properties: {
                    id: { type: 'string' }, title: { type: 'string' },
                    description: { type: ['string', 'null'] },
                  },
                },
              },
            },
            sentAt: { type: 'string', format: 'date-time' },
          },
        }),
        responses: {
          200: { description: 'Your endpoint acknowledges receipt (any 2xx works).' },
        },
      },
    },
    optOut: {
      post: {
        summary: 'Number opted out (STOP) — sent to your webhook URL',
        description: 'Fired once when a number actually opts out (STOP/UNSUBSCRIBE button tap or text). Repeat STOPs do not re-fire. Further sends to the number return 403 until START/JOIN.',
        requestBody: body({
          type: 'object',
          required: ['tenantId', 'event', 'data', 'sentAt'],
          properties: {
            tenantId: { type: 'string' },
            event: { type: 'string', const: 'opt_out' },
            data: {
              type: 'object',
              required: ['phone', 'source', 'sessionId', 'externalId'],
              properties: {
                phone: { type: 'string', example: '919999999999' },
                source: { type: 'string', enum: ['button', 'text'] },
                sessionId: { type: 'string' },
                externalId: { type: ['string', 'null'] },
              },
            },
            sentAt: { type: 'string', format: 'date-time' },
          },
        }),
        responses: { 200: { description: 'Your endpoint acknowledges receipt (any 2xx works).' } },
      },
    },
    optIn: {
      post: {
        summary: 'Number opted back in (START) — sent to your webhook URL',
        description: 'Fired once when an opted-out number sends START/JOIN. A START from a number that was not opted out does not fire this.',
        requestBody: body({
          type: 'object',
          required: ['tenantId', 'event', 'data', 'sentAt'],
          properties: {
            tenantId: { type: 'string' },
            event: { type: 'string', const: 'opt_in' },
            data: {
              type: 'object',
              required: ['phone', 'source', 'sessionId', 'externalId'],
              properties: {
                phone: { type: 'string', example: '919999999999' },
                source: { type: 'string', enum: ['button', 'text'] },
                sessionId: { type: 'string' },
                externalId: { type: ['string', 'null'] },
              },
            },
            sentAt: { type: 'string', format: 'date-time' },
          },
        }),
        responses: { 200: { description: 'Your endpoint acknowledges receipt (any 2xx works).' } },
      },
    },
    messageStatus: {
      post: {
        summary: 'Sent message delivered/read — sent to your webhook URL',
        description: 'Fired once per transition (delivered, then read) for direct chats. Group receipts are not reported. `messageId` is the id returned by POST /api/send-message.',
        requestBody: body({
          type: 'object',
          required: ['tenantId', 'event', 'data', 'sentAt'],
          properties: {
            tenantId: { type: 'string' },
            event: { type: 'string', const: 'message.status' },
            data: {
              type: 'object',
              required: ['messageId', 'providerMessageId', 'status', 'to', 'sessionId', 'externalId'],
              properties: {
                messageId: { type: 'string' },
                providerMessageId: { type: 'string' },
                status: { type: 'string', enum: ['delivered', 'read'] },
                to: { type: 'string', example: '919999999999' },
                sessionId: { type: 'string' },
                externalId: { type: ['string', 'null'] },
              },
            },
            sentAt: { type: 'string', format: 'date-time' },
          },
        }),
        responses: { 200: { description: 'Your endpoint acknowledges receipt (any 2xx works).' } },
      },
    },
    sessionStatus: {
      post: {
        summary: 'WhatsApp number connected/disconnected/logged out — sent to your webhook URL',
        description: 'Fired on state transitions only (duplicates deduped). `logged_out` means the device was unlinked and must pair again; `disconnected` may auto-reconnect.',
        requestBody: body({
          type: 'object',
          required: ['tenantId', 'event', 'data', 'sentAt'],
          properties: {
            tenantId: { type: 'string' },
            event: { type: 'string', const: 'session.status' },
            data: {
              type: 'object',
              required: ['sessionId', 'externalId', 'phone', 'status'],
              properties: {
                sessionId: { type: 'string' },
                externalId: { type: ['string', 'null'], example: 'user_123' },
                phone: { type: ['string', 'null'], example: '917777777777' },
                status: { type: 'string', enum: ['connected', 'disconnected', 'logged_out'] },
              },
            },
            sentAt: { type: 'string', format: 'date-time' },
          },
        }),
        responses: { 200: { description: 'Your endpoint acknowledges receipt (any 2xx works).' } },
      },
    },
  },
  components: {
    securitySchemes: {
      ApiKeyAuth: {
        type: 'apiKey',
        in: 'header',
        name: 'x-api-key',
        description: 'API key created via `POST /api/api-keys`. Use server-side only.',
      },
      BearerAuth: {
        type: 'http',
        scheme: 'bearer',
        bearerFormat: 'JWT',
        description: 'Dashboard JWT from `POST /api/auth/register` or `POST /api/auth/login`.',
      },
    },
    schemas: {
      Error: {
        type: 'object',
        required: ['error'],
        properties: {
          error: { type: 'string', example: 'Validation failed' },
          details: { type: 'object', additionalProperties: true, description: 'Optional structured detail, e.g. `{ "messageId": "..." }` on a not-connected send.' },
          requestId: { type: 'string', description: 'Correlation id for support; may be absent.' },
        },
      },
      Ok: {
        type: 'object',
        required: ['ok'],
        properties: { ok: { type: 'boolean', const: true } },
      },
      User: {
        type: 'object',
        required: ['id', 'email', 'role'],
        properties: {
          id: { type: 'string' },
          email: { type: 'string', format: 'email' },
          role: { type: 'string', example: 'customer' },
        },
      },
      UserWithCreatedAt: {
        allOf: [ref('User'), {
          type: 'object',
          required: ['created_at'],
          properties: { created_at: { type: 'string', format: 'date-time' } },
        }],
      },
      TenantSummary: {
        type: 'object',
        required: ['id', 'name', 'plan'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          plan: { type: 'string', example: 'free' },
        },
      },
      LoginTenant: {
        allOf: [ref('TenantSummary'), {
          type: 'object',
          required: ['disabled'],
          properties: { disabled: { type: 'boolean' } },
        }],
      },
      TenantDetail: {
        type: 'object',
        required: ['id', 'name', 'plan_id', 'webhook_url', 'disabled', 'created_at'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          plan_id: { type: 'string', example: 'free' },
          webhook_url: { type: ['string', 'null'] },
          disabled: { type: 'boolean' },
          created_at: { type: 'string', format: 'date-time' },
        },
      },
      AuthResponse: {
        type: 'object',
        required: ['token', 'user', 'tenant'],
        properties: {
          token: { type: 'string', description: 'Bearer JWT for dashboard/API calls.' },
          user: ref('User'),
          tenant: ref('TenantSummary'),
        },
      },
      LoginResponse: {
        type: 'object',
        required: ['token', 'user', 'tenant'],
        properties: {
          token: { type: 'string', description: 'Bearer JWT for dashboard/API calls.' },
          user: ref('User'),
          tenant: ref('LoginTenant'),
        },
      },
      Plan: {
        type: 'object',
        required: ['id', 'name', 'monthly_message_limit', 'price_inr', 'max_sessions', 'is_custom'],
        properties: {
          id: { type: 'string', example: 'free' },
          name: { type: 'string', example: 'Free' },
          monthly_message_limit: { type: 'integer', example: 100 },
          price_inr: { type: 'integer', example: 0, description: 'Monthly price in Indian rupees. For the Custom plan (is_custom=1) 0 is a contact-sales sentinel: display "Custom", not ₹0.' },
          max_sessions: { type: 'integer', example: 1, description: 'Maximum connected WhatsApp sessions (numbers), including the default session.' },
          is_custom: { type: 'integer', enum: [0, 1], example: 0, description: '1 for the contact-sales Custom plan; effective limits are agreed per account (see Usage).' },
        },
      },
      Usage: {
        type: 'object',
        required: ['plan', 'monthlyLimit', 'usedThisMonth', 'remaining', 'maxSessions', 'sessions'],
        properties: {
          plan: { type: 'string', example: 'free' },
          monthlyLimit: { type: 'integer', example: 100, description: 'Effective monthly message limit (custom-plan override applied).' },
          usedThisMonth: { type: 'integer', example: 0 },
          remaining: { type: 'integer', example: 100 },
          maxSessions: { type: 'integer', example: 1, description: 'Effective session limit (custom-plan override applied).' },
          sessions: {
            type: 'object', required: ['used', 'limit'],
            properties: {
              used: { type: 'integer', example: 1 },
              limit: { type: 'integer', example: 1 },
            },
          },
          isCustom: { type: 'boolean', example: false },
          customMessageLimit: { type: ['integer', 'null'], description: 'Per-account override on the Custom plan, else null.' },
          customMaxSessions: { type: ['integer', 'null'], description: 'Per-account override on the Custom plan, else null.' },
        },
      },
      ApiKeyCreated: {
        type: 'object',
        required: ['id', 'name', 'prefix', 'apiKey', 'warning'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          prefix: { type: 'string', description: 'Non-secret key prefix for identification.' },
          apiKey: { type: 'string', description: 'Full API key — shown only in this response.' },
          warning: { type: 'string' },
        },
      },
      ApiKey: {
        type: 'object',
        required: ['id', 'name', 'prefix', 'created_at', 'last_used_at', 'revoked_at'],
        properties: {
          id: { type: 'string' },
          name: { type: 'string' },
          prefix: { type: 'string' },
          created_at: { type: 'string', format: 'date-time' },
          last_used_at: { type: ['string', 'null'], format: 'date-time' },
          revoked_at: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      SessionState: {
        type: 'string',
        enum: ['connecting', 'qr', 'open', 'closed'],
        description: '`open` means WhatsApp is connected and ready to send; `qr` means a QR code is waiting to be scanned.',
      },
      Session: {
        type: 'object',
        required: [
          'id', 'tenantId', 'name', 'externalId', 'isDefault', 'status', 'phone',
          'qrDataUrl', 'qrLink', 'qrExpiresAt', 'hasStoredSession', 'canRestart',
          'lastConnectedAt', 'createdAt', 'updatedAt',
        ],
        properties: {
          id: { type: 'string', description: 'Session id (use as sessionId when sending).' },
          tenantId: { type: 'string' },
          name: { type: 'string', example: 'User 123' },
          externalId: { type: ['string', 'null'], example: 'user_123', description: 'Your own id for this session, if set.' },
          isDefault: { type: 'boolean', description: 'The default session used by legacy endpoints and selector-less sends.' },
          status: ref('SessionState'),
          phone: { type: ['string', 'null'], description: 'Connected WhatsApp number (digits), if known.' },
          qrDataUrl: { type: ['string', 'null'], description: 'QR code as a data URL while `status` is `qr`, else null.' },
          qrLink: { type: ['string', 'null'], format: 'uri', description: 'Same-phone link URL (`https://wa.me/settings/linked_devices#...`) while `status` is `qr`, else null. Opening it on the phone that has WhatsApp starts linking, but WhatsApp may still ask to scan the QR again (companion_reg_refresh), so same-phone linking is not guaranteed — pairing code is the reliable same-phone path. It expires with the QR and is a secret like the QR itself — anyone holding a fresh link can link the device, so never log or share it.' },
          qrExpiresAt: { type: ['string', 'null'], format: 'date-time' },
          hasStoredSession: { type: 'boolean', description: 'Saved (paired) credentials exist for restart.' },
          canRestart: { type: 'boolean', description: 'Whether restart can restore this session without pairing.' },
          lastConnectedAt: { type: ['string', 'null'], format: 'date-time' },
          createdAt: { type: 'string', format: 'date-time' },
          updatedAt: { type: 'string', format: 'date-time' },
        },
      },
      PairingCodeResult: {
        type: 'object',
        required: ['code', 'phone', 'status', 'sessionId'],
        properties: {
          code: { type: 'string', pattern: '^[A-Z0-9]{4}-[A-Z0-9]{4}$', example: 'ABCD-1234' },
          phone: { type: 'string', description: 'Normalized digits-only number.', example: '919999999999' },
          status: ref('SessionState'),
          sessionId: { type: 'string' },
          id: { type: 'string', description: 'Same as sessionId.' },
        },
      },
      DisconnectResult: {
        type: 'object',
        required: ['ok', 'status', 'sessionId'],
        properties: {
          ok: { type: 'boolean', const: true },
          status: { type: 'string', const: 'closed' },
          sessionId: { type: 'string' },
          id: { type: 'string', description: 'Same as sessionId.' },
        },
      },
      SessionStatus: {
        type: 'object',
        description: 'Legacy default-session status: the Session fields plus sessionId and antibanStats.',
        required: [
          'id', 'tenantId', 'name', 'externalId', 'isDefault', 'status', 'phone',
          'qrDataUrl', 'qrLink', 'qrExpiresAt', 'antibanStats', 'hasStoredSession',
          'canRestart', 'lastConnectedAt', 'createdAt', 'updatedAt', 'sessionId',
        ],
        properties: {
          id: { type: 'string' },
          sessionId: { type: 'string', description: 'Same as id.' },
          tenantId: { type: 'string' },
          name: { type: 'string' },
          externalId: { type: ['string', 'null'] },
          isDefault: { type: 'boolean' },
          createdAt: { type: 'string', format: 'date-time' },
          status: ref('SessionState'),
          phone: { type: ['string', 'null'], description: 'Connected WhatsApp number (digits), if known.' },
          qrDataUrl: { type: ['string', 'null'], description: 'QR code as a data URL while `status` is `qr`, else null.' },
          qrLink: { type: ['string', 'null'], format: 'uri', description: 'Same-phone link URL (`https://wa.me/settings/linked_devices#...`) while `status` is `qr`, else null. Opening it on the phone that has WhatsApp starts linking, but WhatsApp may still ask to scan the QR again (companion_reg_refresh), so same-phone linking is not guaranteed — pairing code is the reliable same-phone path. It expires with the QR and is a secret like the QR itself — anyone holding a fresh link can link the device, so never log or share it.' },
          qrExpiresAt: { type: ['string', 'null'], format: 'date-time' },
          antibanStats: {
            type: ['object', 'null'],
            additionalProperties: true,
            description: 'Anti-ban middleware health/rate stats for the live session, or null when not connected. Shape may evolve; do not depend on specific fields.',
          },
          updatedAt: { type: 'string', format: 'date-time' },
          hasStoredSession: { type: 'boolean', description: 'A saved (paired) session exists for restart.' },
          canRestart: { type: 'boolean', description: 'Whether `POST /api/sessions/restart` can restore the session without pairing.' },
          lastConnectedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      SendResult: {
        type: 'object',
        required: ['ok', 'messageId', 'status', 'sessionId'],
        properties: {
          ok: { type: 'boolean', const: true },
          messageId: { type: 'string' },
          status: {
            type: 'string', enum: ['queued', 'sending', 'sent', 'failed', 'blocked'],
            description: '`queued` for a fresh send; an idempotent replay returns the original message status.',
          },
          sessionId: { type: 'string', description: 'Session (number) the message was queued on.' },
        },
      },
      Message: {
        type: 'object',
        required: [
          'id', 'session_id', 'session_name', 'session_external_id', 'recipient',
          'text', 'image_url', 'button_text', 'button_url', 'status', 'provider_message_id',
          'error', 'attempts', 'created_at', 'updated_at',
        ],
        properties: {
          id: { type: 'string' },
          session_id: { type: ['string', 'null'], description: 'Sending session; null for messages sent before multi-session.' },
          session_name: { type: ['string', 'null'], description: 'Sending session name; null if the session was deleted.' },
          session_external_id: { type: ['string', 'null'], description: 'Sending session externalId, if set.' },
          recipient: { type: 'string', description: 'Normalized digits-only recipient number.' },
          text: { type: 'string', description: 'Body text, or caption for image/button messages.' },
          image_url: { type: ['string', 'null'], description: 'Image URL for image/button messages; null for plain text.' },
          button_text: { type: ['string', 'null'], description: 'Experimental CTA button label; null when no button.' },
          button_url: { type: ['string', 'null'], description: 'Legacy single CTA button URL; null when none.' },
          buttons: { type: ['array', 'null'], description: 'Experimental buttons sent with this message; null for plain text/image.', items: { type: 'object' } },
          list: { type: ['object', 'null'], description: 'Experimental single_select list sent; null otherwise.' },
          stop_auto_reply: { type: 'integer', enum: [0, 1], description: 'STOP/START confirmation enabled for this send.' },
          is_system: { type: 'integer', enum: [0, 1], description: '1 for STOP/START confirmation messages (not plan-charged).' },
          delivered_at: { type: ['string', 'null'], format: 'date-time', description: 'When WhatsApp reported delivery (direct chats).' },
          read_at: { type: ['string', 'null'], format: 'date-time', description: 'When the recipient read it, if read receipts are on.' },
          status: { type: 'string', enum: ['queued', 'sending', 'sent', 'failed', 'blocked'] },
          provider_message_id: { type: ['string', 'null'], description: 'WhatsApp message id once sent.' },
          error: { type: ['string', 'null'] },
          attempts: { type: 'integer' },
          created_at: { type: 'string', format: 'date-time' },
          updated_at: { type: 'string', format: 'date-time' },
        },
      },
    },
  },
};
