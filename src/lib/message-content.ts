/**
 * Outgoing message payload shared by the send route, queue and session
 * manager. `text` is the message body, or the caption when an image is
 * attached. `button` (EXPERIMENTAL) turns the message into a WhatsApp
 * interactiveMessage with one native-flow CTA URL button — the form
 * Baileys 7.2.4 builds natively (`interactive.nativeFlow.buttons`
 * with `{ type: 'cta_url' }`); its send path also attaches the
 * required `<biz><interactive type="native_flow">` binary node itself.
 * Rendering on recipient phones is not guaranteed (unofficial linked
 * device, not the official Business API template system).
 */
export interface OutgoingMessage {
  text: string;
  imageUrl?: string | null;
  button?: { text: string; url: string } | null;
}

/** Build the Baileys sendMessage content for an outgoing payload. */
export function buildMessageContent(payload: OutgoingMessage): any {
  const { text, imageUrl, button } = payload;
  if (button) {
    return {
      interactive: {
        body: text,
        ...(imageUrl ? { header: { image: { url: imageUrl } } } : {}),
        nativeFlow: {
          buttons: [{ type: 'cta_url', text: button.text, url: button.url }],
        },
      },
    };
  }
  if (imageUrl) return { image: { url: imageUrl }, caption: text };
  return { text };
}
