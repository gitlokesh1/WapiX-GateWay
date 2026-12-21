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
      '## Authentication',
      '',
      '- `x-api-key: <key>` — for server-to-server calls (send, messages, sessions, usage).',
      '- `Authorization: Bearer <JWT>` — dashboard token from register/login. Required for API-key',
      '  management and webhook settings; also accepted wherever an API key is.',
      '',
      '## Rate limits',
      '',
      '- All `/api/*` routes: **120 requests/minute** per IP (429 when exceeded).',
      '- Auth routes (`/api/auth/*`): **10 requests/minute** per IP + email.',
      '- Pairing codes: **1 per 30 seconds, 5 per hour** per account.',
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
      'current URL is visible as `tenant.webhook_url` in `GET /api/auth/me`). Incoming WhatsApp',
      'messages are POSTed to your URL as JSON:',
      '',
      '```json',
      '{ "tenantId": "...", "event": "message.received",',
      '  "data": { "from": "919999999999@s.whatsapp.net", "messageId": "...", "text": "hi" },',
      '  "sentAt": "2026-12-21T00:00:00.000Z" }',
      '```',
      '',
      'Headers: `x-gateway-event`, `x-gateway-delivery` (unique delivery id), and',
      '`x-gateway-signature: sha256=<hex HMAC-SHA256 of the raw request body, keyed with your',
      'webhook secret>`. Verify the signature against the **raw** body before trusting a delivery.',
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
    { name: 'Sessions', description: 'Connect/disconnect your WhatsApp number (QR or pairing code).' },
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
            businessName: { type: 'string', description: 'Defaults to a name derived from the email if omitted.' },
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
            password: { type: 'string' },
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
          200: ok('Available plans: Free 100 msgs/₹0, Basic 5,000/₹499, Pro 50,000/₹1,999 per month.', {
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
    '/api/sessions/connect': {
      post: {
        tags: ['Sessions'],
        summary: 'Start connecting WhatsApp (QR flow)',
        description: 'Starts (or resumes) the WhatsApp session. Poll `GET /api/sessions/status` for the QR code (`qrDataUrl`) to scan, until `status` is `open`. No request body.',
        security: eitherAuth,
        responses: {
          200: ok('Session status.', ref('SessionStatus')),
          401: unauthorized,
          403: err('Account is disabled.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/pairing-code': {
      post: {
        tags: ['Sessions'],
        summary: 'Get a pairing code (QR alternative)',
        description: [
          'Returns an 8-character code to enter on the phone:',
          '**WhatsApp > Settings > Linked devices > Link a device > Link with phone number instead**.',
          'Rate limit: 1 request per 30 seconds, 5 per hour, per account.',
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
          200: ok('Pairing code; enter it promptly before it expires.', {
            type: 'object',
            required: ['code', 'phone', 'status'],
            properties: {
              code: { type: 'string', pattern: '^[A-Z0-9]{4}-[A-Z0-9]{4}$', example: 'ABCD-1234' },
              phone: { type: 'string', description: 'Normalized digits-only number.', example: '919999999999' },
              status: ref('SessionState'),
            },
          }),
          400: err('Invalid phone number (must include country code).'),
          401: unauthorized,
          403: err('Account is disabled.'),
          409: err('WhatsApp is already connected for this account.'),
          429: err('Pairing-code rate limit (1/30s, 5/hour) or global rate limit exceeded.'),
          503: err('WhatsApp session was not ready in time; retry shortly.'),
        },
      },
    },
    '/api/sessions/restart': {
      post: {
        tags: ['Sessions'],
        summary: 'Reconnect from the saved session (no QR/pairing)',
        description: 'Restores the previously paired WhatsApp session from encrypted stored credentials. 409 if no saved session exists (pair again via QR or pairing code). No request body.',
        security: eitherAuth,
        responses: {
          200: ok('Session status after restart was initiated.', ref('SessionStatus')),
          401: unauthorized,
          403: err('Account is disabled.'),
          409: err('No saved WhatsApp session to restart.'),
          429: tooMany,
        },
      },
    },
    '/api/sessions/status': {
      get: {
        tags: ['Sessions'],
        summary: 'WhatsApp session status',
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
        summary: 'Disconnect WhatsApp',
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
          200: ok('Disconnected.', {
            type: 'object',
            required: ['ok', 'status'],
            properties: { ok: { type: 'boolean', const: true }, status: { type: 'string', const: 'closed' } },
          }),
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
            text: { type: 'string', minLength: 1, maxLength: 4096 },
            recipientOptIn: {
              type: 'boolean',
              const: true,
              description: 'Must be exactly `true`: you confirm the recipient opted in to messages from you.',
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
          400: err('Validation failed (bad number, empty/overlong text, missing opt-in, bad Idempotency-Key).'),
          401: unauthorized,
          403: err('Account is disabled.'),
          409: err('WhatsApp is not connected (`details.messageId` identifies the recorded message), or the Idempotency-Key was already used with a different payload.'),
          429: err('Monthly plan limit reached, or rate limit exceeded.'),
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
          { name: 'offset', in: 'query', required: false, schema: { type: 'integer', minimum: 0, default: 0 } },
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
              required: ['from', 'messageId', 'text'],
              properties: {
                from: { type: 'string', description: 'Sender WhatsApp JID.', example: '919999999999@s.whatsapp.net' },
                messageId: { type: 'string' },
                text: { type: ['string', 'null'], description: 'Message text, or null for non-text messages.' },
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
        required: ['id', 'name', 'monthly_message_limit', 'price_inr'],
        properties: {
          id: { type: 'string', example: 'free' },
          name: { type: 'string', example: 'Free' },
          monthly_message_limit: { type: 'integer', example: 100 },
          price_inr: { type: 'integer', example: 0, description: 'Monthly price in Indian rupees.' },
        },
      },
      Usage: {
        type: 'object',
        required: ['plan', 'monthlyLimit', 'usedThisMonth', 'remaining'],
        properties: {
          plan: { type: 'string', example: 'free' },
          monthlyLimit: { type: 'integer', example: 100 },
          usedThisMonth: { type: 'integer', example: 0 },
          remaining: { type: 'integer', example: 100 },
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
      SessionStatus: {
        type: 'object',
        required: [
          'tenantId', 'status', 'phone', 'qrDataUrl', 'qrExpiresAt', 'antibanStats',
          'updatedAt', 'hasStoredSession', 'canRestart', 'lastConnectedAt',
        ],
        properties: {
          tenantId: { type: 'string' },
          status: ref('SessionState'),
          phone: { type: ['string', 'null'], description: 'Connected WhatsApp number (digits), if known.' },
          qrDataUrl: { type: ['string', 'null'], description: 'QR code as a data URL while `status` is `qr`, else null.' },
          qrExpiresAt: { type: ['string', 'null'], format: 'date-time' },
          antibanStats: {
            type: ['object', 'null'],
            additionalProperties: true,
            description: 'Anti-ban middleware health/rate stats for the live session, or null when not connected. Shape may evolve; do not depend on specific fields.',
          },
          updatedAt: { type: ['string', 'null'], format: 'date-time' },
          hasStoredSession: { type: 'boolean', description: 'A saved (paired) session exists for restart.' },
          canRestart: { type: 'boolean', description: 'Whether `POST /api/sessions/restart` can restore the session without pairing.' },
          lastConnectedAt: { type: ['string', 'null'], format: 'date-time' },
        },
      },
      SendResult: {
        type: 'object',
        required: ['ok', 'messageId', 'status'],
        properties: {
          ok: { type: 'boolean', const: true },
          messageId: { type: 'string' },
          status: { type: 'string', const: 'queued' },
        },
      },
      Message: {
        type: 'object',
        required: [
          'id', 'recipient', 'text', 'status', 'provider_message_id',
          'error', 'attempts', 'created_at', 'updated_at',
        ],
        properties: {
          id: { type: 'string' },
          recipient: { type: 'string', description: 'Normalized digits-only recipient number.' },
          text: { type: 'string' },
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
