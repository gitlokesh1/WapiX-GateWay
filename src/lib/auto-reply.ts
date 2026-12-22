/**
 * STOP/START auto-reply defaults. A tenant can override the wording via
 * PUT /api/tenant/auto-reply; whether a confirmation is sent at all is
 * decided per send by the `stopAutoReply` flag on the latest outbound
 * message to that recipient (default on).
 */
export const DEFAULT_STOP_REPLY =
  'You will no longer receive messages from us. Reply START to resume.';
export const DEFAULT_START_REPLY =
  'You are subscribed again. Reply STOP to stop messages.';

/**
 * Baileys receipt status (proto.WebMessageInfo.Status) -> webhook status.
 * 3 DELIVERY_ACK = delivered, 4 READ / 5 PLAYED = read. Anything lower
 * (PENDING/SERVER_ACK) is not a recipient receipt.
 */
export function receiptStatus(code: unknown): 'delivered' | 'read' | null {
  if (code === 3) return 'delivered';
  if (code === 4 || code === 5) return 'read';
  return null;
}
