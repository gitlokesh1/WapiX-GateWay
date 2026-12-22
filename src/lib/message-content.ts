/**
 * Outgoing message payload shared by the send route, queue and session
 * manager. `text` is the body, or the caption when an image is attached.
 * Buttons/list (EXPERIMENTAL) become a WhatsApp interactiveMessage with
 * native-flow buttons — the form Baileys 7.2.4 builds natively; its send
 * path attaches the `<biz><interactive type="native_flow">` node itself.
 * Rendering on recipient phones is not guaranteed (unofficial linked
 * device, not the official Business API template system).
 *
 * WhatsApp renders either quick replies only OR call-to-action buttons
 * only (max 3). Mixing reply + url/copy/call makes the message
 * unrenderable (Baileys Interactive types), so the API rejects mixes.
 */
export type OutgoingButton =
  | { type: 'url'; text: string; url: string }
  | { type: 'reply'; text: string; id: string }
  | { type: 'copy'; text: string; copyCode: string }
  | { type: 'call'; text: string; phone: string };

export interface OutgoingList {
  buttonText: string;
  sections: Array<{
    title?: string;
    rows: Array<{ id: string; title: string; description?: string }>;
  }>;
}

export interface OutgoingMessage {
  text: string;
  imageUrl?: string | null;
  /** Legacy single CTA URL button (kept for backwards compatibility). */
  button?: { text: string; url: string } | null;
  buttons?: OutgoingButton[] | null;
  list?: OutgoingList | null;
}

/** Effective buttons: new array wins, legacy single button maps into it. */
export function effectiveButtons(payload: OutgoingMessage): OutgoingButton[] {
  if (payload.buttons?.length) return payload.buttons;
  if (payload.button) return [{ type: 'url', text: payload.button.text, url: payload.button.url }];
  return [];
}

function nativeFlowButton(b: OutgoingButton): any {
  switch (b.type) {
    case 'url': return { type: 'cta_url', text: b.text, url: b.url };
    case 'reply': return { type: 'quick_reply', id: b.id, text: b.text };
    case 'copy': return { type: 'cta_copy', text: b.text, code: b.copyCode };
    case 'call': return { type: 'cta_call', text: b.text, phoneNumber: b.phone };
  }
}

/** Build the Baileys sendMessage content for an outgoing payload. */
export function buildMessageContent(payload: OutgoingMessage): any {
  const { text, imageUrl, list } = payload;
  const buttons = effectiveButtons(payload);
  if (list) {
    return {
      interactive: {
        body: text,
        ...(imageUrl ? { header: { image: { url: imageUrl } } } : {}),
        nativeFlow: {
          buttons: [{
            type: 'single_select',
            title: list.buttonText,
            sections: list.sections.map((s) => ({
              ...(s.title ? { title: s.title } : {}),
              rows: s.rows.map((r) => ({
                id: r.id, title: r.title,
                ...(r.description ? { description: r.description } : {}),
              })),
            })),
          }],
        },
      },
    };
  }
  if (buttons.length) {
    return {
      interactive: {
        body: text,
        ...(imageUrl ? { header: { image: { url: imageUrl } } } : {}),
        nativeFlow: { buttons: buttons.map(nativeFlowButton) },
      },
    };
  }
  if (imageUrl) return { image: { url: imageUrl }, caption: text };
  return { text };
}

/** Serialize buttons/list for the messages.buttons_json column. */
export function buttonsJson(payload: OutgoingMessage): string | null {
  const buttons = effectiveButtons(payload);
  if (!buttons.length && !payload.list) return null;
  return JSON.stringify({ buttons, list: payload.list ?? null });
}

/** Parse buttons_json back into an outgoing payload fragment (queue recovery). */
export function parseButtonsJson(raw: string | null | undefined):
  { buttons: OutgoingButton[] | null; list: OutgoingList | null } {
  if (!raw) return { buttons: null, list: null };
  try {
    const parsed = JSON.parse(raw);
    return {
      buttons: Array.isArray(parsed?.buttons) && parsed.buttons.length ? parsed.buttons : null,
      list: parsed?.list ?? null,
    };
  } catch {
    return { buttons: null, list: null };
  }
}
