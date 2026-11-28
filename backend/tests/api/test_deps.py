"""`read_db`의 트랜잭션 모드 전달과 예외 변환 테스트 (스펙 3.1 조회 라우트).

`run_in_db`를 `monkeypatch`로 기록 대체해 넘겨받은 `mode`를 확인한다. 실제 DB는 열지 않는다.
"""

from __future__ import annotations

import sqlite3
from collections.abc import Callable
from pathlib import Path
from types import SimpleNamespace
from typing import cast

import pytest
from fastapi import HTTPException, Request

from app.api import deps as deps_module
from app.api.deps import read_db
from app.services.meals import MealPlanNotFoundError, PatientNotFoundError

DB_PATH = Path("/nonexistent/app.db")


def _request() -> Request:
    state = SimpleNamespace(recommendation_deps=SimpleNamespace(db_path=DB_PATH))
    return cast(Request, SimpleNamespace(app=SimpleNamespace(state=state)))


@pytest.fixture
def calls(monkeypatch: pytest.MonkeyPatch) -> list[dict[str, object]]:
    """`run_in_db` 호출 인자를 기록하고 `fn(None)` 결과를 돌려주는 대체 구현."""
    recorded: list[dict[str, object]] = []

    def fake_run_in_db(
        db_path: Path, fn: Callable[[sqlite3.Connection], object], *, mode: str
    ) -> object:
        recorded.append({"db_path": db_path, "mode": mode})
        return fn(cast(sqlite3.Connection, None))

    monkeypatch.setattr(deps_module, "run_in_db", fake_run_in_db)
    return recorded


def test_read_db_defaults_to_read_mode(calls: list[dict[str, object]]) -> None:
    result = read_db(_request(), lambda _conn: "ok")

    assert result == "ok"
    assert calls == [{"db_path": DB_PATH, "mode": "read"}]


def test_read_db_passes_snapshot_mode(calls: list[dict[str, object]]) -> None:
    result = read_db(_request(), lambda _conn: 7, mode="snapshot")

    assert result == 7
    assert calls == [{"db_path": DB_PATH, "mode": "snapshot"}]


@pytest.mark.parametrize("mode", ["read", "snapshot"])
@pytest.mark.parametrize(
    "error", [MealPlanNotFoundError("계획 없음"), PatientNotFoundError("환자 없음")]
)
def test_read_db_maps_service_errors_in_both_modes(
    calls: list[dict[str, object]], mode: str, error: Exception
) -> None:
    def fail(_conn: sqlite3.Connection) -> None:
        raise error

    with pytest.raises(HTTPException) as caught:
        if mode == "read":
            read_db(_request(), fail)
        else:
            read_db(_request(), fail, mode="snapshot")

    assert caught.value.status_code == 404
    assert caught.value.__cause__ is error
    assert calls[0]["mode"] == mode
