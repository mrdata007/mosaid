// Illustrations for the install guide: generic phone and browser shapes drawn here (no photo, no store or browser
// logo, no copy of a real screen), the exact button ringed in indigo with its step number, and a last frame with
// the real Mosaid icon on a home screen. Colours come from CSS variables (install.css) so the dark theme works.
// RTL: text and lists mirror (mx), the browser's own buttons stay where the browser puts them, the logo never flips.
import type { ReactNode } from 'react';

export type ArtKind = 'ios-bar' | 'ios-sheet' | 'ios-add' | 'top-bar' | 'dropdown' | 'dialog' | 'samsung-bar' | 'samsung-sheet' | 'home';

interface ArtProps {
  kind: ArtKind;
  n?: number;
  /** the text of the highlighted button, already translated */
  label?: string;
  appName?: string;
  rtl: boolean;
}

const W = 240;
const H = 290;
const BRAND = '#3B2BF5';
const M_PATH =
  'M0.0,52.0 L0.0,30.0 A30.0,30.0 0 0 1 50.0000,7.6393 A30.0,30.0 0 0 1 100.0,30.0 L100.0,31.0 C100.0,65.0 92.0,69.4 69.0,71.0 C78.0,63.4 80.0,59.0 80.0,50.0 L80.0,30.0 A10.0,10.0 0 0 0 60.0,30.0 L60.0,52.0 A10.0,10.0 0 0 1 40.0,52.0 L40.0,30.0 A10.0,10.0 0 0 0 20.0,30.0 L20.0,52.0 A10.0,10.0 0 0 1 0.0,52.0 Z';

/** The Mosaid app icon (brand/logo/mosaid_app_icon.svg: white "m" on indigo), size s at (x, y). Never mirrored. */
function Icon({ x, y, s }: { x: number; y: number; s: number }) {
  const k = (s * 0.6) / 100;
  return (
    <g>
      <rect x={x} y={y} width={s} height={s} rx={s * 0.23} fill={BRAND} />
      <path d={M_PATH} fill="#fff" transform={`translate(${x + s * 0.2} ${y + s * 0.277}) scale(${k})`} />
    </g>
  );
}

function Badge({ cx, cy, n }: { cx: number; cy: number; n?: number }) {
  if (n === undefined) return null;
  return (
    <g>
      <circle cx={cx} cy={cy} r={12} fill={BRAND} stroke="#fff" strokeWidth={2} />
      <text x={cx} y={cy + 5} textAnchor="middle" fontSize={15} fontWeight={700} fill="#fff">{n}</text>
    </g>
  );
}

/** The indigo ring round the button to touch. */
function Ring({ x, y, w, h, r = 10 }: { x: number; y: number; w: number; h: number; r?: number }) {
  return <rect x={x - 5} y={y - 5} width={w + 10} height={h + 10} rx={r + 4} fill="none" stroke={BRAND} strokeWidth={4} />;
}

function Frame({ children }: { children: ReactNode }) {
  return (
    <>
      <rect x={10} y={4} width={220} height={282} rx={32} className="ig-body" />
      <rect x={18} y={12} width={204} height={266} rx={25} className="ig-screen" />
      <rect x={100} y={18} width={40} height={9} rx={4.5} className="ig-body" />
      {children}
    </>
  );
}

function PageLines({ y = 60 }: { y?: number }) {
  return (
    <g className="ig-line">
      <rect x={34} y={y} width={90} height={12} rx={6} className="ig-ink" />
      <rect x={34} y={y + 26} width={172} height={9} rx={4.5} />
      <rect x={34} y={y + 44} width={150} height={9} rx={4.5} />
      <rect x={34} y={y + 62} width={162} height={9} rx={4.5} />
      <rect x={34} y={y + 90} width={172} height={46} rx={10} />
    </g>
  );
}

// Glyphs (generic shapes, drawn here)
function ShareGlyph({ x, y, hi }: { x: number; y: number; hi?: boolean }) {
  return (
    <g className={hi ? 'ig-glyph ig-glyph--hi' : 'ig-glyph'} transform={`translate(${x - 9} ${y - 11})`} fill="none" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
      <path d="M9 14V2M4.5 6.5L9 2l4.5 4.5" />
      <path d="M3 10v9a2 2 0 0 0 2 2h8a2 2 0 0 0 2-2v-9" transform="translate(0 -1)" />
    </g>
  );
}
function DotsGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g className="ig-glyph ig-glyph--fill">
      <circle cx={x} cy={y - 7} r={2.6} />
      <circle cx={x} cy={y} r={2.6} />
      <circle cx={x} cy={y + 7} r={2.6} />
    </g>
  );
}
function MenuGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g className="ig-glyph" strokeWidth={2.6} strokeLinecap="round" fill="none">
      <path d={`M${x - 9} ${y - 7}h18M${x - 9} ${y}h18M${x - 9} ${y + 7}h18`} />
    </g>
  );
}
function PlusGlyph({ x, y }: { x: number; y: number }) {
  return (
    <g className="ig-glyph" fill="none" strokeWidth={2.2} strokeLinecap="round">
      <rect x={x - 9} y={y - 9} width={18} height={18} rx={4} />
      <path d={`M${x} ${y - 4}v8M${x - 4} ${y}h8`} />
    </g>
  );
}
function Placeholder({ x, y, w, rtl, mx }: { x: number; y: number; w: number; rtl: boolean; mx: (v: number) => number }) {
  return <rect x={rtl ? mx(x) - w : x} y={y} width={w} height={9} rx={4.5} className="ig-line-fill" />;
}

export function InstallArt({ kind, n, label = '', appName = 'Mosaid', rtl }: ArtProps) {
  const mx = (v: number) => (rtl ? W - v : v);
  const anchor = 'start'; // with direction=rtl, SVG "start" is the right edge
  const dir = rtl ? 'rtl' : 'ltr';

  /** A row of a list: glyph, then text; or a grey bar when it is not the one to touch. */
  const row = (y: number, text: string | null, glyph: ReactNode, num?: number) => (
    <g>
      <rect x={30} y={y} width={180} height={30} rx={9} className={text ? 'ig-row ig-row--hi' : 'ig-row'} />
      {text && <Ring x={30} y={y} w={180} h={30} r={9} />}
      {text ? (
        <>
          {glyph}
          <text x={mx(62)} y={y + 20} textAnchor={anchor} direction={dir} fontSize={11.5} fontWeight={700} className="ig-text">{text}</text>
        </>
      ) : (
        <>
          <circle cx={mx(46)} cy={y + 15} r={7} className="ig-line-fill" />
          <Placeholder x={62} y={y + 10.5} w={84} rtl={rtl} mx={mx} />
        </>
      )}
      {text && <Badge cx={mx(206)} cy={y - 2} n={num} />}
    </g>
  );

  let body: ReactNode;
  switch (kind) {
    case 'ios-bar':
      body = (
        <>
          <PageLines />
          <rect x={30} y={216} width={180} height={26} rx={13} className="ig-row" />
          <rect x={64} y={226} width={112} height={7} rx={3.5} className="ig-line-fill" />
          <g className="ig-glyph" fill="none" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
            <path d="M52 254l-6 8 6 8" />
            <path d="M86 254l6 8-6 8" />
            <path d="M160 253h14a2 2 0 0 1 2 2v16a2 2 0 0 1-2 2h-14a2 2 0 0 1-2-2v-16a2 2 0 0 1 2-2z" />
            <rect x={188} y={254} width={16} height={16} rx={3} />
          </g>
          <Ring x={106} y={248} w={28} h={30} />
          <ShareGlyph x={120} y={262} hi />
          <Badge cx={140} cy={246} n={n} />
        </>
      );
      break;
    case 'ios-sheet':
      body = (
        <>
          <PageLines />
          <rect x={18} y={12} width={204} height={266} rx={25} className="ig-dim" />
          <path d="M18 108a25 25 0 0 1 25-25h154a25 25 0 0 1 25 25v145a25 25 0 0 1-25 25H43a25 25 0 0 1-25-25z" className="ig-sheet" />
          <rect x={104} y={92} width={32} height={4} rx={2} className="ig-line-fill" />
          {row(110, null, null)}
          {row(148, null, null)}
          {row(186, label, <PlusGlyph x={mx(46)} y={201} />, n)}
          {row(224, null, null)}
        </>
      );
      break;
    case 'ios-add':
      body = (
        <>
          <rect x={18} y={40} width={204} height={238} rx={25} className="ig-sheet" />
          <Placeholder x={34} y={66} w={44} rtl={rtl} mx={mx} />
          <Ring x={(rtl ? 34 : 150)} y={56} w={56} h={26} r={13} />
          <rect x={(rtl ? 34 : 150)} y={56} width={56} height={26} rx={13} fill={BRAND} />
          <text x={(rtl ? 34 : 150) + 28} y={74} textAnchor="middle" direction={dir} fontSize={11.5} fontWeight={700} fill="#fff">{label}</text>
          <Badge cx={(rtl ? 34 : 150) + (rtl ? 0 : 56)} cy={52} n={n} />
          <rect x={30} y={104} width={180} height={64} rx={12} className="ig-row" />
          <Icon x={rtl ? 210 - 16 - 40 : 46} y={116} s={40} />
          <text x={mx(98)} y={142} textAnchor={anchor} direction={dir} fontSize={14} fontWeight={700} className="ig-text">{appName}</text>
          <rect x={30} y={182} width={180} height={34} rx={12} className="ig-row" />
          <Placeholder x={46} y={195} w={110} rtl={rtl} mx={mx} />
        </>
      );
      break;
    case 'top-bar':
      body = (
        <>
          <rect x={18} y={34} width={204} height={36} className="ig-row" />
          <rect x={30} y={42} width={140} height={20} rx={10} className="ig-screen" />
          <rect x={44} y={49} width={80} height={6} rx={3} className="ig-line-fill" />
          <Ring x={186} y={40} w={24} h={24} />
          <DotsGlyph x={198} y={52} />
          <Badge cx={186} cy={36} n={n} />
          <PageLines y={96} />
        </>
      );
      break;
    case 'dropdown':
      body = (
        <>
          <rect x={18} y={34} width={204} height={36} className="ig-row" />
          <DotsGlyph x={198} y={52} />
          <PageLines y={96} />
          <rect x={18} y={70} width={204} height={208} className="ig-dim" />
          <rect x={26} y={44} width={188} height={184} rx={14} className="ig-sheet ig-shadow" />
          {row(54, null, null)}
          {row(88, null, null)}
          {row(122, label, <PlusGlyph x={mx(46)} y={137} />, n)}
          {row(156, null, null)}
          {row(190, null, null)}
        </>
      );
      break;
    case 'dialog':
      body = (
        <>
          <PageLines />
          <rect x={18} y={12} width={204} height={266} rx={25} className="ig-dim" />
          <rect x={30} y={84} width={180} height={128} rx={18} className="ig-sheet ig-shadow" />
          <Icon x={rtl ? 210 - 16 - 36 : 46} y={100} s={36} />
          <text x={mx(94)} y={124} textAnchor={anchor} direction={dir} fontSize={14} fontWeight={700} className="ig-text">{appName}</text>
          <Placeholder x={46} y={150} w={120} rtl={rtl} mx={mx} />
          <Placeholder x={46} y={164} w={90} rtl={rtl} mx={mx} />
          <Placeholder x={rtl ? 150 : 46} y={192} w={40} rtl={false} mx={mx} />
          <Ring x={rtl ? 46 : 130} y={182} w={64} h={26} r={13} />
          <rect x={rtl ? 46 : 130} y={182} width={64} height={26} rx={13} fill={BRAND} />
          <text x={(rtl ? 46 : 130) + 32} y={200} textAnchor="middle" direction={dir} fontSize={11.5} fontWeight={700} fill="#fff">{label}</text>
          <Badge cx={(rtl ? 46 : 130) + (rtl ? 64 : 0)} cy={178} n={n} />
        </>
      );
      break;
    case 'samsung-bar':
      body = (
        <>
          <PageLines />
          <rect x={18} y={236} width={204} height={42} className="ig-row" />
          <g className="ig-glyph" fill="none" strokeWidth={2.4} strokeLinecap="round" strokeLinejoin="round">
            <path d="M48 250l-6 7 6 7" />
            <path d="M82 250l6 7-6 7" />
            <path d="M118 249l9 8-9 8-9-8z" />
            <rect x={146} y={250} width={14} height={14} rx={3} />
          </g>
          <Ring x={180} y={242} w={28} h={30} />
          <MenuGlyph x={194} y={257} />
          <Badge cx={210} cy={240} n={n} />
        </>
      );
      break;
    case 'samsung-sheet':
      body = (
        <>
          <PageLines />
          <rect x={18} y={12} width={204} height={266} rx={25} className="ig-dim" />
          <path d="M18 108a25 25 0 0 1 25-25h154a25 25 0 0 1 25 25v145a25 25 0 0 1-25 25H43a25 25 0 0 1-25-25z" className="ig-sheet" />
          {row(100, null, null)}
          {row(138, null, null)}
          {row(176, label, <PlusGlyph x={mx(46)} y={191} />, n)}
          {row(214, null, null)}
        </>
      );
      break;
    case 'home':
      body = (
        <>
          <rect x={18} y={12} width={204} height={266} rx={25} className="ig-wall" />
          {Array.from({ length: 16 }, (_, i) => {
            const c = i % 4;
            const r = Math.floor(i / 4);
            if (r === 1 && c === 2) return null;
            return <rect key={i} x={32 + c * 46} y={50 + r * 56} width={36} height={36} rx={9} className="ig-app" />;
          })}
          <circle cx={32 + 2 * 46 + 18} cy={50 + 56 + 18} r={26} fill="none" stroke={BRAND} strokeWidth={3.5} />
          <Icon x={32 + 2 * 46} y={50 + 56} s={36} />
          <text x={32 + 2 * 46 + 18} y={50 + 56 + 54} textAnchor="middle" fontSize={9.5} fontWeight={700} className="ig-wall-text">{appName}</text>
          <rect x={30} y={258} width={180} height={14} rx={7} className="ig-app" />
        </>
      );
      break;
  }

  return (
    <svg className="mo-install__art" viewBox={`0 0 ${W} ${H}`} role="img" aria-label={label || appName} focusable="false">
      <Frame>{body}</Frame>
    </svg>
  );
}
