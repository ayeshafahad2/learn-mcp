import { env } from "cloudflare:workers";
import { z } from "zod";
import type { Identity } from "./identity";

export const NOTE_CATEGORIES = ["call", "meeting", "email", "other"] as const;

export type NoteCategory = (typeof NOTE_CATEGORIES)[number];

export const noteIdSchema = z
  .string()
  .regex(/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i, "Expected a UUID such as 7c9e6679-7425-40de-944b-e07fc1f90ae7")
  .describe("The note's UUID, copied from create_note or list_notes.");

const noteTextSchema = z
  .string()
  .min(1, "Note text must not be empty.")
  .max(2000, "Note text must be 2000 characters or fewer.")
  .describe("What was noted, for example 'Called Ali at Karachi Foods; send price list Friday'.");

export const noteSchema = z.object({
  id: noteIdSchema,
  text: noteTextSchema,
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string().datetime(),
});

export type Note = z.infer<typeof noteSchema>;

const noteSummarySchema = z.object({
  id: noteIdSchema,
  preview: z.string().describe("The first 120 characters of the note, with an ellipsis when truncated."),
  category: z.enum(NOTE_CATEGORIES),
  createdAt: z.string().datetime(),
});

export type NoteSummary = z.infer<typeof noteSummarySchema>;

export const createNoteInputSchema = z.object({
  text: noteTextSchema,
  category: z
    .enum(NOTE_CATEGORIES)
    .default("other")
    .describe("Where the note came from. Defaults to 'other' when the user does not say."),
});

export const getNoteInputSchema = z.object({
  id: noteIdSchema,
});

export const listNotesInputSchema = z.object({
  limit: z
    .number()
    .int()
    .min(1)
    .max(50)
    .default(20)
    .describe("Maximum number of notes to return. Defaults to 20, hard cap 50."),
  cursor: z
    .string()
    .optional()
    .describe("Paste the nextCursor from a previous list_notes call to fetch the next page. Omit for the first page."),
});

export const deleteNoteInputSchema = z.object({
  id: noteIdSchema,
});

export const noteOutputSchema = z.object({ note: noteSchema });
export const listOutputSchema = z.object({
  notes: z.array(noteSummarySchema),
  count: z.number().int(),
  nextCursor: z.string().describe("Pass to the next list_notes call; an empty string means there are no more notes."),
});
export const deleteOutputSchema = z.object({
  id: noteIdSchema,
  deleted: z.literal(true),
});

const PREVIEW_LENGTH = 120;

function keyPrefix(identity: Identity): string {
  return `org:${identity.orgId}:user:${identity.userId}:`;
}

function noteKey(identity: Identity, note: Note): string {
  const descendingTime = String(9_999_999_999_999 - Date.parse(note.createdAt)).padStart(13, "0");
  return `${keyPrefix(identity)}note:${descendingTime}:${note.id}`;
}

function idIndexKey(identity: Identity, id: string): string {
  return `${keyPrefix(identity)}id:${id}`;
}

export async function createNote(identity: Identity, text: string, category: NoteCategory): Promise<Note> {
  const note: Note = {
    id: crypto.randomUUID(),
    text,
    category,
    createdAt: new Date().toISOString(),
  };
  await env.NOTES.put(noteKey(identity, note), JSON.stringify(note));
  await env.NOTES.put(idIndexKey(identity, note.id), noteKey(identity, note));
  return note;
}

export async function getNote(identity: Identity, id: string): Promise<Note | undefined> {
  const key = await env.NOTES.get(idIndexKey(identity, id));
  if (!key) return undefined;
  return (await env.NOTES.get<Note>(key, "json")) ?? undefined;
}

export async function listNotes(
  identity: Identity,
  limit: number,
  cursor?: string,
): Promise<z.infer<typeof listOutputSchema>> {
  const page = await env.NOTES.list({ prefix: `${keyPrefix(identity)}note:`, limit, cursor });
  const notes = await Promise.all(
    page.keys.map(async (key) => env.NOTES.get<Note>(key.name, "json")),
  );
  const summaries: NoteSummary[] = notes
    .filter((note): note is Note => note !== null)
    .map((note) => ({
      id: note.id,
      preview:
        note.text.length > PREVIEW_LENGTH
          ? `${note.text.slice(0, PREVIEW_LENGTH - 3)}...`
          : note.text,
      category: note.category,
      createdAt: note.createdAt,
    }));
  return {
    notes: summaries,
    count: summaries.length,
    nextCursor: page.list_complete ? "" : (page.cursor ?? ""),
  };
}

export async function deleteNote(identity: Identity, id: string): Promise<boolean> {
  const key = await env.NOTES.get(idIndexKey(identity, id));
  if (!key) return false;
  await env.NOTES.delete(key);
  await env.NOTES.delete(idIndexKey(identity, id));
  return true;
}
