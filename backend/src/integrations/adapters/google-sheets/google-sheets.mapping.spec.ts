import { describe, expect, it } from 'vitest';
import { readHeader, toImportedRecord, type FieldMap } from './google-sheets.mapping';

const columns = readHeader(['Full Name', 'Email', 'Phone', 'Budget']);
const map: FieldMap = { fullName: 'Full Name', email: 'Email', phone: 'Phone', maxBudget: 'Budget' };
const record = (budget: string) => toImportedRecord(['Liam Carter', 'liam@example.com', '+17375550109', budget], 3, 'google-sheets:x:0', columns, map)!;

describe('Google Sheets budgets', () => {
  it('one Budget column holding a range fills both ends, millions included', () => {
    expect(record('$1,000,000 - $1,500,000')).toMatchObject({ minBudget: 1_000_000, maxBudget: 1_500_000 });
    expect(record('$1,000,000 - $1,500,000').warnings).toBeUndefined();
  });

  it('a single amount in the Budget column is the max only, as before', () => {
    expect(record('$750,000')).toMatchObject({ minBudget: null, maxBudget: 750_000 });
  });

  it('a negative amount or another currency comes with a warning for review', () => {
    expect(record('-50000')).toMatchObject({ maxBudget: null, warnings: ['Budget: "-50000" is a negative amount, so the budget was left empty'] });
    expect(record('£500,000')).toMatchObject({ maxBudget: 500_000, warnings: ['Budget: "£500,000" is not in dollars (£); saved as the same number without converting'] });
  });
});
