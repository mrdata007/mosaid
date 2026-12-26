"""The few Smartlead calls used by the scripts."""
import logging

from common.config import get, require
from common.http import ApiError, request_json

log = logging.getLogger(__name__)
API = "https://server.smartlead.ai/api/v1"


def add_leads(campaign_id: str, leads: list[dict]) -> dict:
    # Sending the same list twice is harmless: Smartlead skips addresses already in the campaign.
    return request_json("POST", f"{API}/campaigns/{campaign_id}/leads", params={"api_key": require("SMARTLEAD_API_KEY")},
                        json={"lead_list": leads, "settings": {
                            "ignore_global_block_list": False, "ignore_unsubscribe_list": False,
                            "ignore_community_bounce_list": False, "ignore_duplicate_leads_in_other_campaign": False}})


def stop_everywhere(emails: list[str]) -> bool:
    """Blocks these addresses in Smartlead and removes them from every campaign. True when all calls worked."""
    if not emails:
        return True
    if not get("SMARTLEAD_API_KEY"):
        return False
    key = {"api_key": get("SMARTLEAD_API_KEY")}
    done = True
    try:
        request_json("POST", f"{API}/leads/add-domain-block-list", params=key, json={"domain_block_list": emails})
    except ApiError as e:
        done = False
        log.error("Smartlead block list: %s", e)
    for email in emails:
        try:
            lead = request_json("GET", f"{API}/leads/", params={**key, "email": email})
            if lead.get("id"):
                request_json("POST", f"{API}/leads/{lead['id']}/unsubscribe", params=key)
        except ApiError as e:
            done = False
            log.error("Smartlead unsubscribe: %s", e)
    return done
