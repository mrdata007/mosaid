READY R2-VOICE-001 [S3] Refuse company.enable_voice_chat when server VOICE_CHAT is off
Branch: gemini/fix-R2-VOICE-001   Commit: c575038e6de522e9dec46de8f1a78b5f07d5aa23   Based on main: 5a429eb
Migration: none
Root cause: `company.enable_voice_chat` in `api/src/registry/voice-chat.ts` was registered unconditionally even when `VOICE_CHAT=off`, allowing an owner with a fresh PIN to flip `companies.voice_chat = true` in the DB while the server flag was off.
Fix: Added `companyEnableVoiceChatEntry(available)` in `api/src/registry/voice-chat.ts` and wired it through `withVoiceChatStatus` in `api/src/voice-chat/routes.ts` so `VOICE_CHAT=off` returns `403 { code: 'voice_chat_off' }` (after verifying `is_owner`, preserving `403 forbidden_role` for non-owners) without modifying `companies.voice_chat`. `company.disable_voice_chat` and `voice_chat.status` remain callable when off.
Tests: added TDD coverage in `api/test/voice-chat-ops.test.ts` (8/8); api 67/67 across 5 suites (`voice-chat-ops`, `voice-chat-routes`, `voice-chat-config`, `registry-meta`, `setup-ops`), tsc clean.
Risk: Low — enforces that enabling voice chat requires BOTH the server `VOICE_CHAT` flag AND owner + fresh PIN.
