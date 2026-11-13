export function isUnsavedTranscriptError(error: unknown): boolean {
  return error instanceof Error && error.message.includes('UNSAVED_TRANSCRIPT');
}

/** An expired login cannot expose the previous desktop snapshot to the next account.
 * Unconfirmed text stays in the old workspace until exported or explicitly discarded.
 */
export async function resolveStartupAccount(verify: () => Promise<string | null>, clearDesktopSession: () => Promise<void>, clearStoredIdentity: () => Promise<void>): Promise<'authenticated' | 'signed-out' | 'preserve-transcript'> {
  if (await verify()) return 'authenticated';
  try { await clearDesktopSession(); }
  catch (error) { if (isUnsavedTranscriptError(error)) return 'preserve-transcript'; throw error; }
  // Clear both cached credentials and profile only after local captions are safe.
  await clearStoredIdentity();
  return 'signed-out';
}
