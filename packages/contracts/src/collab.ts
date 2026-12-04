import { z } from "zod";

/**
 * The collaboration ticket surface (CON-01): the layout editor and the rich-text editor each mint a short-lived ticket, and the browser opens a WebSocket with it.
 *
 * The ticket routes are JSON and belong here. The socket URLs do **not**: a WebSocket is opened by the browser transport with the page's own origin, so they are built where
 * the socket is opened, and the literal guard counting them is deliberate.
 */

/** A layout-editor ticket: what the socket handshake carries. */
export const layoutCollabTicketSchema = z.object({
  ticket: z.string(),
  expiresIn: z.number().int().positive(),
});

/** A rich-text ticket, which also names the room (one per document field and locale). */
export const richTextCollabTicketSchema = layoutCollabTicketSchema.extend({
  roomName: z.string(),
});

export const collabRouteTable = {
  layoutTicket: {
    method: "POST",
    path: "/api/collab/layout/ticket",
    response: layoutCollabTicketSchema,
  },
  richTextTicket: {
    method: "POST",
    path: "/api/collab/richtext/ticket",
    response: richTextCollabTicketSchema,
  },
} as const;

export type LayoutCollabTicketDto = z.infer<typeof layoutCollabTicketSchema>;
export type RichTextCollabTicketDto = z.infer<typeof richTextCollabTicketSchema>;
