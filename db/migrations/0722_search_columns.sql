-- 0722 W3-C review (PR #71): search at a real company's size. A live company holds 13 056 products; folding every
-- row's text at each search (0721 app.search_fold, a translate over 206 letters and 10 replaces) cost ~0.5 s per
-- items.pick on PGlite (api/test/search-volume.test.ts). The folded text is now stored with the row, written by
-- the database when the row changes (generated columns, nothing to keep in sync by hand), and the searches read
-- it: a LIKE over short stored strings.
--   items:              search_code = fold(code), search_name = fold(name)
--   customers/suppliers: search_text = fold(name, legal name, city, ICE), phone_key = app.phone_digits(phone)
-- No index: the searches are "contains" (LIKE '%word%'), which a b-tree cannot serve; a trigram GIN index would,
-- but pg_trgm is not loaded in the PGlite test databases and the live migrations run as erp_migrator (no
-- CREATE EXTENSION decided). Additive only: no column dropped, no value changed. The company copy
-- (api/src/cli/company-copy-data.ts) already leaves generated columns out of its inserts.

ALTER TABLE public.items
  ADD COLUMN search_code text GENERATED ALWAYS AS (app.search_fold(code)) STORED,
  ADD COLUMN search_name text GENERATED ALWAYS AS (app.search_fold(name)) STORED;

ALTER TABLE public.customers
  ADD COLUMN search_text text GENERATED ALWAYS AS (
    app.search_fold(name || ' ' || coalesce(legal_name, '') || ' ' || coalesce(city, '') || ' ' || coalesce(ice, ''))) STORED,
  ADD COLUMN phone_key text GENERATED ALWAYS AS (app.phone_digits(phone)) STORED;

ALTER TABLE public.suppliers
  ADD COLUMN search_text text GENERATED ALWAYS AS (
    app.search_fold(name || ' ' || coalesce(legal_name, '') || ' ' || coalesce(city, '') || ' ' || coalesce(ice, ''))) STORED,
  ADD COLUMN phone_key text GENERATED ALWAYS AS (app.phone_digits(phone)) STORED;
