-- 0190_demo_requests: "Parlez à notre équipe" requests from the public site mosaid.ma.
-- (REVIEW STOP: public endpoint, personal data of people who are not yet customers, law 09-08.)
--
-- One row per request sent by POST /v1/public/demo-request (api/src/public/demo-request.ts).
-- No company: these people have no account. Data kept to the minimum the sales team needs to call
-- back (no IP address, no user agent, no free text other than role and "how did you hear of us").
--
-- Access:
--   - RLS ENABLED and FORCED; the only policy is for app_owner, the owner of the two definer
--     functions in 0191. app_user and app_auth have NO privilege on the table.
--   - Written only by auth.submit_demo_request (0191, EXECUTE for app_auth, the role the public
--     route switches to). Read only by app.admin_list_demo_requests (0191, no grant: the admin login
--     through `npm --prefix api run demo-requests`).
--   - The CHECKs repeat the API's Zod schema so a wrong value cannot be stored even by a mistake in
--     the API.

CREATE TABLE public.demo_requests (
  id            uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  first_name    text NOT NULL CHECK (length(btrim(first_name)) BETWEEN 1 AND 80 AND first_name = btrim(first_name)),
  last_name     text NOT NULL CHECK (length(btrim(last_name)) BETWEEN 1 AND 80 AND last_name = btrim(last_name)),
  -- Stored lower-case and trimmed (the API and the function both normalise).
  email         text NOT NULL CHECK (length(email) BETWEEN 3 AND 254 AND email = lower(btrim(email))
                                     AND email ~ '^[^[:space:]@]+@[^[:space:]@]+\.[^[:space:]@]+$'),
  company_size  text NOT NULL CHECK (company_size IN ('1-10', '11-50', '51-200', '200+')),
  company_name  text NOT NULL CHECK (length(btrim(company_name)) BETWEEN 2 AND 160 AND company_name = btrim(company_name)),
  -- ICE (Identifiant Commun de l'Entreprise): exactly 15 digits.
  ice           text NOT NULL CHECK (ice ~ '^[0-9]{15}$'),
  job_role      text CHECK (job_role IS NULL OR (length(btrim(job_role)) BETWEEN 1 AND 120 AND job_role = btrim(job_role))),
  heard_from    text CHECK (heard_from IS NULL OR (length(btrim(heard_from)) BETWEEN 1 AND 200 AND heard_from = btrim(heard_from))),
  created_at    timestamptz NOT NULL DEFAULT now()
);

-- Duplicate check (same email + ICE within 24 h) and the admin list (newest first).
CREATE INDEX demo_requests_email_ice_idx ON public.demo_requests (email, ice, created_at DESC);
CREATE INDEX demo_requests_created_idx ON public.demo_requests (created_at DESC);

ALTER TABLE public.demo_requests OWNER TO app_owner;
ALTER TABLE public.demo_requests ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.demo_requests FORCE ROW LEVEL SECURITY;
-- The owner's definer functions only. No policy and no privilege for app_user or app_auth.
CREATE POLICY demo_requests_owner ON public.demo_requests FOR ALL TO app_owner USING (true) WITH CHECK (true);
REVOKE ALL ON public.demo_requests FROM PUBLIC;
REVOKE ALL ON public.demo_requests FROM app_user;
REVOKE ALL ON public.demo_requests FROM app_auth;
