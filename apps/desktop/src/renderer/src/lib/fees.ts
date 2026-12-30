import { formatMoney, type Millimes, parseAmount } from '@dcm/shared';
import { MAX_FEE } from '../../../shared/procedures';
import type { FieldMessage } from './validation';

/** The amount typed in dinars: null when nothing is typed, or when it cannot be used. */
export function readFee(text: string): { amount: Millimes | null; error?: FieldMessage } {
  if (!text.trim()) return { amount: null };
  let amount: Millimes;
  try {
    amount = parseAmount(text);
  } catch {
    return { amount: null, error: { key: 'validation.amount' } };
  }
  if (amount < 0) return { amount: null, error: { key: 'validation.amount' } };
  if (amount > MAX_FEE) return { amount: null, error: { key: 'validation.amountMax' } };
  return { amount };
}

/** Written so that parseAmount() reads the same amount back. */
export const feeText = (fee: Millimes | null) =>
  fee === null ? '' : formatMoney(fee, 'fr-TN', { withSymbol: false });
