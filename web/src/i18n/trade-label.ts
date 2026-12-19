// The offered trades are stored as their French name (WORKER_TRADES); only what is shown is translated.
// A trade typed by hand is shown as it is.
import { WORKER_TRADES } from '@erp/contract';
import { i18n } from '.';

const KEYS: Record<(typeof WORKER_TRADES)[number], 'mason' | 'formwork' | 'rebar' | 'labourer' | 'plantOperator' | 'electrician' | 'plumber' | 'tiler' | 'painter' | 'joiner' | 'waterproofer' | 'foreman'> = {
  'Maçon': 'mason',
  'Coffreur': 'formwork',
  'Ferrailleur': 'rebar',
  'Manœuvre': 'labourer',
  "Conducteur d'engin": 'plantOperator',
  'Électricien': 'electrician',
  'Plombier': 'plumber',
  'Carreleur': 'tiler',
  'Peintre': 'painter',
  'Menuisier': 'joiner',
  'Étancheur': 'waterproofer',
  "Chef d'équipe": 'foreman',
};

export function tradeLabel(trade: string): string {
  const key = (KEYS as Record<string, (typeof KEYS)[keyof typeof KEYS] | undefined>)[trade];
  return key ? i18n.t(`trades.${key}`, { ns: 'common' }) : trade;
}

/** The stored value for what was typed or picked: a shown name goes back to the offered trade. */
export function tradeValue(typed: string): string {
  return WORKER_TRADES.find((x) => tradeLabel(x) === typed.trim()) ?? typed;
}
