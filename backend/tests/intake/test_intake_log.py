"""분석 로그 `append_intake_log` 테스트 (스펙 3.6 4단계)."""

from __future__ import annotations

import json
from pathlib import Path

from app.intake.log import append_intake_log
from app.intake.types import EstimationResult, QualityIssue, SlotEstimate, SlotStatus

EXPECTED_FIELDS = {
    "photo_id",
    "meal_order_id",
    "estimator",
    "model_id",
    "latency_ms",
    "image_status",
    "image_issues",
    "slots",
    "raw_response",
    "at",
}


def _result(meal_order_id: str) -> EstimationResult:
    return EstimationResult(
        meal_order_id=meal_order_id,
        slots=(
            SlotEstimate(
                slot_id="slot_1",
                intake_fraction_est=0.5,
                status=SlotStatus.ESTIMATED,
                note="절반 남김",
            ),
            SlotEstimate(
                slot_id="slot_2",
                intake_fraction_est=None,
                status=SlotStatus.NOT_DETERMINABLE,
                quality_issues=(QualityIssue.OCCLUDED,),
            ),
        ),
        image_status=SlotStatus.ESTIMATED,
        image_issues=(),
        estimate_basis="vlm:fake",
        model_id="fake-model",
        latency_ms=42,
        raw_response='{"raw": true}',
    )


def test_append_intake_log_appends_one_json_line_per_call(tmp_path: Path) -> None:
    log_path = tmp_path / "logs" / "intake.jsonl"  # 상위 디렉토리가 아직 없다

    append_intake_log(
        log_path,
        photo_id="photo_1",
        estimator="fake",
        result=_result("NS07_2026-11-23_lunch"),
        at="2026-11-23T12:30:00+09:00",
    )
    append_intake_log(
        log_path,
        photo_id="photo_2",
        estimator="fake",
        result=_result("NS07_2026-11-23_dinner"),
        at="2026-11-23T18:30:00+09:00",
    )

    lines = log_path.read_text(encoding="utf-8").splitlines()
    assert len(lines) == 2
    records = [json.loads(line) for line in lines]
    for record in records:
        assert set(record) == EXPECTED_FIELDS

    first = records[0]
    assert first["photo_id"] == "photo_1"
    assert first["meal_order_id"] == "NS07_2026-11-23_lunch"
    assert first["estimator"] == "fake"
    assert first["model_id"] == "fake-model"
    assert first["latency_ms"] == 42
    assert first["image_status"] == "estimated"
    assert first["image_issues"] == []
    assert first["raw_response"] == '{"raw": true}'
    assert first["at"] == "2026-11-23T12:30:00+09:00"
    assert first["slots"] == [
        {
            "slot_id": "slot_1",
            "intake_fraction_est": 0.5,
            "status": "estimated",
            "quality_issues": [],
            "note": "절반 남김",
        },
        {
            "slot_id": "slot_2",
            "intake_fraction_est": None,
            "status": "not_determinable",
            "quality_issues": ["occluded"],
            "note": "",
        },
    ]
    assert records[1]["photo_id"] == "photo_2"


def test_append_intake_log_keeps_invalid_values_serializable(tmp_path: Path) -> None:
    """검증에 실패한 응답(문자열 상태·bool 비율 등)도 로그에 남는다."""
    log_path = tmp_path / "intake.jsonl"
    invalid = EstimationResult(
        meal_order_id="NS07_2026-11-23_lunch",
        slots=(
            SlotEstimate(
                slot_id="slot_1",
                intake_fraction_est=True,  # type: ignore[arg-type]
                status="estimated",  # type: ignore[arg-type]
            ),
        ),
        image_status=SlotStatus.ESTIMATED,
        image_issues=(),
        estimate_basis="vlm:other",
        model_id="fake-model",
        latency_ms=1,
        raw_response="bad",
    )

    append_intake_log(
        log_path, photo_id="photo_1", estimator="fake", result=invalid, at="2026-11-23T12:30:00"
    )

    record = json.loads(log_path.read_text(encoding="utf-8"))
    assert record["slots"][0]["status"] == "estimated"
    assert record["raw_response"] == "bad"


def test_append_intake_log_keeps_response_that_is_not_estimation_result(tmp_path: Path) -> None:
    """`EstimationResult`가 아닌 응답도 같은 필드로 남기고 원문은 `repr`로 남긴다."""
    log_path = tmp_path / "intake.jsonl"

    append_intake_log(
        log_path,
        photo_id="photo_1",
        estimator="fake",
        result={"meal_order_id": "NS07_2026-11-23_lunch"},
        at="2026-11-23T12:30:00",
    )

    record = json.loads(log_path.read_text(encoding="utf-8"))
    assert set(record) == EXPECTED_FIELDS
    assert record["photo_id"] == "photo_1"
    assert record["meal_order_id"] is None
    assert record["slots"] is None
    assert "NS07_2026-11-23_lunch" in record["raw_response"]
