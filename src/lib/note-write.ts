// Share one ordering across Next route bundles without nesting store queues.
const state = globalThis as typeof globalThis & { pageDockNoteWrite?: Promise<void> };
export function serializeNotes<T>(operation: () => Promise<T>) {
  const result = (state.pageDockNoteWrite ?? Promise.resolve()).then(operation);
  state.pageDockNoteWrite = result.then(() => undefined, () => undefined);
  return result;
}
