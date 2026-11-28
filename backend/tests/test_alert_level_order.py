"""경고 수준 순서 `alert_rank`·`is_rise` 테스트 (none < caution < warning, `None`은 none)."""

from __future__ import annotations

import pytest

from app.nutrition.types import AlertLevel, alert_rank, is_rise

NONE, CAUTION, WARNING = AlertLevel.NONE, AlertLevel.CAUTION, AlertLevel.WARNING


def test_alert_rank_orders_none_caution_warning() -> None:
    assert alert_rank(NONE) < alert_rank(CAUTION) < alert_rank(WARNING)


def test_alert_rank_treats_missing_level_as_none() -> None:
    assert alert_rank(None) == alert_rank(NONE)


def test_alert_rank_covers_every_level() -> None:
    assert sorted(alert_rank(level) for level in AlertLevel) == [0, 1, 2]


@pytest.mark.parametrize(
    ("previous", "level", "expected"),
    [
        (None, NONE, False),
        (None, CAUTION, True),
        (None, WARNING, True),
        (NONE, NONE, False),
        (NONE, CAUTION, True),
        (CAUTION, WARNING, True),
        (CAUTION, CAUTION, False),
        (WARNING, CAUTION, False),
        (WARNING, NONE, False),
        (WARNING, WARNING, False),
    ],
)
def test_is_rise(previous: AlertLevel | None, level: AlertLevel, expected: bool) -> None:
    assert is_rise(previous, level) is expected
