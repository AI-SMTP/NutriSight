"""조회 API 테스트 (스펙 3.1·3.3·3.10).

대상: `GET /api/meta`, `GET /api/meals/{date}/{meal}`, `GET /api/photos`.

읽기만 하는 테스트는 시드 DB(D=2026-12-05)로 시작한 모듈 앱을 쓴다. 시드에는 사진이 없고 D0 발주는
모두 `ordered`·`not_recorded`(NS01 점심만 `npo`)다. 사진 행이 필요한 테스트는 테스트마다 새 DB를
쓰는 `write_client`에 직접 행을 넣는다. 응답 필드는 `docs/specs/frontend-shell-upload.md`
'데이터 형식'을 따른다.
"""

from __future__ import annotations

import re
import sqlite3
from collections.abc import Callable
from pathlib import Path
from typing import get_args

import pytest
from fastapi import HTTPException
from fastapi.testclient import TestClient

from app.api import deps as deps_module
from app.api.errors import http_errors
from app.api.pipeline_schemas import PhotoOutcome, PhotoStage, PhotoStatus
from app.api.uploads import EmptyUploadError, UploadTooLargeError
from app.config import Settings, storage_paths
from app.intake.image import InvalidImageError
from app.nutrition.types import RecordStatus
from app.services.meals import (
    MealOrderNotFoundError,
    MealPlanNotFoundError,
    MealWriteConflictError,
    PatientNotFoundError,
    PhotoNotFoundError,
)
from app.services.unit_of_work import Mode, run_in_db
from app.storage.db import connect
from app.storage.pipeline import insert_photo, set_order_photo
from app.storage.records import PhotoInsert
from tests.storage.demo import DEMO

D0 = DEMO.isoformat()
PAST = "2026-11-28"
NO_PLAN_DATE = "2030-01-01"
PLAN_ID = "2026-12-05_breakfast_general"
PATIENT_IDS = [f"NS{n:02d}" for n in range(1, 11)]
MEAL_KEYS = {"meal_plan_id", "date", "meal", "slots", "baseline_photo", "orders"}
SLOT_KEYS = {
    "slot_id",
    "position",
    "dish_type",
    "menu_name",
    "served_g",
    "energy_kcal",
    "protein_g",
}
ORDER_KEYS = {
    "meal_order_id",
    "patient_id",
    "display_name",
    "room",
    "order_status",
    "record_status",
    "staff_zero_reason",
    "post_photo",
}
PHOTO_KEYS = {
    "photo_id",
    "meal_order_id",
    "patient_id",
    "display_name",
    "status",
    "stage",
    "outcome",
    "error",
    "uploaded_at",
    "updated_at",
}
UPLOADED_AT = "2026-12-05T08:00:00.000000"
UPDATED_AT = "2026-12-05T08:05:00.000000"


def _photo(
    photo_id: str,
    *,
    kind: str = "post",
    meal_order_id: str | None = None,
    status: str = "done",
    stage: str | None = None,
    outcome: str | None = None,
    error: str | None = None,
) -> PhotoInsert:
    return PhotoInsert(
        photo_id=photo_id,
        kind=kind,
        meal_plan_id=PLAN_ID,
        meal_order_id=meal_order_id,
        uploader_role="caregiver" if kind == "post" else "dietitian",
        file_path=f"photos/{photo_id}.jpg",
        status=status,
        stage=stage,
        outcome=outcome,
        error=error,
        uploaded_at=UPLOADED_AT,
        updated_at=UPDATED_AT,
        data_source="upload",
    )


def _db(settings: Settings) -> Path:
    return storage_paths(settings).app_db


@pytest.fixture
def recorded_modes(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """`read_db`가 `run_in_db`에 넘긴 `mode`를 기록하고 실제 `run_in_db`로 실행한다."""
    modes: list[str] = []

    def recording(
        db_path: Path, fn: Callable[[sqlite3.Connection], object], *, mode: Mode
    ) -> object:
        modes.append(mode)
        return run_in_db(db_path, fn, mode=mode)

    monkeypatch.setattr(deps_module, "run_in_db", recording)
    return modes


# /api/meta -------------------------------------------------------------------


def test_meta_returns_demo_date(client: TestClient) -> None:
    response = client.get("/api/meta")

    assert response.status_code == 200
    assert response.json() == {"demo_date": D0}


# /api/meals/{date}/{meal} ----------------------------------------------------


def test_meal_detail_matches_frontend_data_shape(client: TestClient) -> None:
    response = client.get(f"/api/meals/{D0}/breakfast")

    assert response.status_code == 200
    body = response.json()
    assert set(body) == MEAL_KEYS
    assert body["meal_plan_id"] == PLAN_ID
    assert body["date"] == D0
    assert body["meal"] == "breakfast"
    assert body["baseline_photo"] is None
    assert len(body["slots"]) == 6
    assert [s["slot_id"] for s in body["slots"]] == sorted(s["slot_id"] for s in body["slots"])
    for slot in body["slots"]:
        assert set(slot) == SLOT_KEYS
        if slot["menu_name"] is None:
            assert slot["served_g"] == pytest.approx(0.0)
    assert [o["patient_id"] for o in body["orders"]] == PATIENT_IDS
    first = body["orders"][0]
    assert set(first) == ORDER_KEYS
    assert first["meal_order_id"] == "NS01_2026-12-05_breakfast"
    assert first["order_status"] == "ordered"
    assert first["record_status"] == "not_recorded"
    assert first["staff_zero_reason"] is None
    assert first["post_photo"] is None
    assert isinstance(first["display_name"], str)


def test_meal_detail_shows_npo_order(client: TestClient) -> None:
    body = client.get(f"/api/meals/{D0}/lunch").json()

    ns01 = next(o for o in body["orders"] if o["patient_id"] == "NS01")
    assert ns01["order_status"] == "npo"


def test_meal_detail_allows_past_date(client: TestClient) -> None:
    response = client.get(f"/api/meals/{PAST}/dinner")

    assert response.status_code == 200
    assert response.json()["date"] == PAST


def test_meal_detail_returns_404_without_plan(client: TestClient) -> None:
    response = client.get(f"/api/meals/{NO_PLAN_DATE}/breakfast")

    assert response.status_code == 404


@pytest.mark.parametrize(
    ("on", "meal"),
    [
        ("2026-02-30", "breakfast"),
        ("2026-12-5", "breakfast"),
        ("20261205", "breakfast"),
        ("1764892800", "breakfast"),
        (D0, "breakfastx"),
        (D0, "snack"),
    ],
)
def test_meal_detail_rejects_invalid_date_or_meal(client: TestClient, on: str, meal: str) -> None:
    response = client.get(f"/api/meals/{on}/{meal}")

    assert response.status_code == 422


def test_meal_detail_reads_with_snapshot(client: TestClient, recorded_modes: list[str]) -> None:
    assert client.get(f"/api/meals/{D0}/breakfast").status_code == 200

    assert recorded_modes == ["snapshot"]


def test_meal_detail_includes_baseline_and_post_photo(
    write_client: TestClient, write_settings: Settings
) -> None:
    order = "NS02_2026-12-05_breakfast"
    with connect(_db(write_settings)) as conn:
        insert_photo(conn, _photo("ph_base", kind="baseline"))
        conn.execute(
            "UPDATE meal_plans SET baseline_photo_id = 'ph_base' WHERE meal_plan_id = ?",
            (PLAN_ID,),
        )
        insert_photo(
            conn, _photo("ph_post", meal_order_id=order, status="analyzing", stage="intake")
        )
        set_order_photo(conn, order, post_photo_id="ph_post", record_status=RecordStatus.PENDING)

    body = write_client.get(f"/api/meals/{D0}/breakfast").json()

    assert body["baseline_photo"] == {"photo_id": "ph_base", "uploaded_at": UPLOADED_AT}
    ns02 = next(o for o in body["orders"] if o["patient_id"] == "NS02")
    assert ns02["record_status"] == "pending"
    assert ns02["post_photo"] == {"photo_id": "ph_post", "status": "analyzing", "stage": "intake"}


def test_meal_detail_returns_empty_room_for_null_room(
    write_client: TestClient, write_settings: Settings
) -> None:
    with connect(_db(write_settings)) as conn:
        conn.execute("UPDATE patients SET room = NULL WHERE patient_id = 'NS01'")

    body = write_client.get(f"/api/meals/{D0}/breakfast").json()

    assert body["orders"][0]["room"] == ""


# /api/photos -----------------------------------------------------------------


@pytest.mark.parametrize(
    "query", ["", f"?date={D0}", "?meal=breakfast", "?date=2026-02-30&meal=breakfast"]
)
def test_photos_requires_valid_query(client: TestClient, query: str) -> None:
    response = client.get(f"/api/photos{query}")

    assert response.status_code == 422


def test_photos_returns_404_without_plan(client: TestClient) -> None:
    response = client.get(f"/api/photos?date={NO_PLAN_DATE}&meal=breakfast")

    assert response.status_code == 404


def test_photos_empty_when_no_photos(client: TestClient) -> None:
    response = client.get(f"/api/photos?date={D0}&meal=breakfast")

    assert response.status_code == 200
    assert response.json() == []


def test_photos_returns_only_current_post_photos(
    write_client: TestClient, write_settings: Settings
) -> None:
    ns03 = "NS03_2026-12-05_breakfast"
    ns05 = "NS05_2026-12-05_breakfast"
    with connect(_db(write_settings)) as conn:
        insert_photo(conn, _photo("ph_base", kind="baseline"))
        insert_photo(conn, _photo("ph_old", meal_order_id=ns03, status="not_determinable"))
        insert_photo(
            conn,
            _photo("ph_new", meal_order_id=ns03, status="done", stage="alert", outcome="no_change"),
        )
        insert_photo(
            conn, _photo("ph_fail", meal_order_id=ns05, status="failed", stage="intake", error="x")
        )
        set_order_photo(conn, ns05, post_photo_id="ph_fail", record_status=RecordStatus.FAILED)
        set_order_photo(conn, ns03, post_photo_id="ph_new", record_status=RecordStatus.RECORDED)

    response = write_client.get(f"/api/photos?date={D0}&meal=breakfast")

    assert response.status_code == 200
    body = response.json()
    assert [p["photo_id"] for p in body] == ["ph_new", "ph_fail"]
    assert all(set(p) == PHOTO_KEYS for p in body)
    assert body[0] == {
        "photo_id": "ph_new",
        "meal_order_id": ns03,
        "patient_id": "NS03",
        "display_name": body[0]["display_name"],
        "status": "done",
        "stage": "alert",
        "outcome": "no_change",
        "error": None,
        "uploaded_at": UPLOADED_AT,
        "updated_at": UPDATED_AT,
    }
    assert body[1]["error"] == "x"


def test_photos_reads_with_snapshot(client: TestClient, recorded_modes: list[str]) -> None:
    assert client.get(f"/api/photos?date={D0}&meal=breakfast").status_code == 200

    assert recorded_modes == ["snapshot"]


SCHEMA_SQL = Path(__file__).resolve().parents[2] / "app" / "storage" / "schema.sql"


@pytest.mark.parametrize(
    ("column", "literal"),
    [("status", PhotoStatus), ("stage", PhotoStage), ("outcome", PhotoOutcome)],
)
def test_photo_literals_match_schema_check(column: str, literal: object) -> None:
    photos_ddl = re.search(r"CREATE TABLE photos \((.*?)\n\);", SCHEMA_SQL.read_text("utf-8"), re.S)
    assert photos_ddl is not None
    check = re.search(
        rf"\n\s+{column}\s+TEXT[^\n]*CHECK \({column} IN \((.*?)\)\)", photos_ddl[1], re.S
    )
    assert check is not None, column

    assert set(re.findall(r"'([^']+)'", check[1])) == set(get_args(literal))


# 예외 매핑 -------------------------------------------------------------------


@pytest.mark.parametrize(
    ("error", "status"),
    [
        (MealPlanNotFoundError("계획 없음"), 404),
        (PatientNotFoundError("환자 없음"), 404),
        (MealOrderNotFoundError("발주 없음"), 404),
        (PhotoNotFoundError("사진 없음"), 404),
        (MealWriteConflictError("시연일 아님"), 409),
        (UploadTooLargeError("너무 큼"), 413),
        (InvalidImageError("손상"), 422),
        (EmptyUploadError("빈 파일"), 422),
    ],
)
def test_pipeline_errors_become_http_errors(error: Exception, status: int) -> None:
    with pytest.raises(HTTPException) as caught, http_errors():
        raise error

    assert caught.value.status_code == status
    assert caught.value.detail == str(error)
    assert caught.value.__cause__ is error
