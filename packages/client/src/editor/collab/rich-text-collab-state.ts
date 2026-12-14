/** One rich-text collaboration ticket per request id; the action writes it and the field hook reads it. */
export function richTextCollabTicketStatePath(requestId: string): string {
  return `/editor/rich-text-collab/tickets/${requestId}`;
}
