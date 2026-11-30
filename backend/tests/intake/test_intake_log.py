"""분석 로그 `append_intake_log` 테스트 (스펙 3.6 4단계)."""

from __future__ import annotations

import json
import threading
import time
from concurrent.futures import ThreadPoolExecutor
from dataclasses import replace
from pathlib import Path
from typing import Any

import pytest

from app.intake.log import append_intake_log
from app.intake.types import (
    EstimationResponseError,
    EstimationResult,
    QualityIssue,
    SlotEstimate,
    SlotStatus,
)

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
    "error",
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
    assert first["error"] is None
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


class _SplittingHandle:
    """`write` 한 번을 두 번의 부분 쓰기로 나누고 그 사이에 다른 스레드에 양보하는 파일 핸들.

    운영체제가 큰 쓰기를 부분 쓰기로 나눌 수 있는 상황을 결정적으로 흉내 낸다.
    """

    def __init__(self, handle: Any) -> None:
        self._handle = handle

    def __enter__(self) -> _SplittingHandle:
        return self

    def __exit__(self, *exc: object) -> None:
        self._handle.close()

    def write(self, text: str) -> int:
        middle = len(text) // 2
        self._handle.write(text[:middle])
        self._handle.flush()
        time.sleep(0.001)
        self._handle.write(text[middle:])
        self._handle.flush()
        return len(text)


def test_append_intake_log_keeps_lines_whole_under_concurrent_appends(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    """여러 워커 스레드가 큰 줄을 동시에 덧붙여도(부분 쓰기가 생겨도) 줄이 섞이지 않는다."""
    log_path = tmp_path / "intake.jsonl"
    threads_n, per_thread, raw_size = 8, 10, 64 * 1024
    barrier = threading.Barrier(threads_n)
    real_open = Path.open
    monkeypatch.setattr(
        Path, "open", lambda self, *a, **kw: _SplittingHandle(real_open(self, *a, **kw))
    )

    def append_many(index: int) -> None:
        result = replace(_result("NS07_2026-11-23_lunch"), raw_response=str(index) * raw_size)
        barrier.wait()
        for n in range(per_thread):
            append_intake_log(
                log_path, photo_id=f"photo_{index}_{n}", estimator="fake", result=result, at="t"
            )

    with ThreadPoolExecutor(max_workers=threads_n) as pool:
        list(pool.map(append_many, range(threads_n)))
    monkeypatch.undo()

    lines = log_path.read_text(encoding="utf-8").splitlines()
    assert len(lines) == threads_n * per_thread
    for line in lines:
        record = json.loads(line)
        index = record["photo_id"].split("_")[1]
        assert record["raw_response"] == index * raw_size


def test_append_intake_log_records_rejected_response_with_reason(tmp_path: Path) -> None:
    """형식 오류로 거부된 응답은 예외의 원문·모델 정보와 사유를, 발주 ID는 인자로 남긴다."""
    log_path = tmp_path / "intake.jsonl"
    rejected = EstimationResponseError(
        "slot IDs do not match", model_id="mock-model", latency_ms=7, raw_response="{broken"
    )

    append_intake_log(
        log_path,
        photo_id="photo_1",
        estimator="claude",
        result=rejected,
        at="2026-11-23T12:30:00+09:00",
        meal_order_id="NS07_2026-11-23_lunch",
        error="slot IDs do not match",
    )

    record = json.loads(log_path.read_text(encoding="utf-8"))
    assert set(record) == EXPECTED_FIELDS
    assert record["photo_id"] == "photo_1"
    assert record["meal_order_id"] == "NS07_2026-11-23_lunch"
    assert record["model_id"] == "mock-model"
    assert record["latency_ms"] == 7
    assert record["raw_response"] == "{broken"
    assert record["error"] == "slot IDs do not match"
    assert record["slots"] is None
