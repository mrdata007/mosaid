-- 0721 GA-05 / GA-06 (Gemini trade swarm, Grossiste Atlas, live 2026-11-26), W3-C speed and search.
-- Search ignored accents: "Tige filetee" found 0 of 800 products, "Etablissements" 0 of 300 customers.
-- The list ops compared lower(name) with lower(text); lower() follows the server's locale, so even the
-- case of an accented capital (É) was not folded on a C locale.
--
-- Helpers the registry's list and picker reads call (read-only, no table touched):
--   app.search_fold(text)      Latin letters with a mark -> the bare letter (all of Latin-1 and Latin Extended-A),
--                              Æ ae, Œ oe, ß ss, Ĳ ij, Þ th, ŉ 'n, curly apostrophes -> ', A-Z -> a-z. Nothing
--                              else (Arabic as typed, no locale-dependent lower()). The web keeps the same table
--                              (contract/src/search-fold.ts), checked against this function by
--                              api/test/search-fold-parity.test.ts.
--   app.search_words(text)     the folded words of a typed search, without repeats.
--   app.search_patterns(text)  one LIKE pattern per word ('%word%', the LIKE characters escaped): a row matches
--                              when its folded text is LIKE ALL of them (every word, any order).
--   app.search_match(hay, t)   the same test in one call (kept for SQL use and the tests).
--   app.phone_digits(text)     the national part of a phone number: digits only, a leading 00212 / 212 dropped,
--                              then the leading zeros ("+212 (0)6 00...", "+212 0600...", "0600..." -> "600...").
-- SQL-standard bodies (RETURN ...): parsed once at creation (pg_catalog names written out), IMMUTABLE, inlined by
-- the planner (no per-row function call). No extension: unaccent is not loaded in PGlite (the db / api tests)
-- and is only STABLE. Timed at 13 056 items / 3 000 customers in api/test/search-volume.test.ts.

CREATE FUNCTION app.search_fold(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN pg_catalog.translate(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(coalesce(p, ''), 'Æ', 'ae'), 'æ', 'ae'), 'Œ', 'oe'), 'œ', 'oe'), 'ß', 'ss'), 'Ĳ', 'ij'), 'ĳ', 'ij'), 'Þ', 'th'), 'þ', 'th'), 'ŉ', '''n'),
    'ÀÁÂÃÄÅÇÈÉÊËÌÍÎÏÐÑÒÓÔÕÖØÙÚÛÜÝàáâãäåçèéêëìíîïðñòóôõöøùúûüýÿĀāĂăĄąĆćĈĉĊċČčĎďĐđĒēĔĕĖėĘęĚěĜĝĞğĠġĢģĤĥĦħĨĩĪīĬĭĮįİıĴĵĶķĸĹĺĻļĽľĿŀŁłŃńŅņŇňŌōŎŏŐőŔŕŖŗŘřŚśŜŝŞşŠšŢţŤťŦŧŨũŪūŬŭŮůŰűŲųŴŵŶŷŸŹźŻżŽžſ’‘ABCDEFGHIJKLMNOPQRSTUVWXYZ',
    'aaaaaaceeeeiiiidnoooooouuuuyaaaaaaceeeeiiiidnoooooouuuuyyaaaaaaccccccccddddeeeeeeeeeegggggggghhhhiiiiiiiiiijjkkkllllllllllnnnnnnoooooorrrrrrssssssssttttttuuuuuuuuuuuuwwyyyzzzzzzs''''abcdefghijklmnopqrstuvwxyz');
GRANT EXECUTE ON FUNCTION app.search_fold(text) TO app_user;

CREATE FUNCTION app.search_words(p text) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN ARRAY(SELECT DISTINCT w.word FROM pg_catalog.regexp_split_to_table(app.search_fold(p), '\s+') AS w(word)
                WHERE w.word <> '' ORDER BY w.word);
GRANT EXECUTE ON FUNCTION app.search_words(text) TO app_user;

CREATE FUNCTION app.search_patterns(p text) RETURNS text[]
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN ARRAY(SELECT '%' || pg_catalog.replace(pg_catalog.replace(pg_catalog.replace(w.word, '\', '\'), '%', '\%'), '_', '\_') || '%'
                 FROM pg_catalog.unnest(app.search_words(p)) AS w(word));
GRANT EXECUTE ON FUNCTION app.search_patterns(text) TO app_user;

CREATE FUNCTION app.search_match(p_hay text, p_needle text) RETURNS boolean
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN app.search_fold(p_hay) LIKE ALL (app.search_patterns(p_needle));
GRANT EXECUTE ON FUNCTION app.search_match(text, text) TO app_user;

CREATE FUNCTION app.phone_digits(p text) RETURNS text
  LANGUAGE sql IMMUTABLE PARALLEL SAFE
  RETURN pg_catalog.regexp_replace(pg_catalog.regexp_replace(pg_catalog.regexp_replace(coalesce(p, ''), '[^0-9]', '', 'g'),
                                   '^(00212|212)', ''), '^0+', '');
GRANT EXECUTE ON FUNCTION app.phone_digits(text) TO app_user;
