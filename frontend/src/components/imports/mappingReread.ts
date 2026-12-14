import type { ColumnMapping } from '../../utils/fileImportApi';

/** A mapping as a comparable string: the same pairs in any order are the same mapping. */
export const mappingKey = (columns: ColumnMapping[]): string =>
  JSON.stringify([...columns].sort((a, b) => `${a.fieldKey}\u0000${a.target}`.localeCompare(`${b.fieldKey}\u0000${b.target}`)));

/**
 * Whether the file should be read again on its own under the mapping `key`: only when the server
 * has not read it under that mapping yet, and the last try under it did not fail. A failed mapping
 * waits for the owner (Retry, or another change): retrying it by itself would upload the whole
 * file again and again.
 */
export const shouldAutoReread = (key: string, previewed: string, failed: string | null): boolean =>
  key !== previewed && key !== failed;
