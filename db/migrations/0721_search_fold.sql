-- 0721 GA-05 / GA-06 (Gemini trade swarm, Grossiste Atlas, live 2026-11-26), W3-C speed and search.
-- Search ignored accents: "Tige filetee" found 0 of 800 products, "Etablissements" 0 of 300 customers.
-- The list ops compared lower(name) with lower(text); lower() follows the server's locale, so even the
-- case of an accented capital (É) was not folded on a C locale.
--
-- Three small helpers the registry's list and picker reads call (read-only, no table touched):
--   app.search_fold(text)          lower case, Latin accents removed (é -> e, Ç -> c, œ -> oe), the curly
--                                  apostrophe made straight. Arabic and every other letter stay as typed.
--   app.search_match(hay, needle)  every word of the needle is inside the hay, both folded ("tige m8" finds
--                                  "Tige filetée M8"). An empty needle matches.
--   app.phone_digits(text)         the national part of a phone number: digits only, without a leading
--                                  00212 / 212 / 0 ("+212 600-000088" and "0600000088" -> "600000088").
-- Plain IMMUTABLE functions (translate / replace / regexp_replace only), no extension: unaccent is not
-- loaded in PGlite (the db / api tests) and is STABLE, not IMMUTABLE. Same answer on PGlite and Postgres 16.
-- No index: the searched lists are small (a few thousand rows per company) and contains-search cannot use a
-- b-tree; a trigram index is the next step if a company grows past that.

CREATE FUNCTION app.search_fold(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT lower(replace(replace(replace(replace(replace(
             translate(coalesce(p, ''),
                       'ÀÁÂÃÄÅàáâãäåĀāÇçĆćČčÈÉÊËèéêëĒēĖėĘęÌÍÎÏìíîïĪīÑñÒÓÔÕÖØòóôõöøŌōÙÚÛÜùúûüŪūÝýÿŸŽž’‘',
                       'AAAAAAaaaaaaAaCcCcCcEEEEeeeeEeEeEeIIIIiiiiIiNnOOOOOOooooooOoUUUUuuuuUuYyyYZz'''''),
             'Œ', 'oe'), 'œ', 'oe'), 'Æ', 'ae'), 'æ', 'ae'), 'ß', 'ss'))
  $$;
GRANT EXECUTE ON FUNCTION app.search_fold(text) TO app_user;

CREATE FUNCTION app.search_match(p_hay text, p_needle text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT NOT EXISTS (
      SELECT 1 FROM regexp_split_to_table(app.search_fold(p_needle), '\s+') AS w(word)
       WHERE w.word <> '' AND strpos(app.search_fold(p_hay), w.word) = 0)
  $$;
GRANT EXECUTE ON FUNCTION app.search_match(text, text) TO app_user;

CREATE FUNCTION app.phone_digits(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  SET search_path = pg_catalog, pg_temp
  AS $$
    SELECT regexp_replace(regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'), '^(00212|212|0+)', '')
  $$;
GRANT EXECUTE ON FUNCTION app.phone_digits(text) TO app_user;
