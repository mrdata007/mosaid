// One small picture per industry (16-unit line icons, currentColor), for the "Votre métier" tiles.
import type { CompanyIndustry } from '@erp/contract';
import type { ReactElement } from 'react';
import { base, stroke } from '../views/icons-shell';

const SHAPES: Record<CompanyIndustry, ReactElement> = {
  negoce_distribution: (
    <>
      <path {...stroke} d="M2 5.5l6-3 6 3v7l-6 3-6-3z" />
      <path {...stroke} d="M2 5.5l6 3 6-3M8 8.5v7" />
    </>
  ),
  btp_gros_oeuvre: (
    <>
      <path {...stroke} d="M2 14h12M3.5 14V8l4.5-3 4.5 3v6" />
      <path {...stroke} d="M6.5 14v-3h3v3M8 2v3" />
    </>
  ),
  btp_second_oeuvre: (
    <>
      <path {...stroke} d="M3 3h10v4H3zM8 7v3" />
      <path {...stroke} d="M7 10h2v4H7z" />
    </>
  ),
  charpente_metallique: (
    <>
      <path {...stroke} d="M1.5 13L8 3l6.5 10zM4.8 8h6.4M3.2 10.5h9.6" />
    </>
  ),
  menuiserie: (
    <>
      <path {...stroke} d="M3 13.5l8-8 2 2-8 8H3z" />
      <path {...stroke} d="M9.5 4l1.5-1.5 2.5 2.5L12 6.5" />
    </>
  ),
  peinture: (
    <>
      <path {...stroke} d="M3 2.5h8v4H3zM11 4.5h2v4H8v2" />
      <path {...stroke} d="M7 10.5h2v3.5H7z" />
    </>
  ),
  atelier_fabrication: (
    <>
      <circle {...stroke} cx="8" cy="8" r="2.2" />
      <path {...stroke} d="M8 1.8v2M8 12.2v2M1.8 8h2M12.2 8h2M3.6 3.6L5 5M11 11l1.4 1.4M12.4 3.6L11 5M5 11l-1.4 1.4" />
    </>
  ),
  transport_logistique: (
    <>
      <path {...stroke} d="M1.5 4h8v7h-8zM9.5 6.5h3l2 2.2V11h-5z" />
      <circle {...stroke} cx="4.5" cy="12" r="1.4" />
      <circle {...stroke} cx="11.7" cy="12" r="1.4" />
    </>
  ),
  services: (
    <>
      <circle {...stroke} cx="8" cy="5" r="2.5" />
      <path {...stroke} d="M3 14c0-3 2.2-5 5-5s5 2 5 5" />
    </>
  ),
  agroalimentaire: (
    <>
      <path {...stroke} d="M8 14V6M8 9c-3 0-4.5-2-4.5-4.5C6.5 4.5 8 6 8 9zM8 7c0-2.5 1.5-4 4.5-4C12.5 6 11 7 8 7z" />
    </>
  ),
  commerce_detail: (
    <>
      <path {...stroke} d="M2 6l1-3.5h10L14 6M2 6v8h12V6M2 6c0 1.5 1.3 2 2 2s2-.5 2-2c0 1.500 1.300 2 2 2s2-.5 2-2c0 1.500.8 2 2 2" />
    </>
  ),
  autre: (
    <>
      <circle cx="3.5" cy="8" r="1.3" fill="currentColor" />
      <circle cx="8" cy="8" r="1.3" fill="currentColor" />
      <circle cx="12.5" cy="8" r="1.3" fill="currentColor" />
    </>
  ),
};

export function IndustryIcon({ industry }: { industry: CompanyIndustry }) {
  return <svg {...base} className="mo-industry__svg">{SHAPES[industry]}</svg>;
}
