import { moneyText } from './moneyText'

/** CFA amount as the billing screens show it — shared by billing Vitest files. */
export const inFrancs = (amount: number): string => moneyText(amount, 'XOF')
