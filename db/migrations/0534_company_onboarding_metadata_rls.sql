-- Apply the same tenant and permission boundary to metadata table access in the definer functions.
ALTER TABLE public.company_onboarding_metadata FORCE ROW LEVEL SECURITY;

CREATE POLICY company_onboarding_metadata_company ON public.company_onboarding_metadata FOR ALL TO app_owner
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')))
  WITH CHECK (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('company.edit')));

REVOKE ALL ON public.company_onboarding_metadata FROM PUBLIC, app_user;
