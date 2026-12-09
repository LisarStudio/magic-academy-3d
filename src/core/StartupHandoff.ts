/**
 * Keeps optional scenery warming in parallel with first-level preparation,
 * without making the loading transition wait for it. Essential gameplay work
 * still propagates errors to the caller.
 */
export async function prepareStartupHandoff(
  prepareEssential: () => Promise<void>,
  prepareOptional: () => Promise<void>,
  onOptionalError: (error: unknown) => void,
): Promise<void> {
  try {
    void prepareOptional().catch(onOptionalError);
  } catch (error) {
    onOptionalError(error);
  }
  await prepareEssential();
}
