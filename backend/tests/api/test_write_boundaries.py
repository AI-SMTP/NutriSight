"""쓰기 흐름의 실행 경계 테스트 (스펙 3.3a 검증 표, 3.4 파일 정리 책임).

쓰기 라우트는 "쓰기 → 커밋 → 후속 작업(대기열 등록·훅 띄우기)"을 한 코루틴으로 묶어
`run_shielded`로 실행한다. 시점은 다음 두 가지로 고정한다.

- 커밋 전: 라우터 모듈의 서비스 함수를 쓰기 실행기 스레드에서 `threading.Event`로 막는 함수로
  바꾼다(라우트는 서비스를 호출 시점에 모듈 속성으로 찾는다).
- 커밋 뒤·대기열 등록 전: 앱 런타임 쓰기 실행기의 `run_write`를, 첫 호출만 결과를 받은 뒤
  `asyncio.Event`로 멈추는 함수로 바꾼다.

요청 취소는 `httpx.ASGITransport` 요청 태스크를 취소해 흉내 낸다(같은 태스크에서 라우트가 돈다).
"""

from __future__ import annotations

import asyncio
import threading
from collections.abc import Callable
from pathlib import Path
from typing import Any

import pytest

from app import wiring
from app.api import meal_orders as meal_orders_api
from app.api import photos as photos_api
from app.config import Settings
from app.nutrition.types import AlertLevel
from tests.api.pipeline_support import (
    BREAKFAST_BASELINE_URL,
    RunningApp,
    file_part,
    image_bytes,
    photo_files,
    post_form,
    running_app,
    wait_thread_event,
)
from tests.jobs.support import (
    ORDER_ID,
    TIMEOUT,
    LevelEngine,
    alert_rows,
    card_rows,
    fetch_all,
    photo_state,
    wait_set,
)
from tests.services.generation import ScriptedGenerator

WARNING_ENGINE = "warning"
DANGLING_PHOTO_ID = f"ph_{'f' * 32}"


def _post_photo_ids(db: Path) -> list[str]:
    return [row[0] for row in fetch_all(db, "SELECT photo_id FROM photos WHERE kind = 'post'")]


async def _upload_baseline(api: RunningApp) -> str:
    response = await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(image_bytes()))
    assert response.status_code == 201
    return response.json()["photo_id"]


def _start_post_upload(api: RunningApp) -> asyncio.Task[Any]:
    return asyncio.create_task(
        api.client.post("/api/photos", data=post_form(), files=file_part(image_bytes()))
    )


async def _cancel(task: asyncio.Task[Any]) -> None:
    task.cancel()
    with pytest.raises(asyncio.CancelledError):
        await task


class ThreadGate:
    """쓰기 실행기 스레드에서 서비스 함수를 감싸, 들어온 것을 알리고 풀릴 때까지 막는다."""

    def __init__(self) -> None:
        self.entered = threading.Event()
        self.release = threading.Event()

    def wrap(self, real: Callable[..., Any]) -> Callable[..., Any]:
        def gated(*args: Any, **kwargs: Any) -> Any:
            self.entered.set()
            if not self.release.wait(TIMEOUT):
                raise TimeoutError("테스트 게이트가 풀리지 않았다")
            return real(*args, **kwargs)

        return gated


class CommitGate:
    """`run_write` 첫 호출만 커밋·발행이 끝난 뒤 `gate`가 풀릴 때까지 멈춘다."""

    def __init__(self, api: RunningApp, monkeypatch: pytest.MonkeyPatch) -> None:
        self.committed = asyncio.Event()
        self.gate = asyncio.Event()
        self._used = False
        real = api.runtime.writer.run_write

        async def gated(fn: Callable[..., Any]) -> Any:
            value = await real(fn)
            if not self._used:
                self._used = True
                self.committed.set()
                await self.gate.wait()
            return value

        monkeypatch.setattr(api.runtime.writer, "run_write", gated)


# ---- 커밋 전 취소 ----


async def test_post_upload_cancelled_before_commit_is_still_processed(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = ThreadGate()
    async with running_app() as api:
        await _upload_baseline(api)
        monkeypatch.setattr(
            photos_api, "register_post_photo", gate.wrap(photos_api.register_post_photo)
        )
        request = _start_post_upload(api)
        try:
            await wait_thread_event(gate.entered)
            await _cancel(request)
            assert _post_photo_ids(pipeline_db) == []
        finally:
            gate.release.set()
        await api.settle()

        (photo_id,) = _post_photo_ids(pipeline_db)
        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert (api.photos_dir / f"{photo_id}.jpg").is_file()


# ---- 커밋 실패 주입 ----


def _failing_commit(real: Callable[..., Any]) -> Callable[..., Any]:
    """`real`을 실행한 뒤 지연 외래 키 위반을 남겨 `fn` 반환 뒤 커밋에서 실패하게 한다."""

    def failing_commit(conn: Any, *args: Any, **kwargs: Any) -> Any:
        result = real(conn, *args, **kwargs)
        conn.execute(
            "UPDATE meal_orders SET post_photo_id = ? WHERE meal_order_id = ?",
            (DANGLING_PHOTO_ID, ORDER_ID),
        )
        return result

    return failing_commit


async def test_commit_failure_returns_500_and_leaves_no_row_or_file(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    failing_commit = _failing_commit(photos_api.register_post_photo)

    async with running_app(raise_app_exceptions=False) as api:
        baseline_id = await _upload_baseline(api)
        monkeypatch.setattr(photos_api, "register_post_photo", failing_commit)

        response = await api.client.post(
            "/api/photos", data=post_form(), files=file_part(image_bytes())
        )

        assert response.status_code == 500
        assert _post_photo_ids(pipeline_db) == []
        assert photo_files(api.photos_dir) == [f"{baseline_id}.jpg"]


async def test_cancelled_upload_with_commit_failure_leaves_no_row_or_file(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    gate = ThreadGate()
    failing_commit = gate.wrap(_failing_commit(photos_api.register_post_photo))
    async with running_app() as api:
        baseline_id = await _upload_baseline(api)
        monkeypatch.setattr(photos_api, "register_post_photo", failing_commit)
        request = _start_post_upload(api)
        try:
            await wait_thread_event(gate.entered)
            await _cancel(request)
        finally:
            gate.release.set()
        await api.settle()

        assert _post_photo_ids(pipeline_db) == []
        assert photo_files(api.photos_dir) == [f"{baseline_id}.jpg"]


# ---- 커밋 뒤·대기열 등록 전 취소 ----


async def test_post_upload_cancelled_after_commit_before_enqueue_is_processed(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with running_app() as api:
        await _upload_baseline(api)
        gate = CommitGate(api, monkeypatch)
        request = _start_post_upload(api)
        await wait_set(gate.committed)
        (photo_id,) = _post_photo_ids(pipeline_db)
        assert photo_state(pipeline_db, photo_id)[0] == "queued"

        await _cancel(request)
        gate.gate.set()
        await api.settle()

        assert photo_state(pipeline_db, photo_id)[0] == "done"


# ---- 전량 기록 상승 + 요청 취소 ----


async def test_staff_zero_rise_with_cancelled_request_still_creates_card(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch, register: Any
) -> None:
    register(wiring.NUTRITION_ENGINES, WARNING_ENGINE, LevelEngine(AlertLevel.WARNING))
    gate = ThreadGate()
    monkeypatch.setattr(
        meal_orders_api, "record_staff_zero", gate.wrap(meal_orders_api.record_staff_zero)
    )
    async with running_app(Settings(nutrition_engine=WARNING_ENGINE)) as api:
        assert card_rows(pipeline_db) == []
        request = asyncio.create_task(
            api.client.post(f"/api/meal-orders/{ORDER_ID}/staff-zero", json={"reason": "refused"})
        )
        try:
            await wait_thread_event(gate.entered)
            await _cancel(request)
        finally:
            gate.release.set()
        await api.settle()

        latest_alert = alert_rows(pipeline_db)[-1][0]
        assert [(alert, status) for _, alert, status in card_rows(pipeline_db)] == [
            (latest_alert, "active")
        ]


async def test_staff_zero_rise_response_does_not_wait_for_hook(
    pipeline_db: Path, register: Any
) -> None:
    register(wiring.NUTRITION_ENGINES, WARNING_ENGINE, LevelEngine(AlertLevel.WARNING))
    hook_gate = asyncio.Event()
    generator = ScriptedGenerator(gate=hook_gate)
    register(wiring.RECOMMENDATION_GENERATORS, "gated", generator)
    async with running_app(Settings(nutrition_engine=WARNING_ENGINE, recommender="gated")) as api:
        response = await asyncio.wait_for(
            api.client.post(f"/api/meal-orders/{ORDER_ID}/staff-zero", json={"reason": "refused"}),
            TIMEOUT,
        )
        assert response.status_code == 200
        await wait_set(generator.entered)
        assert card_rows(pipeline_db) == []

        hook_gate.set()
        await api.settle()
        assert len(card_rows(pipeline_db)) == 1


# ---- 커밋 뒤·대기열 등록 전 앱 종료 → 재시작 ----


async def test_shutdown_after_commit_before_enqueue_is_recovered_on_restart(
    pipeline_db: Path, monkeypatch: pytest.MonkeyPatch
) -> None:
    async with running_app() as first:
        await _upload_baseline(first)
        gate = CommitGate(first, monkeypatch)
        request = _start_post_upload(first)
        await wait_set(gate.committed)
        (photo_id,) = _post_photo_ids(pipeline_db)
    await asyncio.wait_for(asyncio.gather(request, return_exceptions=True), TIMEOUT)
    assert photo_state(pipeline_db, photo_id)[0] == "queued"

    async with running_app() as second:
        await second.settle()

        assert photo_state(pipeline_db, photo_id)[0] == "done"
        assert (second.photos_dir / f"{photo_id}.jpg").is_file()
