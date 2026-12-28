/**
 * Run every cleanup, last registered first, even when one fails, and report
 * all failures: one error as itself, several as an AggregateError.
 */
export async function runCleanups(cleanups: Array<() => Promise<unknown>>, what: string): Promise<void> {
  const errors: unknown[] = [];
  for (const cleanup of [...cleanups].reverse()) {
    try {
      await cleanup();
    } catch (error) {
      errors.push(error);
    }
  }
  if (errors.length === 1) throw errors[0];
  if (errors.length > 1) throw new AggregateError(errors, `Cleaning up after ${what} failed`);
}
