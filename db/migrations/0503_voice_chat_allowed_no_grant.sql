-- 0503: app._voice_chat_allowed() (0502) is an internal helper, like _voice_chat_dead / _voice_chat_used:
-- only the SECURITY DEFINER voice functions call it (as app_owner), so app_user needs no EXECUTE.
REVOKE EXECUTE ON FUNCTION app._voice_chat_allowed() FROM app_user;
