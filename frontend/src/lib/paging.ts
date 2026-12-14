/**
 * The next page added under the rows already shown, without repeats: a row that moved while the
 * pages were fetched (another person resolved one, say) would otherwise appear twice.
 */
export const appendPage = <T extends { id: string }>(shown: T[], page: T[]): T[] => {
  const seen = new Set(shown.map((row) => row.id));
  return [...shown, ...page.filter((row) => !seen.has(row.id))];
};
