/**
 * Parse an incoming WhatsApp message (Baileys `messages.upsert` entry)
 * into the webhook shape: plain text plus, when the sender tapped a
 * button/list row, the reply id + label. Handles:
 * - interactiveResponseMessage (native flow: quick reply + single_select)
 * - templateButtonReplyMessage (quick reply of template/interactive)
 * - buttonsResponseMessage (legacy buttonsMessage)
 * - listResponseMessage (legacy listMessage)
 * Normal text messages are unchanged (buttonReply/listReply null).
 */
export interface IncomingParsed {
  text: string | null;
  buttonReply: { id: string; text: string } | null;
  listReply: { id: string; title: string; description: string | null } | null;
}

function unwrap(message: any): any {
  // Ephemeral / view-once wrappers nest the real message one level down.
  return message?.ephemeralMessage?.message
    ?? message?.viewOnceMessage?.message
    ?? message?.viewOnceMessageV2?.message
    ?? message;
}

export function parseIncomingMessage(rawMessage: any): IncomingParsed {
  const message = unwrap(rawMessage) ?? {};
  let text: string | null = message.conversation
    ?? message.extendedTextMessage?.text
    ?? message.imageMessage?.caption
    ?? message.videoMessage?.caption
    ?? null;
  let buttonReply: IncomingParsed['buttonReply'] = null;
  let listReply: IncomingParsed['listReply'] = null;

  const interactive = message.interactiveResponseMessage;
  if (interactive) {
    const flow = interactive.nativeFlowResponseMessage;
    let params: any = null;
    try { params = flow?.paramsJson ? JSON.parse(flow.paramsJson) : null; } catch { params = null; }
    const id = typeof params?.id === 'string' ? params.id : null;
    const label = interactive.body?.text ?? params?.display_text ?? null;
    if (flow?.name === 'single_select' && id) {
      listReply = { id, title: label ?? id, description: null };
    } else if (id) {
      buttonReply = { id, text: label ?? id };
    }
    if (!text && label) text = label;
  }

  const templateReply = message.templateButtonReplyMessage;
  if (!buttonReply && templateReply?.selectedId) {
    buttonReply = {
      id: String(templateReply.selectedId),
      text: templateReply.selectedDisplayText ?? String(templateReply.selectedId),
    };
    if (!text) text = buttonReply.text;
  }

  const buttonsReply = message.buttonsResponseMessage;
  if (!buttonReply && buttonsReply?.selectedButtonId) {
    buttonReply = {
      id: String(buttonsReply.selectedButtonId),
      text: buttonsReply.selectedDisplayText ?? String(buttonsReply.selectedButtonId),
    };
    if (!text) text = buttonReply.text;
  }

  const list = message.listResponseMessage;
  if (!listReply && list?.singleSelectReply?.selectedRowId) {
    listReply = {
      id: String(list.singleSelectReply.selectedRowId),
      title: list.title ?? String(list.singleSelectReply.selectedRowId),
      description: list.description ?? null,
    };
    if (!text) text = listReply.title;
  }

  return { text, buttonReply, listReply };
}

const STOP_WORDS = new Set(['STOP', 'UNSUBSCRIBE']);
const START_WORDS = new Set(['START', 'JOIN']);

/**
 * Opt-out/opt-in keyword from a reply id or plain text. Exact match
 * (trimmed, case-insensitive) so normal sentences never trigger it.
 */
export function optKeyword(...candidates: Array<string | null | undefined>):
  'stop' | 'start' | null {
  for (const candidate of candidates) {
    if (!candidate) continue;
    const word = candidate.trim().toUpperCase();
    if (STOP_WORDS.has(word)) return 'stop';
    if (START_WORDS.has(word)) return 'start';
  }
  return null;
}

/** Digits-only phone from a WhatsApp JID (919999999999@s.whatsapp.net). */
export function phoneFromJid(jid: string | null | undefined): string | null {
  if (!jid) return null;
  const user = jid.split('@')[0]?.split(':')[0] ?? '';
  return /^\d{7,15}$/.test(user) ? user : null;
}
