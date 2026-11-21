// Paramètres › "Voix" (voice design §8, §8b, §9; plan voice slice 5 Part C). One voice per company: the owner
// picks Badr or Ghalia from two picture tiles (no reading needed), each with ▶ playing the pack's `voice.sample`
// in that voice; the chosen one carries the green tick; anyone else sees the chosen voice only. One language per
// user (Darija / French flags), every member but the shop phone. The owner also sees this month's voice spend
// against the cap. Nothing plays without a tap; a pack out of reach crosses out that ▶ and nothing else breaks.
import { companySetVoice, voiceSetLanguage, voiceStatus, type OpOutput } from '@erp/contract';
import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useOp, useOpMutation } from '../../api/query';
import { usePermissions } from '../../shell/context';
import { ErrorState, Loading } from '../../views/states/states';
import { loadPack, playable, type Pack, type VoiceKey } from '../../voice/pack';
import { createPlayer, type Player } from '../../voice/player';
import { buildScript, loadCatalogue } from '../../voice/script';
import { VoiceChatSetting } from '../../voice-chat/VoiceChatSetting';
import { isOfficeMember } from '../accueil/logic';
import './voice.css';

type Status = OpOutput<typeof voiceStatus>;
type Lang = Status['language'];

/** Test seams: where the pack manifest is fetched and how a clip is played. */
export interface VoiceDeps {
  fetchFn?: typeof fetch;
  makeAudio?: (url: string) => HTMLAudioElement;
}

export const VOICES: readonly VoiceKey[] = ['badr', 'ghalia'];
const LANGS: readonly Lang[] = ['ary', 'fr'];
/** The voices' own names (not translated). */
const NAME: Record<VoiceKey, string> = { badr: 'Badr', ghalia: 'Ghalia' };

/** The spend bar colour: green under 80 % of the cap, orange from 80 %, red at 100 %. */
export function spendLevel(spentMicroUsd: number, capMicroUsd: number): 'ok' | 'warn' | 'over' {
  if (capMicroUsd <= 0 || spentMicroUsd >= capMicroUsd) return 'over';
  return spentMicroUsd * 5 >= capMicroUsd * 4 ? 'warn' : 'ok';
}

const usd = (micro: number) => (micro / 1_000_000).toFixed(2).replace('.', ',');

/** Owner-only fields of voice.status (absent for everyone else). */
function ownerSpend(s: Status): { spent: number; cap: number } | null {
  return 'spentMicroUsd' in s ? { spent: s.spentMicroUsd, cap: s.capMicroUsd } : null;
}

// ---- pictures (inline SVG, no text needed to choose) --------------------------------------------------------

function ManPicture() {
  return (
    <svg className="mo-voice__pic" viewBox="0 0 64 64" aria-hidden="true">
      <circle cx="32" cy="22" r="12" />
      <path d="M10 60c0-13 10-21 22-21s22 8 22 21z" />
    </svg>
  );
}

function WomanPicture() {
  return (
    <svg className="mo-voice__pic" viewBox="0 0 64 64" aria-hidden="true">
      <path d="M17 34c0-16 6-24 15-24s15 8 15 24c-4 3-26 3-30 0z" />
      <circle cx="32" cy="23" r="10" className="mo-voice__face" />
      <path d="M8 60c2-12 12-20 24-20s22 8 24 20z" />
    </svg>
  );
}

function MoroccoFlag() {
  return (
    <svg className="mo-voice__flag" viewBox="0 0 60 40" aria-hidden="true">
      <rect width="60" height="40" fill="#c1272d" />
      <path d="M30 12l3.5 10.8-9.2-6.7h11.4l-9.2 6.7z" fill="none" stroke="#006233" strokeWidth="1.6" strokeLinejoin="round" />
    </svg>
  );
}

function FranceFlag() {
  return (
    <svg className="mo-voice__flag" viewBox="0 0 60 40" aria-hidden="true">
      <rect width="20" height="40" fill="#0055a4" />
      <rect x="20" width="20" height="40" fill="#ffffff" />
      <rect x="40" width="20" height="40" fill="#ef4135" />
    </svg>
  );
}

function Tick() {
  return (
    <svg className="mo-voice__tick" viewBox="0 0 24 24" aria-hidden="true">
      <circle cx="12" cy="12" r="11" />
      <path d="M6.5 12.5l3.5 3.5 7.5-8" fill="none" strokeWidth="2.5" strokeLinecap="round" strokeLinejoin="round" />
    </svg>
  );
}

function SpeakerIcon({ off }: { off: boolean }) {
  return (
    <svg className="mo-voice__speaker" viewBox="0 0 24 24" aria-hidden="true">
      <path d="M4 9h4l5-4v14l-5-4H4z" />
      {off ? <path d="M3 3l18 18" fill="none" strokeWidth="2" /> : <path d="M16 8.5a5 5 0 010 7M18.5 6a8.5 8.5 0 010 12" fill="none" strokeWidth="1.8" />}
    </svg>
  );
}

const PICTURE: Record<VoiceKey, () => ReactNode> = { badr: ManPicture, ghalia: WomanPicture };
const FLAG: Record<Lang, () => ReactNode> = { ary: MoroccoFlag, fr: FranceFlag };

// ---- sample player ------------------------------------------------------------------------------------------

/**
 * Plays `voice.sample` in a given voice and the user's language. One player for the card: a second ▶ stops the
 * first. A voice whose pack cannot be read is remembered as off (its ▶ crossed out). Never throws.
 */
function useSample(lang: Lang, deps: VoiceDeps) {
  const player = useRef<Player | null>(null);
  const packs = useRef(new Map<string, Promise<Pack>>());
  const [playing, setPlaying] = useState<VoiceKey | null>(null);
  const [off, setOff] = useState<ReadonlySet<VoiceKey>>(new Set());

  useEffect(() => () => player.current?.stop(), []);
  // back online: a crossed-out ▶ is offered again (the next tap reloads the pack)
  useEffect(() => {
    const back = () => setOff(new Set());
    window.addEventListener('online', back);
    return () => window.removeEventListener('online', back);
  }, []);

  async function play(voice: VoiceKey) {
    player.current ??= createPlayer(deps.makeAudio);
    if (playing === voice) {
      player.current.stop();
      setPlaying(null);
      return;
    }
    player.current.stop();
    setPlaying(voice);
    try {
      const key = `${voice}/${lang}`;
      let pack = packs.current.get(key);
      if (!pack) {
        pack = loadPack(voice, lang, deps.fetchFn);
        packs.current.set(key, pack);
        pack.catch(() => packs.current.delete(key));
      }
      const p = await pack;
      const clips = buildScript([{ kind: 'phrase', key: 'voice.sample' }], lang, loadCatalogue()).clips;
      if (clips.length === 0 || clips.some((id) => !p.has(id))) throw new Error('voice.sample is not in the pack');
      setOff((s) => (s.has(voice) ? new Set([...s].filter((x) => x !== voice)) : s));
      await player.current.play(await playable(clips.map((id) => p.url(id))));
    } catch {
      setOff((s) => new Set([...s, voice]));
    } finally {
      setPlaying((v) => (v === voice ? null : v));
    }
  }

  return { play, playing, off };
}

// ---- the card -----------------------------------------------------------------------------------------------

function Box({ title, desc, children }: { title: string; desc?: ReactNode; children?: ReactNode }) {
  return (
    <div className="o-settings__box mo-voice__box">
      <div className="o-settings__left" />
      <div className="o-settings__right">
        <div className="o-settings__title">{title}</div>
        {desc !== undefined && <div className="o-settings__desc">{desc}</div>}
        {children}
      </div>
    </div>
  );
}

function VoiceTiles({ status, owner, deps }: { status: Status; owner: boolean; deps: VoiceDeps }) {
  const { t } = useTranslation('parametres');
  const qc = useQueryClient();
  const setVoice = useOpMutation(companySetVoice);
  const sample = useSample(status.language, deps);
  const chosen = setVoice.isPending && setVoice.variables ? setVoice.variables.voice : status.voice;

  if (!owner) {
    const Pic = PICTURE[status.voice];
    return (
      <Box title={t('voice.voiceTitle')} desc={t('voice.voiceReadOnly')}>
        <div className="mo-voice__tiles">
          <div className="mo-voice__tile" role="img" aria-label={t(`voice.${status.voice}`)} data-chosen="true">
            <Pic />
            <Tick />
          </div>
        </div>
      </Box>
    );
  }

  const choose = (voice: VoiceKey) => {
    if (voice === status.voice || setVoice.isPending) return;
    setVoice.mutate({ voice }, { onSettled: () => void qc.invalidateQueries({ queryKey: [voiceStatus.name] }) });
  };

  return (
    <Box title={t('voice.voiceTitle')} desc={t('voice.voiceHelp')}>
      <div className="mo-voice__tiles">
        {VOICES.map((v) => {
          const Pic = PICTURE[v];
          const isOff = sample.off.has(v);
          const name = t(`voice.${v}`);
          return (
            <div key={v} className="mo-voice__cell">
              <button type="button" className="mo-voice__tile" aria-pressed={chosen === v} aria-label={name} data-chosen={chosen === v} onClick={() => choose(v)}>
                <Pic />
                {chosen === v && <Tick />}
              </button>
              <button
                type="button"
                className="o-btn o-btn--secondary mo-voice__play"
                aria-label={t(sample.playing === v ? 'voice.stopListen' : 'voice.listen', { name: NAME[v] })}
                data-off={isOff}
                title={isOff ? t('voice.packOff') : undefined}
                onClick={() => void sample.play(v)}
              >
                {isOff ? <SpeakerIcon off /> : sample.playing === v ? <span className="mo-voice__stop" aria-hidden="true" /> : <span className="mo-voice__triangle" aria-hidden="true" />}
              </button>
            </div>
          );
        })}
      </div>
      {setVoice.isError && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {t('voice.saveError')}
        </div>
      )}
    </Box>
  );
}

function LanguageTiles({ status }: { status: Status }) {
  const { t } = useTranslation('parametres');
  const qc = useQueryClient();
  const setLang = useOpMutation(voiceSetLanguage);
  const chosen = setLang.isPending && setLang.variables ? setLang.variables.language : status.language;
  const choose = (language: Lang) => {
    if (language === status.language || setLang.isPending) return;
    setLang.mutate({ language }, { onSettled: () => void qc.invalidateQueries({ queryKey: [voiceStatus.name] }) });
  };
  return (
    <Box title={t('voice.languageTitle')} desc={t('voice.languageHelp')}>
      <div className="mo-voice__tiles">
        {LANGS.map((l) => {
          const Flag = FLAG[l];
          return (
            <button key={l} type="button" className="mo-voice__tile mo-voice__tile--flag" aria-pressed={chosen === l} aria-label={t(`voice.${l}`)} data-chosen={chosen === l} onClick={() => choose(l)}>
              <Flag />
              {chosen === l && <Tick />}
            </button>
          );
        })}
      </div>
      {setLang.isError && (
        <div className="o-settings__desc mo-voice__error" role="alert">
          {t('voice.saveError')}
        </div>
      )}
    </Box>
  );
}

function SpendBar({ spent, cap }: { spent: number; cap: number }) {
  const { t } = useTranslation('parametres');
  const pct = cap > 0 ? Math.min(100, Math.round((spent / cap) * 100)) : 100;
  const level = spendLevel(spent, cap);
  return (
    <Box title={t('voice.spendTitle')} desc={t('voice.spendAmount', { spent: usd(spent), cap: usd(cap) })}>
      <div className="mo-voice__bar" role="meter" aria-label={t('voice.spendLabel')} aria-valuemin={0} aria-valuemax={100} aria-valuenow={pct} data-level={level}>
        <div className="mo-voice__bar-fill" style={{ inlineSize: `${pct}%` }} />
      </div>
    </Box>
  );
}

/** The "Voix" section of the settings page. `deps` only for tests (pack fetch, audio). */
export function VoiceSection({ deps = {} }: { deps?: VoiceDeps }) {
  const { t } = useTranslation('parametres');
  const granted = usePermissions();
  const q = useOp(voiceStatus, {});
  let body: ReactNode;
  if (q.isPending) body = <Loading rows={2} />;
  else if (q.isError) body = <ErrorState error={q.error} onRetry={() => void q.refetch()} />;
  else {
    const spend = ownerSpend(q.data);
    body = (
      <>
        <VoiceTiles status={q.data} owner={spend !== null} deps={deps} />
        {isOfficeMember(granted) && <LanguageTiles status={q.data} />}
        {spend && <SpendBar spent={spend.spent} cap={spend.cap} />}
        <VoiceChatSetting />
      </>
    );
  }
  return (
    <section className="o-settings__section mo-voice" aria-labelledby="settings-voice">
      <h2 className="o-settings__h2" id="settings-voice">
        {t('voice.title')}
      </h2>
      <div className="o-settings__boxes">{body}</div>
    </section>
  );
}
