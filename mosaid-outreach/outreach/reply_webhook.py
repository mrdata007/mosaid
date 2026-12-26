"""Receives replies from Smartlead and WhatsApp, sorts them, and prepares an answer for approval.

  uvicorn outreach.reply_webhook:app --host 0.0.0.0 --port 8000

Order of work for each reply: save it, handle STOP at once (no AI needed), answer 200, then let the AI sort it.
Nothing is ever sent to a person without a call to /replies/{id}/approve.
"""
import hashlib
import hmac
import json
import logging
import re
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import BackgroundTasks, Depends, FastAPI, Header, HTTPException, Query, Request
from fastapi.concurrency import run_in_threadpool
from fastapi.responses import PlainTextResponse
from pydantic import BaseModel

from common import db, llm
from common.config import get, setup_logging
from common.http import ApiError
from common.normalize import clean_email
from outreach import smartlead, whatsapp
from outreach.reply_text import clean_reply, is_stop

log = logging.getLogger(__name__)
MAX_SORTED_AT_START = 200


@asynccontextmanager
async def lifespan(_: FastAPI):
    setup_logging()
    # Replies saved but not sorted (the server stopped, or the AI was down) are taken again at start.
    try:
        await run_in_threadpool(sort_waiting)
    except Exception:
        log.exception("Could not sort waiting replies")
    yield


app = FastAPI(title="Mosaid outreach replies", docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)


def same(a: str, b: str) -> bool:
    return bool(a and b) and hmac.compare_digest(a.encode(), b.encode())


def signed(secret: str, body: bytes, header: str) -> bool:
    return bool(secret) and same("sha256=" + hmac.new(secret.encode(), body, hashlib.sha256).hexdigest(), header)


def admin_only(authorization: str = Header(default="")) -> None:
    if not same(get("ADMIN_TOKEN"), authorization.removeprefix("Bearer ").strip()):
        raise HTTPException(401, "wrong or missing admin token")


def parse_json(body: bytes) -> dict:
    try:
        data = json.loads(body)
    except ValueError:
        raise HTTPException(400, "not JSON") from None
    if not isinstance(data, dict):
        raise HTTPException(400, "not a JSON object")
    return data


# --- shared steps ---------------------------------------------------------------------------------------------

def record_opt_out(conn, email: str | None, phone: str | None, reason: str) -> None:
    conn.execute("select opt_out(%s, %s, %s)", (email, phone, reason))
    conn.execute("""update outreach_logs l set status = 'unsubscribed', updated_at = now(),
                      reply_category = 'unsubscribe'
                    from contacts c where c.id = l.contact_id and c.opted_out
                      and (c.email = %s or c.phone = %s or exists (
                           select 1 from companies co where co.id = c.company_id and co.phone = %s))""",
                 (email, phone, phone))


def tell_smartlead(email: str | None, phone: str | None) -> None:
    """A STOP on WhatsApp must also stop the emails, and the other way round."""
    with db.connect() as conn:
        rows = conn.execute(
            """select distinct ct2.email from contacts ct
               join companies co on co.id = ct.company_id join contacts ct2 on ct2.company_id = co.id
               where ct2.email is not null and (ct.email = %s or ct.phone = %s or co.phone = %s)""",
            (email, phone, phone)).fetchall()
    emails = {r["email"] for r in rows} | ({email} if email else set())
    if not smartlead.stop_everywhere(sorted(emails)):
        log.error("Smartlead was not fully updated. Run: python -m scripts.consent --resync-opt-outs")


def save_reply(conn, *, external_id: str, contact_id: int | None, channel: str, sender: str, body: str) -> int | None:
    """Returns the reply id, or None when this message was already received."""
    row = conn.execute(
        """insert into replies (external_id, contact_id, channel, sender, body) values (%s, %s, %s, %s, %s)
           on conflict (external_id) do nothing returning id""",
        (external_id, contact_id, channel, sender, body[:10000])).fetchone()
    return row["id"] if row else None


def receive(*, external_id: str, contact_id: int | None, channel: str, sender: str, body: str,
            email: str | None, phone: str | None, tasks: BackgroundTasks) -> None:
    with db.connect() as conn:
        reply_id = save_reply(conn, external_id=external_id, contact_id=contact_id, channel=channel, sender=sender,
                              body=body)
        if reply_id is None:
            return
        conn.execute("""update outreach_logs set status = 'replied', updated_at = now()
                        where contact_id = %s and channel = %s and status in ('queued', 'sent', 'failed')""",
                     (contact_id, channel))
        stop = is_stop(body)
        if stop:
            record_opt_out(conn, email, phone, f"STOP on {channel}")
            conn.execute("""update replies set category = 'unsubscribe', approval_status = 'none', decided_at = now()
                            where id = %s""", (reply_id,))
    if stop:
        tasks.add_task(tell_smartlead, email, phone)
    else:
        tasks.add_task(sort_reply, reply_id)


def sort_reply(reply_id: int) -> None:
    with db.connect() as conn:
        r = conn.execute(
            """select r.*, a.personalized_email_body, a.personalized_whatsapp_msg from replies r
               left join contacts c on c.id = r.contact_id left join ai_classifications a on a.company_id = c.company_id
               where r.id = %s and r.category is null""", (reply_id,)).fetchone()
        conn.commit()
        if not r:
            return
        ours = r["personalized_email_body"] if r["channel"] == "email" else r["personalized_whatsapp_msg"]
        try:
            result, model = llm.triage_reply(r["body"], ours or "")
        except (llm.LlmError, SystemExit) as e:
            conn.execute("update replies set error = %s where id = %s", (str(e)[:500], reply_id))
            conn.commit()
            log.error("Reply %s could not be sorted: %s", reply_id, e)
            return
        stop = result.category == "unsubscribe"
        conn.execute("""update replies set category = %s, suggested_reply = %s, approval_status = %s, model_used = %s,
                        error = null where id = %s""",
                     (result.category, None if stop else result.suggested_reply.strip(), "none" if stop else "pending",
                      model, reply_id))
        conn.execute("""update outreach_logs set reply_category = %s, updated_at = now()
                        where contact_id = %s and channel = %s""", (result.category, r["contact_id"], r["channel"]))
        email = r["sender"] if r["channel"] == "email" else None
        phone = r["sender"] if r["channel"] == "whatsapp" else None
        if stop:
            record_opt_out(conn, email, phone, f"asked to stop on {r['channel']} (read by AI)")
        conn.commit()
    if stop:
        tell_smartlead(email, phone)


def sort_waiting() -> int:
    with db.connect() as conn:
        ids = [r["id"] for r in conn.execute("select id from replies where category is null order by id limit %s",
                                             (MAX_SORTED_AT_START,))]
    for reply_id in ids:
        sort_reply(reply_id)
    return len(ids)


# --- Smartlead ------------------------------------------------------------------------------------------------

@app.post("/webhooks/smartlead")
async def smartlead_hook(request: Request, tasks: BackgroundTasks, token: str = Query(default=""),
                         x_smartlead_signature: str = Header(default="")) -> dict:
    body = await request.body()
    secret = get("SMARTLEAD_WEBHOOK_SECRET")
    if not (signed(secret, body, x_smartlead_signature) if secret else same(get("SMARTLEAD_WEBHOOK_TOKEN"), token)):
        raise HTTPException(401, "not from Smartlead")
    await run_in_threadpool(handle_smartlead, parse_json(body), tasks)
    return {"ok": True}


def handle_smartlead(event: dict, tasks: BackgroundTasks) -> None:
    kind = event.get("event_type")
    # Smartlead: from_email is OUR mailbox and to_email is the lead, for replies too.
    email = clean_email(event.get("lead_email") or event.get("sl_lead_email") or event.get("to_email"))
    if not email:
        log.warning("Smartlead event %s without a lead address", kind)
        return
    campaign = str(event.get("campaign_id") or "")
    with db.connect() as conn:
        contact = conn.execute("select id from contacts where email = %s", (email,)).fetchone()
        contact_id = contact["id"] if contact else None
        where = "contact_id = %s and channel = 'email' and campaign_id = %s"
        if kind in ("EMAIL_SENT", "FIRST_EMAIL_SENT"):
            conn.execute(f"""update outreach_logs set status = case when status = 'queued' then 'sent' else status end,
                             sent_at = coalesce(sent_at, now()), updated_at = now(),
                             provider_message_id = coalesce(provider_message_id, %s) where {where}""",
                         (event.get("message_id"), contact_id, campaign))
        elif kind == "EMAIL_BOUNCE":
            conn.execute(f"update outreach_logs set status = 'bounced', updated_at = now() where {where}",
                         (contact_id, campaign))
            conn.execute("update contacts set email_status = 'invalid' where id = %s", (contact_id,))
        elif kind == "LEAD_UNSUBSCRIBED":
            record_opt_out(conn, email, None, "unsubscribed in Smartlead")
            tasks.add_task(tell_smartlead, email, None)
    if kind == "EMAIL_REPLY":
        text = clean_reply(event.get("reply_body") or "") or clean_reply(event.get("preview_text") or "")
        when = str(event.get("time_replied") or "")
        external = hashlib.sha256(f"{campaign}|{email}|{when}|{text}".encode()).hexdigest()
        receive(external_id=f"sl:{external}", contact_id=contact_id, channel="email", sender=email,
                body=text or "(empty reply)", email=email, phone=None, tasks=tasks)


# --- WhatsApp -------------------------------------------------------------------------------------------------

@app.get("/webhooks/whatsapp")
def whatsapp_check(mode: str = Query(default="", alias="hub.mode"), token: str = Query(default="", alias="hub.verify_token"),
                   challenge: str = Query(default="", alias="hub.challenge")) -> PlainTextResponse:
    if mode == "subscribe" and same(get("WHATSAPP_VERIFY_TOKEN"), token):
        return PlainTextResponse(challenge)
    raise HTTPException(403, "wrong verify token")


@app.post("/webhooks/whatsapp")
async def whatsapp_hook(request: Request, tasks: BackgroundTasks, x_hub_signature_256: str = Header(default="")) -> dict:
    body = await request.body()
    if not signed(get("WHATSAPP_APP_SECRET"), body, x_hub_signature_256):
        raise HTTPException(401, "not from Meta")
    data = parse_json(body)
    for entry in data.get("entry") or []:
        for change in entry.get("changes") or []:
            await run_in_threadpool(handle_whatsapp, change.get("value") or {}, tasks)
    return {"ok": True}


def as_phone(wa_id: str | None) -> str | None:
    return f"+{wa_id}" if wa_id and re.fullmatch(r"\d{6,15}", wa_id) else None


def message_text(message: dict) -> str:
    kind = message.get("type")
    if kind == "text":
        return (message.get("text") or {}).get("body") or ""
    if kind == "button":
        return (message.get("button") or {}).get("text") or ""
    if kind == "interactive":
        inner = message.get("interactive") or {}
        return (inner.get("button_reply") or inner.get("list_reply") or {}).get("title") or ""
    return f"({kind} message: open WhatsApp to see it)"


def handle_whatsapp(value: dict, tasks: BackgroundTasks) -> None:
    for m in value.get("messages") or []:
        phone = as_phone(m.get("from"))  # missing when the person hides their number behind a username
        answered = (m.get("context") or {}).get("id")
        with db.connect() as conn:
            contact = conn.execute(
                """select c.id, coalesce(c.phone, co.phone) as phone from contacts c
                   join companies co on co.id = c.company_id
                   left join outreach_logs l on l.contact_id = c.id and l.channel = 'whatsapp'
                   where l.provider_message_id = %s or c.phone = %s or co.phone = %s
                   order by (l.provider_message_id is not distinct from %s) desc, (l.id is null), c.id limit 1""",
                (answered, phone, phone, answered)).fetchone()
        phone = phone or (contact["phone"] if contact else None)
        receive(external_id=f"wa:{m.get('id')}", contact_id=contact["id"] if contact else None, channel="whatsapp",
                sender=phone or str(m.get("from_user_id") or "unknown"), body=message_text(m), email=None, phone=phone,
                tasks=tasks)

    for s in value.get("statuses") or []:
        if s.get("status") != "failed":
            continue
        errors = s.get("errors") or [{}]
        with db.connect() as conn:
            conn.execute("""update outreach_logs set status = 'failed', error = %s, updated_at = now()
                            where provider_message_id = %s and status in ('queued', 'sent')""",
                         (json.dumps(errors)[:500], s.get("id")))
            if any(e.get("code") == 131050 for e in errors):  # the person turned off our marketing messages
                phone = as_phone(s.get("recipient_id"))
                record_opt_out(conn, None, phone, "stopped marketing messages in WhatsApp")
                tasks.add_task(tell_smartlead, None, phone)

    for p in value.get("user_preferences") or []:
        phone = as_phone(p.get("wa_id"))
        if p.get("value") == "stop" and phone:
            with db.connect() as conn:
                record_opt_out(conn, None, phone, "stopped marketing messages in WhatsApp")
            tasks.add_task(tell_smartlead, None, phone)


# --- Approval by a human --------------------------------------------------------------------------------------

class Decision(BaseModel):
    text: str | None = None  # your own wording; empty = use the suggestion


@app.get("/health")
def health() -> dict:
    with db.connect() as conn:
        conn.execute("select 1")
    return {"ok": True}


@app.get("/replies", dependencies=[Depends(admin_only)])
def list_replies(status: str = "pending") -> list[dict]:
    with db.connect() as conn:
        return conn.execute(
            """select r.id, r.channel, r.sender, co.name as company, r.category, r.body, r.suggested_reply, r.error,
                      r.received_at from replies r
               left join contacts c on c.id = r.contact_id left join companies co on co.id = c.company_id
               where r.approval_status = %s order by (r.category = 'interested') desc nulls last, r.received_at
               limit 200""", (status,)).fetchall()


@app.post("/replies/{reply_id}/approve", dependencies=[Depends(admin_only)])
def approve(reply_id: int, decision: Decision) -> dict:
    """WhatsApp: sends the text. Email: returns the text, to paste in Smartlead's inbox."""
    with db.connect() as conn:
        r = conn.execute("""select r.*, c.opted_out from replies r left join contacts c on c.id = r.contact_id
                            where r.id = %s for update of r""", (reply_id,)).fetchone()
        if not r:
            raise HTTPException(404, "no such reply")
        if r["approval_status"] != "pending":
            raise HTTPException(409, f"already {r['approval_status']}")
        blocked = conn.execute("select 1 from suppressions where value = %s", (r["sender"],)).fetchone()
        if r["opted_out"] or blocked:
            raise HTTPException(409, "this person asked not to be contacted")
        text = (decision.text or r["suggested_reply"] or "").strip()
        if not text:
            raise HTTPException(422, "no text to send")
        if r["channel"] == "whatsapp":
            if (datetime.now(timezone.utc) - r["received_at"]).total_seconds() > 24 * 3600:
                raise HTTPException(409, "more than 24 hours old: Meta no longer accepts free text for this person")
            try:
                whatsapp.send_text(r["sender"], text)
            except ApiError as e:
                raise HTTPException(502, str(e)) from None
        conn.execute("""update replies set approval_status = 'approved', final_reply = %s, decided_at = now()
                        where id = %s""", (text, reply_id))
    return {"ok": True, "sent": r["channel"] == "whatsapp", "to": r["sender"], "text": text}


@app.post("/replies/{reply_id}/reject", dependencies=[Depends(admin_only)])
def reject(reply_id: int) -> dict:
    with db.connect() as conn:
        done = conn.execute("""update replies set approval_status = 'rejected', decided_at = now()
                               where id = %s and approval_status = 'pending' returning id""", (reply_id,)).fetchone()
    if not done:
        raise HTTPException(409, "not waiting for a decision")
    return {"ok": True}
