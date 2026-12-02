-- 1135 (Issue #183): no RH Drive row or metadata reaches any AI model, on every AI channel: connectors, the
-- voice assistant and the text chat (their tool runs carry app.ai_channel = '1', set by the executor for every
-- model-backed transaction; app._payroll_ai_channel(), 0950, is that marker OR a connector device).
--
-- Already walled before this file: app.drive_level (0950) answers 'none' for the RH tree on an AI channel,
-- owner included, so drive_documents / versions / tags / drive files and drive_can_read / drive_open_file
-- hide every document filed under RH.
--
-- Left open (closed here), all reachable by an Owner talking to Mosaid on their own web session:
--   1. app.drive_doc_visible: a document filed OUTSIDE the RH tree but linked to an RH record (employee,
--      attendance_sheet) showed through the record rule (_chatter_visible: the Owner holds employees.view).
--      Now refused on an AI channel, whatever the folder.
--   2. drive_folders_select: the drive.manage branch (an Owner holds it on the web) showed every folder,
--      the RH tree included (worker folder names). On an AI channel the drive.manage branch no longer applies;
--      a folder shows only through app.drive_level (RH = 'none').
--   3. drive_folder_access_select: the RH folder rules (drive.manage) are hidden on an AI channel.
--   4. drive_events_select: the Drive log (audit.view; its detail holds document and folder names, old and new)
--      is hidden on an AI channel. No model-facing op reads it.
--   5. drive_tag_categories_select / drive_tags_select (drive.view): a tag category set on an RH folder, and its
--      tags, are hidden on an AI channel.
-- The web / phone session is unchanged (no marker, no connector device): RH stays visible to RH-entitled people.
--
-- Function source: app.drive_doc_visible restated from db/migrations/0064_drive.sql (its only definition;
-- helpers app.drive_level 0950, app._chatter_visible 0046, app._payroll_ai_channel 0950 unchanged since).
-- Policies restated from 0064 (their only definitions), one condition added to each.
-- Owner / grants restated as 0064 (OWNER app_owner, no PUBLIC, app_user may execute).

CREATE OR REPLACE FUNCTION app.drive_doc_visible(p_folder uuid, p_linked_type app.chatter_record_type, p_linked_id uuid) RETURNS boolean
  LANGUAGE plpgsql STABLE SECURITY DEFINER
  SET search_path = app, public, pg_temp
  AS $$
  BEGIN
    IF app.drive_level(p_folder) NOT IN ('read', 'write') THEN
      RETURN false;
    END IF;
    IF p_linked_type IS NULL THEN
      RETURN true;
    END IF;
    -- 1135 (#183): a document linked to an RH record never reaches an AI channel, in any folder.
    IF p_linked_type IN ('employee', 'attendance_sheet') AND app._payroll_ai_channel() THEN
      RETURN false;
    END IF;
    -- A document is never linked to a document (link refuses it): no recursion through chatter_require.
    IF p_linked_type = 'drive_document' THEN
      RETURN false;
    END IF;
    RETURN app._chatter_visible(p_linked_type, p_linked_id);
  END
  $$;

ALTER FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) OWNER TO app_owner;
REVOKE EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) FROM PUBLIC;
GRANT EXECUTE ON FUNCTION app.drive_doc_visible(uuid, app.chatter_record_type, uuid) TO app_user;

-- A folder shows when the caller may read it, or manages the Drive (to fix its rights) on a human session.
DROP POLICY drive_folders_select ON public.drive_folders;
CREATE POLICY drive_folders_select ON public.drive_folders FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id())
         AND (app.drive_level(id) <> 'none'
              OR ((SELECT app.has_permission('drive.manage')) AND NOT (SELECT app._payroll_ai_channel()))));

DROP POLICY drive_folder_access_select ON public.drive_folder_access;
CREATE POLICY drive_folder_access_select ON public.drive_folder_access FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.manage'))
         AND NOT (SELECT app._payroll_ai_channel()));

-- The log: owners (they hold every code) and audit.view, on a human session.
DROP POLICY drive_events_select ON public.drive_events;
CREATE POLICY drive_events_select ON public.drive_events FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('audit.view'))
         AND NOT (SELECT app._payroll_ai_channel()));

-- Tag categories can belong to a folder (an RH sub-folder's category names): on an AI channel such a category
-- shows only when its folder does (app.drive_level, RH = 'none'); a tag follows its category (EXISTS runs under
-- row security). Company-wide categories (no folder) are unchanged.
DROP POLICY drive_tag_categories_select ON public.drive_tag_categories;
CREATE POLICY drive_tag_categories_select ON public.drive_tag_categories FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view'))
         AND (folder_id IS NULL OR NOT (SELECT app._payroll_ai_channel()) OR app.drive_level(folder_id) <> 'none'));
DROP POLICY drive_tags_select ON public.drive_tags;
CREATE POLICY drive_tags_select ON public.drive_tags FOR SELECT TO app_user
  USING (company_id = (SELECT app.current_company_id()) AND (SELECT app.has_permission('drive.view'))
         AND (NOT (SELECT app._payroll_ai_channel())
              OR EXISTS (SELECT 1 FROM public.drive_tag_categories c WHERE c.company_id = drive_tags.company_id AND c.id = drive_tags.category_id)));
