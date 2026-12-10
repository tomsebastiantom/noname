/**
 * Initials avatars (owner decision #3, 2026-12-09): initials now, picture upload later.
 *
 * Deterministic on purpose — the same person must render the same mark on the account page, a team drawer and every
 * reload. The seed is the identity itself, never a random value or a server field the account page does not have yet.
 * No storage, no network, no `<img>`: the L60 avatar lane will replace this behind the same component.
 */
export interface InitialsIdentity {
  displayName?: string | null;
  email?: string | null;
}

function firstLetter(value: string): string {
  const match = /[\p{L}\p{N}]/u.exec(value);
  return match ? match[0].toUpperCase() : "";
}

/**
 * The two-character mark for a person.
 *
 * A name gives first + last word initials ("Ada Lovelace" → "AL"); a single word gives its first two letters; no name
 * falls back to the email's first two characters; no identity at all is "?", an honest "we do not know who this is".
 */
export function initialsFromIdentity(identity: InitialsIdentity): string {
  const name = identity.displayName?.trim() ?? "";
  if (name) {
    const words = name.split(/\s+/).filter(Boolean);
    if (words.length >= 2) {
      return `${firstLetter(words[0] ?? "")}${firstLetter(words[words.length - 1] ?? "")}`;
    }
    const word = words[0] ?? "";
    const letters = [...word].filter((character) => /[\p{L}\p{N}]/u.test(character));
    return letters
      .slice(0, 2)
      .map((character) => character.toUpperCase())
      .join("");
  }

  const email = identity.email?.trim() ?? "";
  if (email) {
    const local = email.split("@")[0] ?? "";
    return [...local]
      .filter((character) => /[\p{L}\p{N}]/u.test(character))
      .slice(0, 2)
      .map((character) => character.toUpperCase())
      .join("");
  }

  return "?";
}

/**
 * A deterministic background/foreground pair for an avatar.
 *
 * A palette (not a computed hue) keeps the contrast legible and the set finite. The index is a small string hash, so
 * the colour is stable across renders and reloads without being stored.
 */
const AVATAR_TONES = [
  "bg-sky-100 text-sky-900",
  "bg-emerald-100 text-emerald-900",
  "bg-amber-100 text-amber-900",
  "bg-violet-100 text-violet-900",
  "bg-rose-100 text-rose-900",
  "bg-teal-100 text-teal-900",
] as const;

export function initialsTone(seed: string): string {
  let hash = 0;
  for (let index = 0; index < seed.length; index += 1) {
    hash = (hash * 31 + seed.charCodeAt(index)) % 100_003;
  }
  return AVATAR_TONES[hash % AVATAR_TONES.length] ?? AVATAR_TONES[0];
}
