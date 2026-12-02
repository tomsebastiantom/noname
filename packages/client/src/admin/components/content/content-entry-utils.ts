export function newEntryCardDescription(
  contentType: string,
  entryCount: number,
  isNewEntry: boolean,
): string {
  if (isNewEntry && entryCount > 0) {
    return `Create a ${contentType} entry`;
  }
  const entryState = entryCount === 0 ? "no entries yet" : "new entry";
  return `Content type ${contentType} — ${entryState}.`;
}
