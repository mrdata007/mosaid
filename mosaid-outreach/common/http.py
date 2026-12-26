"""Web calls with retries. Errors never contain the query string, because some services put the key there."""
import logging

import httpx
from tenacity import RetryCallState, Retrying, retry_if_exception, stop_after_attempt, wait_random_exponential

log = logging.getLogger(__name__)
_client = httpx.Client(timeout=httpx.Timeout(60, connect=15))


class ApiError(RuntimeError):
    def __init__(self, message: str, status: int | None = None, body: str = "", retry_after: float = 0,
                 never_sent: bool = False):
        super().__init__(message)
        self.status, self.body, self.retry_after, self.never_sent = status, body, retry_after, never_sent


def _wait(state: RetryCallState) -> float:
    error = state.outcome.exception()
    return max(wait_random_exponential(multiplier=1, max=30)(state), min(getattr(error, "retry_after", 0), 120))


def request_json(method: str, url: str, *, safe_to_repeat: bool = True, attempts: int = 5, **kwargs):
    """Returns the decoded JSON body.

    safe_to_repeat=False is for calls that cost money or send a message: they are tried again only when the
    service clearly did not accept the first one (no connection, or "too many requests").
    """
    label = f"{method} {httpx.URL(url).host}{httpx.URL(url).path}"

    def should_retry(error: BaseException) -> bool:
        if not isinstance(error, ApiError):
            return False
        if error.status == 429 or error.never_sent:
            return True
        return safe_to_repeat and (error.status is None or error.status >= 500)

    def call():
        try:
            response = _client.request(method, url, **kwargs)
        except (httpx.ConnectError, httpx.ConnectTimeout) as e:
            raise ApiError(f"{label}: no connection ({type(e).__name__})", never_sent=True) from None
        except httpx.TransportError as e:
            raise ApiError(f"{label}: {type(e).__name__}") from None
        if response.status_code >= 400:
            try:
                retry_after = float(response.headers.get("retry-after", 0))
            except ValueError:
                retry_after = 0
            raise ApiError(f"{label}: HTTP {response.status_code} {response.text[:300]}",
                           response.status_code, response.text, retry_after)
        try:
            return response.json() if response.content else {}
        except ValueError:
            raise ApiError(f"{label}: the answer is not JSON", response.status_code, response.text) from None

    retrying = Retrying(stop=stop_after_attempt(attempts), wait=_wait, retry=retry_if_exception(should_retry),
                        reraise=True)
    return retrying(call)
