export interface TelnyxAccount {
  configured: boolean;
  checkedAt: string;
  email: string | null;
  keyEnding: string | null;
  fromNumber: string | null;
  numbers: {number: string; status: string; connection: string | null; demo: boolean}[];
  balance: {balance: number; available: number | null; creditLimit: number | null; pending: number | null; currency: string} | null;
  autoRecharge: {enabled: boolean; threshold: number; amount: number; method: string | null} | null;
  lowBalance: number;
  errors: string[];
}

export const PAYMENT_METHOD: Record<string, string> = {credit_paypal: 'Card or PayPal', ach: 'Bank (ACH)'};

/** "+12892687634" as "+1 289 268 7634". */
export const phone = (n: string) => {
  const m = /^\+1(\d{3})(\d{3})(\d{4})$/.exec(n);
  return m ? `+1 ${m[1]} ${m[2]} ${m[3]}` : n;
};
