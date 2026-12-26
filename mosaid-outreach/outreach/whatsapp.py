"""The WhatsApp Business Cloud API calls used by the scripts."""
from common import copy_rules
from common.config import get, require
from common.http import request_json


def _send(payload: dict) -> str:
    url = (f"https://graph.facebook.com/{get('WHATSAPP_API_VERSION', 'v26.0')}/"
           f"{require('WHATSAPP_PHONE_NUMBER_ID')}/messages")
    answer = request_json("POST", url, safe_to_repeat=False,
                          headers={"Authorization": f"Bearer {require('WHATSAPP_TOKEN')}"},
                          json={"messaging_product": "whatsapp", "recipient_type": "individual", **payload})
    return answer["messages"][0]["id"]


def send_template(phone: str, language: str, company_name: str, message: str) -> str:
    """Sends the approved template. {{1}} = company, {{2}} = personal message. Returns Meta's message id."""
    values = [copy_rules.short_company(company_name), " ".join(message.split())]
    return _send({"to": phone.lstrip("+"), "type": "template", "template": {
        "name": require(f"WHATSAPP_TEMPLATE_{language.upper()}"), "language": {"code": language},
        "components": [{"type": "body", "parameters": [{"type": "text", "text": v} for v in values]}]}})


def send_text(phone: str, text: str) -> str:
    """Free text. Meta accepts it only within 24 hours of the person's last message."""
    return _send({"to": phone.lstrip("+"), "type": "text", "text": {"body": text, "preview_url": False}})
