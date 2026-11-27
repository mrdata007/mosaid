"""Spec agent-tenders-2026-11-27 R12 / acceptance 8: Morocco is UTC+0 since 2026-09-20.

The service refuses to start (Dockerfile CMD) unless this runtime's time-zone data says Casablanca's offset on
2026-12-01 is 0, like the Node worker (api/src/notice-reader/tz.ts) and PostgreSQL (notice_reader.tz_ok()).
A missing zone counts as wrong: no guessed date or J-n is ever computed.
"""
from datetime import datetime, timedelta, timezone

CHECK_AT = datetime(2026, 12, 1, 12, 0, tzinfo=timezone.utc)


def casablanca_offset(at: datetime = CHECK_AT, zone_loader=None) -> timedelta | None:
    """Casablanca's UTC offset at `at` from the time-zone data, or None when the zone is unknown here."""
    try:
        if zone_loader is None:
            from zoneinfo import ZoneInfo

            zone_loader = ZoneInfo
        return at.astimezone(zone_loader("Africa/Casablanca")).utcoffset()
    except Exception:  # zoneinfo.ZoneInfoNotFoundError, a missing tzdata package, ...
        return None


def casablanca_offset_ok(zone_loader=None) -> bool:
    return casablanca_offset(CHECK_AT, zone_loader) == timedelta(0)


def require(zone_loader=None) -> None:
    if not casablanca_offset_ok(zone_loader):
        raise SystemExit("refused: the time-zone data does not know Casablanca = UTC+0 on 2026-12-01 (update tzdata)")


if __name__ == "__main__":
    require()
    print("ok: Casablanca UTC+0 on 2026-12-01")
