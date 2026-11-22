Invented sample pages for the notice importer tests (api/test/notices-importer.test.ts). They imitate the
public pages of www.marchespublics.gov.ma as seen on 2026-11-18 (list page) and the usual wording of a
notice; they are NOT copies of real pages. Real saved pages stay outside git (C:\dev\erp-data\...), per
plan §6.10. No real person, phone or e-mail here.

The portable batch fixtures reproduce the previously machine-local parser regressions. Their amounts, lot counts and dates come from the recorded expectations. Identifying text is synthetic. The tests use only these checked-in HTML files.
