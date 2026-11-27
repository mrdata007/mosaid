"""R12: the start-up check of the Casablanca offset (refuses a runtime still at +01:00, or without the zone)."""
from datetime import timedelta, timezone, tzinfo

import pytest

import timecheck


class Fixed(tzinfo):
    def __init__(self, hours):
        self.h = timedelta(hours=hours)

    def utcoffset(self, dt):
        return self.h

    def dst(self, dt):
        return timedelta(0)


def test_utc0_passes_and_plus_one_is_refused():
    assert timecheck.casablanca_offset_ok(lambda name: Fixed(0)) is True
    assert timecheck.casablanca_offset_ok(lambda name: Fixed(1)) is False
    with pytest.raises(SystemExit):
        timecheck.require(lambda name: Fixed(1))


def test_a_missing_zone_is_refused():
    def missing(name):
        raise KeyError(name)

    assert timecheck.casablanca_offset(zone_loader=missing) is None
    assert timecheck.casablanca_offset_ok(missing) is False
    assert timezone.utc is not None
