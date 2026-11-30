"""쓰기 흐름 도우미 단위 테스트 (스펙 3.3a, 3.4 4단계 파일 정리 책임).

`save_then_write`의 파일 정리(예외면 지움, 취소면 남김), 파일 삭제 실패 로그, 상승 훅 띄우기
(상승 아님·종료 중·훅 예외)를 런타임 대체 객체로 검증한다.
"""

from __future__ import annotations

import asyncio
import io
import logging
import threading
from dataclasses import dataclass
from datetime import date, datetime
from pathlib import Path
from typing import Any, cast

import pytest
from fastapi import UploadFile

from app.api import write_flows
from app.api.write_flows import (
    WriteContext,
    discard_photo_file,
    read_image,
    save_then_write,
    spawn_rise_hook,
)
from app.nutrition.types import AlertLevel
from app.services.meal_outcome import MealOutcome
from app.services.runtime import TaskRegistry
from app.services.unit_of_work import WriteResult

NOW = datetime(2026, 12, 5, 9, 0, 0)


class _Clock:
    def now(self) -> datetime:
        return NOW


class _Writer:
    def __init__(self, error: BaseException | None = None) -> None:
        self.error = error
        self.calls: list[Any] = []

    async def run_write(self, fn: Any) -> Any:
        self.calls.append(fn)
        if self.error is not None:
            raise self.error
        return fn(None).value


@dataclass
class _Runtime:
    writer: _Writer
    tasks: TaskRegistry
    clock: _Clock


def _ctx(tmp_path: Path, writer: _Writer | None = None) -> WriteContext:
    runtime = _Runtime(writer=writer or _Writer(), tasks=TaskRegistry(), clock=_Clock())
    return WriteContext(
        runtime=cast(Any, runtime),
        runner=cast(Any, None),
        recommendation_deps=cast(Any, object()),
        photos_dir=tmp_path / "photos",
        upload_max_bytes=1024,
        normalize_slots=write_flows.new_normalize_slots(),
    )


def _outcome(rose: bool) -> MealOutcome:
    return MealOutcome(
        patient_id="NS01",
        day=date(2026, 12, 5),
        alert_id="alert_NS01_2026-12-05_000001",
        level=AlertLevel.WARNING if rose else AlertLevel.NONE,
        previous_level=AlertLevel.NONE,
        rose=rose,
    )


def _make_write(seen: list[tuple[str, datetime]]) -> Any:
    def make(photo_id: str, now: datetime) -> Any:
        seen.append((photo_id, now))
        return lambda conn: WriteResult(photo_id, ())

    return make


async def test_save_then_write_keeps_file_and_passes_photo_id_and_now(tmp_path: Path) -> None:
    seen: list[tuple[str, datetime]] = []

    value = await save_then_write(_ctx(tmp_path), b"jpeg", _make_write(seen))

    assert seen == [(value, NOW)]
    assert (tmp_path / "photos" / f"{value}.jpg").read_bytes() == b"jpeg"


async def test_save_then_write_deletes_file_when_write_raises(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path, _Writer(error=ValueError("check failed")))
    seen: list[tuple[str, datetime]] = []

    with pytest.raises(ValueError, match="check failed"):
        await save_then_write(ctx, b"jpeg", _make_write(seen))

    assert seen
    assert list((tmp_path / "photos").iterdir()) == []


async def test_save_then_write_keeps_file_when_cancelled(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path, _Writer(error=asyncio.CancelledError()))
    seen: list[tuple[str, datetime]] = []

    with pytest.raises(asyncio.CancelledError):
        await save_then_write(ctx, b"jpeg", _make_write(seen))

    ((photo_id, _),) = seen
    assert (tmp_path / "photos" / f"{photo_id}.jpg").is_file()


def test_discard_photo_file_ignores_missing_file(tmp_path: Path) -> None:
    discard_photo_file(tmp_path / "missing.jpg")


def test_discard_photo_file_logs_warning_when_unlink_fails(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    def broken_unlink(self: Path, missing_ok: bool = False) -> None:
        raise PermissionError("denied")

    monkeypatch.setattr(Path, "unlink", broken_unlink)

    with caplog.at_level(logging.WARNING, logger=write_flows.__name__):
        discard_photo_file(tmp_path / "ph.jpg")

    assert [r.levelno for r in caplog.records] == [logging.WARNING]


async def test_spawn_rise_hook_does_nothing_without_rise(tmp_path: Path) -> None:
    ctx = _ctx(tmp_path)

    spawn_rise_hook(ctx, _outcome(rose=False), label="t")

    assert ctx.runtime.tasks.tasks == frozenset()


async def test_spawn_rise_hook_logs_warning_when_runtime_closed(
    tmp_path: Path, caplog: pytest.LogCaptureFixture
) -> None:
    ctx = _ctx(tmp_path)
    ctx.runtime.tasks.close()

    with caplog.at_level(logging.WARNING, logger=write_flows.__name__):
        spawn_rise_hook(ctx, _outcome(rose=True), label="t")

    assert [r.levelno for r in caplog.records] == [logging.WARNING]


async def test_spawn_rise_hook_logs_hook_failure_without_raising(
    tmp_path: Path, monkeypatch: pytest.MonkeyPatch, caplog: pytest.LogCaptureFixture
) -> None:
    calls: list[tuple[Any, ...]] = []

    async def failing_hook(*args: Any, **kwargs: Any) -> None:
        calls.append(args)
        raise RuntimeError("hook exploded")

    monkeypatch.setattr(write_flows, "on_alert_evaluated", failing_hook)
    ctx = _ctx(tmp_path)

    with caplog.at_level(logging.ERROR, logger=write_flows.__name__):
        spawn_rise_hook(ctx, _outcome(rose=True), label="t")
        (task,) = ctx.runtime.tasks.tasks
        await asyncio.wait_for(task, 5.0)

    assert calls == [("NS01", AlertLevel.NONE, "alert_NS01_2026-12-05_000001")]
    assert [r.levelno for r in caplog.records] == [logging.ERROR]


# ---- 이미지 정규화 동시 실행 상한 ----


class _BlockingNormalize:
    """스레드에서 `release`가 풀릴 때까지 막히는 가짜 `normalize_image`. 동시 실행 수를 잰다."""

    def __init__(self) -> None:
        self._lock = threading.Lock()
        self.release = threading.Semaphore(0)
        self.active = 0
        self.max_active = 0
        self.entered = 0

    def __call__(self, data: bytes) -> bytes:
        with self._lock:
            self.active += 1
            self.entered += 1
            self.max_active = max(self.max_active, self.active)
        try:
            assert self.release.acquire(timeout=5.0), "정규화가 풀리지 않았다"
            return data
        finally:
            with self._lock:
                self.active -= 1


def _upload(data: bytes = b"img") -> UploadFile:
    return UploadFile(io.BytesIO(data))


async def _wait_entered(fake: _BlockingNormalize, count: int) -> None:
    async with asyncio.timeout(5.0):
        while fake.entered < count:
            await asyncio.sleep(0)


async def test_read_image_bounds_concurrent_normalizations(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    fake = _BlockingNormalize()
    monkeypatch.setattr(write_flows, "normalize_image", fake)
    slots = write_flows.new_normalize_slots()
    uploads = 5
    assert write_flows.MAX_CONCURRENT_NORMALIZATIONS < uploads

    tasks = [
        asyncio.create_task(read_image(_upload(), max_bytes=1024, slots=slots))
        for _ in range(uploads)
    ]
    await _wait_entered(fake, write_flows.MAX_CONCURRENT_NORMALIZATIONS)
    for released in range(uploads):
        await _wait_entered(fake, released + 1)
        fake.release.release()
    results = await asyncio.wait_for(asyncio.gather(*tasks), 5.0)

    assert results == [b"img"] * uploads
    assert fake.max_active == write_flows.MAX_CONCURRENT_NORMALIZATIONS


async def test_read_image_keeps_slot_until_thread_finishes_after_cancel(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    """요청이 취소돼도 스레드에서 도는 정규화가 끝날 때까지 자리를 내주지 않는다."""
    fake = _BlockingNormalize()
    monkeypatch.setattr(write_flows, "normalize_image", fake)
    slots = write_flows.new_normalize_slots()
    limit = write_flows.MAX_CONCURRENT_NORMALIZATIONS

    first = [
        asyncio.create_task(read_image(_upload(), max_bytes=1024, slots=slots))
        for _ in range(limit)
    ]
    await _wait_entered(fake, limit)
    for task in first:
        task.cancel()
    await asyncio.gather(*first, return_exceptions=True)
    waiting = asyncio.create_task(read_image(_upload(), max_bytes=1024, slots=slots))
    for _ in range(10):
        await asyncio.sleep(0)

    assert fake.entered == limit  # 취소된 요청의 스레드가 아직 자리를 쥐고 있다
    for _ in range(limit + 1):
        fake.release.release()
    assert await asyncio.wait_for(waiting, 5.0) == b"img"
    assert fake.max_active == limit
