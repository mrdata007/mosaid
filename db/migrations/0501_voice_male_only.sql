-- 0501: one voice only. The female read-aloud voice ('ghalia') is removed from the product; the male
-- voice (key 'badr', shown to people as "Said") is the only one. The key is kept so no data or file
-- is renamed.
--
-- 1. Every company is set to 'badr' (the audit trigger records the change).
-- 2. companies.voice may only be 'badr' (the default stays 'badr').
-- 3. voice_name_clips.voice may only be 'badr' for NEW rows. The constraint is NOT VALID: any old
--    'ghalia' cache row stays as it is (nothing is deleted); it is never read again because every
--    lookup now asks for 'badr'.
-- 4. app.set_company_voice and app._voice_name_hash accept 'badr' only (bodies as 0110 / 0111 otherwise).

UPDATE public.companies SET voice = 'badr' WHERE voice <> 'badr';

ALTER TABLE public.companies DROP CONSTRAINT companies_voice_check;
ALTER TABLE public.companies ADD CONSTRAINT companies_voice_check CHECK (voice = 'badr');

ALTER TABLE public.voice_name_clips DROP CONSTRAINT voice_name_clips_voice_check;
ALTER TABLE public.voice_name_clips ADD CONSTRAINT voice_name_clips_voice_check CHECK (voice = 'badr') NOT VALID;

CREATE OR REPLACE FUNCTION app.set_company_voice(p_voice text) RETURNS void
  LANGUAGE plpgsql VOLATILE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  DECLARE
    v_company uuid := app.require_owner();
  BEGIN
    IF p_voice IS NULL OR p_voice <> 'badr' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    UPDATE public.companies SET voice = p_voice WHERE id = v_company AND voice IS DISTINCT FROM p_voice;
  END
  $$;

CREATE OR REPLACE FUNCTION app._voice_name_hash(p_voice text, p_lang text, p_pack text, p_text text) RETURNS text
  LANGUAGE plpgsql IMMUTABLE
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF p_voice IS NULL OR p_voice <> 'badr'
       OR p_lang IS NULL OR p_lang NOT IN ('ary', 'fr')
       OR p_pack IS NULL OR p_pack !~ '^[a-z0-9_.-]{1,32}$'
       OR p_text IS NULL
       OR char_length(p_text) NOT BETWEEN 1 AND 60
       OR p_text <> btrim(p_text, ' ')
       OR position('  ' IN p_text) > 0
       OR p_text ~ '[[:cntrl:]]'
       OR p_text ~ '^[0-9 ]+$' THEN
      RAISE EXCEPTION 'invalid_input';
    END IF;
    RETURN encode(sha256(convert_to(p_voice || '|' || p_lang || '|' || p_pack || '|' || p_text, 'UTF8')), 'hex');
  END
  $$;
