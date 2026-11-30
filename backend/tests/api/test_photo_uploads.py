"""사진 업로드·재시도·전량 기록 쓰기 API 테스트 (스펙 3.3·3.4·3.10, G1·G9).

시드 DB(D=2026-12-05)에는 사진이 없고 D0 발주는 모두 `ordered`·`not_recorded`(NS01 점심만
`npo`)다. 테스트마다 새 DB·새 앱을 쓴다. 실패 응답(404·409·413·422) 뒤에는 `photos` 행과
`<photo_id>.jpg`가 모두 남지 않아야 한다(스펙 3.4 파일 정리 책임).
"""

from __future__ import annotations

import io
from collections.abc import AsyncIterator
from pathlib import Path
from typing import Any

import pytest
from PIL import Image

from app.api.pipeline_schemas import ID_MAX_LENGTH
from app.config import Settings
from app.storage.db import connect
from tests.api.pipeline_support import (
    BREAKFAST_BASELINE_URL,
    DEMO_TEXT,
    RunningApp,
    file_part,
    image_bytes,
    noisy_jpeg,
    photo_files,
    photo_ids,
    post_form,
    running_app,
)
from tests.jobs.support import ORDER_ID, add_post_photo, fetch_one, write_photo_files

PAST = "2026-11-28"
NO_PLAN_DATE = "2027-01-05"
NPO_ORDER_ID = "NS01_2026-12-05_lunch"
SMALL_MAX_BYTES = 2_000
HEIC_LIKE = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 64


@pytest.fixture
async def api(pipeline_db: Path) -> AsyncIterator[RunningApp]:
    async with running_app() as running:
        yield running


def _assert_no_trace(api: RunningApp, db: Path, before: list[str]) -> None:
    assert photo_ids(db) == before
    assert photo_files(api.photos_dir) == []


# ---- 성공 응답 ----


async def test_baseline_upload_returns_201_and_saves_jpeg_under_server_name(
    api: RunningApp, pipeline_db: Path
) -> None:
    response = await api.client.post(
        BREAKFAST_BASELINE_URL, files=file_part(image_bytes(), name="../../evil.jpg")
    )

    assert response.status_code == 201
    body = response.json()
    assert set(body) == {"photo_id", "uploaded_at"}
    photo_id = body["photo_id"]
    row = fetch_one(
        pipeline_db,
        "SELECT kind, status, file_path, uploaded_at FROM photos WHERE photo_id = ?",
        (photo_id,),
    )
    assert (row["kind"], row["status"]) == ("baseline", "done")
    assert row["file_path"] == f"photos/{photo_id}.jpg"
    assert row["uploaded_at"] == body["uploaded_at"]
    assert photo_files(api.photos_dir) == [f"{photo_id}.jpg"]


async def test_post_upload_returns_202_queued_when_baseline_exists(
    api: RunningApp, pipeline_db: Path
) -> None:
    await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(image_bytes()))

    response = await api.client.post(
        "/api/photos", data=post_form(), files=file_part(image_bytes())
    )

    assert response.status_code == 202
    body = response.json()
    assert body == {"photo_id": body["photo_id"], "meal_order_id": ORDER_ID, "status": "queued"}
    assert (api.photos_dir / f"{body['photo_id']}.jpg").is_file()
    await api.settle()


async def test_post_upload_returns_waiting_baseline_without_baseline(api: RunningApp) -> None:
    response = await api.client.post(
        "/api/photos", data=post_form(), files=file_part(image_bytes())
    )

    assert response.status_code == 202
    assert response.json()["status"] == "waiting_baseline"


async def test_png_upload_is_saved_as_jpeg(api: RunningApp) -> None:
    response = await api.client.post(
        BREAKFAST_BASELINE_URL, files=file_part(image_bytes("PNG"), name="tray.png")
    )

    assert response.status_code == 201
    saved = api.photos_dir / f"{response.json()['photo_id']}.jpg"
    with Image.open(io.BytesIO(saved.read_bytes())) as image:
        assert image.format == "JPEG"


async def test_staff_zero_returns_200_recorded(api: RunningApp, pipeline_db: Path) -> None:
    response = await api.client.post(
        f"/api/meal-orders/{ORDER_ID}/staff-zero", json={"reason": "refused"}
    )

    assert response.status_code == 200
    assert response.json() == {
        "meal_order_id": ORDER_ID,
        "record_status": "recorded",
        "staff_zero_reason": "refused",
    }
    row = fetch_one(
        pipeline_db,
        "SELECT record_status, staff_zero_reason FROM meal_orders WHERE meal_order_id = ?",
        (ORDER_ID,),
    )
    assert tuple(row) == ("recorded", "refused")
    await api.settle()


# ---- 재시도 ----


def _failed_photo(db: Path, var_dir: Path) -> str:
    photo_id = add_post_photo(db)
    with connect(db) as conn:
        conn.execute(
            "UPDATE photos SET status = 'failed', stage = 'intake', error = 'boom' "
            "WHERE photo_id = ?",
            (photo_id,),
        )
        conn.execute(
            "UPDATE meal_orders SET record_status = 'failed' WHERE meal_order_id = ?", (ORDER_ID,)
        )
    write_photo_files(db, var_dir)
    return photo_id


async def test_retry_returns_202_queued_for_failed_photo(
    pipeline_db: Path, isolated_var_dir: Path
) -> None:
    photo_id = _failed_photo(pipeline_db, isolated_var_dir)

    async with running_app() as api:
        response = await api.client.post(f"/api/photos/{photo_id}/retry")

        assert response.status_code == 202
        assert response.json() == {"photo_id": photo_id, "status": "queued"}
        await api.settle()


async def test_retry_unknown_photo_is_404(api: RunningApp) -> None:
    response = await api.client.post(f"/api/photos/ph_{'0' * 32}/retry")

    assert response.status_code == 404


async def test_retry_baseline_photo_is_409(api: RunningApp) -> None:
    baseline = await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(image_bytes()))

    response = await api.client.post(f"/api/photos/{baseline.json()['photo_id']}/retry")

    assert response.status_code == 409


# ---- 404·409: 행과 파일이 남지 않음 ----


async def test_duplicate_post_upload_is_409_without_trace(
    api: RunningApp, pipeline_db: Path
) -> None:
    first = await api.client.post("/api/photos", data=post_form(), files=file_part(image_bytes()))
    assert first.status_code == 202
    before = photo_ids(pipeline_db)
    files_before = photo_files(api.photos_dir)

    response = await api.client.post(
        "/api/photos", data=post_form(), files=file_part(image_bytes())
    )

    assert response.status_code == 409
    assert photo_ids(pipeline_db) == before
    assert photo_files(api.photos_dir) == files_before


@pytest.mark.parametrize(
    ("form", "expected"),
    [
        pytest.param(post_form(meal="lunch"), 409, id="npo"),
        pytest.param(post_form(on=PAST), 409, id="past-date"),
        pytest.param(post_form(on=NO_PLAN_DATE), 404, id="no-plan"),
        pytest.param(post_form(patient_id="NS99"), 404, id="unknown-patient"),
    ],
)
async def test_post_upload_rejected_without_trace(
    api: RunningApp, pipeline_db: Path, form: dict, expected: int
) -> None:
    before = photo_ids(pipeline_db)

    response = await api.client.post("/api/photos", data=form, files=file_part(image_bytes()))

    assert response.status_code == expected
    _assert_no_trace(api, pipeline_db, before)


async def test_post_upload_for_patient_without_order_is_409_without_trace(
    pipeline_db: Path,
) -> None:
    with connect(pipeline_db) as conn:
        conn.execute("DELETE FROM meal_orders WHERE meal_order_id = 'NS10_2026-12-05_breakfast'")
    before = photo_ids(pipeline_db)

    async with running_app() as api:
        response = await api.client.post(
            "/api/photos", data=post_form(patient_id="NS10"), files=file_part(image_bytes())
        )

        assert response.status_code == 409
        _assert_no_trace(api, pipeline_db, before)


@pytest.mark.parametrize(
    ("url", "expected"),
    [
        pytest.param(f"/api/meals/{PAST}/breakfast/baseline", 409, id="past-date"),
        pytest.param(f"/api/meals/{NO_PLAN_DATE}/breakfast/baseline", 404, id="no-plan"),
        pytest.param(f"/api/meals/{DEMO_TEXT}/breakfastx/baseline", 422, id="bad-meal"),
        pytest.param("/api/meals/2026-02-30/breakfast/baseline", 422, id="bad-date"),
    ],
)
async def test_baseline_upload_rejected_without_trace(
    api: RunningApp, pipeline_db: Path, url: str, expected: int
) -> None:
    before = photo_ids(pipeline_db)

    response = await api.client.post(url, files=file_part(image_bytes()))

    assert response.status_code == expected
    _assert_no_trace(api, pipeline_db, before)


# ---- 413·422 ----


async def test_upload_over_limit_is_413_without_trace(pipeline_db: Path) -> None:
    data = noisy_jpeg()
    assert len(data) > SMALL_MAX_BYTES
    before = photo_ids(pipeline_db)

    async with running_app(Settings(upload_max_bytes=SMALL_MAX_BYTES)) as api:
        baseline = await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(data))
        post = await api.client.post("/api/photos", data=post_form(), files=file_part(data))

        assert (baseline.status_code, post.status_code) == (413, 413)
        _assert_no_trace(api, pipeline_db, before)


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(image_bytes()[:40], id="corrupt"),
        pytest.param(HEIC_LIKE, id="heic-like"),
        pytest.param("식판 사진이 아닙니다".encode(), id="text"),
        pytest.param(b"", id="empty"),
    ],
)
async def test_invalid_upload_is_422_without_trace(
    api: RunningApp, pipeline_db: Path, data: bytes
) -> None:
    before = photo_ids(pipeline_db)

    baseline = await api.client.post(BREAKFAST_BASELINE_URL, files=file_part(data))
    post = await api.client.post("/api/photos", data=post_form(), files=file_part(data))

    assert (baseline.status_code, post.status_code) == (422, 422)
    _assert_no_trace(api, pipeline_db, before)


async def test_post_upload_with_bad_form_date_is_422(api: RunningApp) -> None:
    response = await api.client.post(
        "/api/photos", data=post_form(on="2026-12-5"), files=file_part(image_bytes())
    )

    assert response.status_code == 422


# ---- 식별자 길이 상한 ----

OVERLONG_ID = "N" * (ID_MAX_LENGTH + 1)


async def test_post_upload_with_overlong_patient_id_is_422_without_trace(
    api: RunningApp, pipeline_db: Path
) -> None:
    before = photo_ids(pipeline_db)

    response = await api.client.post(
        "/api/photos", data=post_form(patient_id=OVERLONG_ID), files=file_part(image_bytes())
    )

    assert response.status_code == 422
    _assert_no_trace(api, pipeline_db, before)


@pytest.mark.parametrize(
    ("url", "body"),
    [
        pytest.param(f"/api/photos/{OVERLONG_ID}/retry", None, id="retry"),
        pytest.param(
            f"/api/meal-orders/{OVERLONG_ID}/staff-zero", {"reason": "refused"}, id="staff-zero"
        ),
    ],
)
async def test_write_route_with_overlong_path_id_is_422(
    api: RunningApp, url: str, body: dict | None
) -> None:
    response = await api.client.post(url, json=body)

    assert response.status_code == 422


async def test_write_route_with_unknown_id_at_length_limit_is_404(api: RunningApp) -> None:
    longest = "N" * ID_MAX_LENGTH

    retry = await api.client.post(f"/api/photos/{longest}/retry")
    staff_zero = await api.client.post(
        f"/api/meal-orders/{longest}/staff-zero", json={"reason": "refused"}
    )

    assert (retry.status_code, staff_zero.status_code) == (404, 404)


async def test_post_upload_task_label_quotes_patient_id(
    api: RunningApp, monkeypatch: pytest.MonkeyPatch
) -> None:
    """사용자 입력은 `repr`로 태스크 라벨에 넣는다(고아 실패 로그에 줄바꿈이 들어가지 않는다)."""
    labels: list[str] = []
    real_run_shielded = api.runtime.tasks.run_shielded

    async def recording_run_shielded(coro: Any, *, label: str) -> Any:
        labels.append(label)
        return await real_run_shielded(coro, label=label)

    monkeypatch.setattr(api.runtime.tasks, "run_shielded", recording_run_shielded)

    response = await api.client.post(
        "/api/photos",
        data=post_form(patient_id="NS01\nERROR forged"),
        files=file_part(image_bytes()),
    )

    assert response.status_code == 404
    (label,) = labels
    assert "\n" not in label
    assert repr("NS01\nERROR forged") in label


# ---- 전량 기록 오류 ----


@pytest.mark.parametrize(
    ("order_id", "body", "expected"),
    [
        pytest.param("NS99_2026-12-05_breakfast", {"reason": "refused"}, 404, id="no-order"),
        pytest.param(NPO_ORDER_ID, {"reason": "refused"}, 409, id="npo"),
        pytest.param(ORDER_ID, {"reason": "sleeping"}, 422, id="bad-reason"),
        pytest.param(ORDER_ID, {"reason": "refused", "note": "x"}, 422, id="extra-field"),
        pytest.param(ORDER_ID, {}, 422, id="missing-reason"),
    ],
)
async def test_staff_zero_errors(
    api: RunningApp, pipeline_db: Path, order_id: str, body: dict, expected: int
) -> None:
    response = await api.client.post(f"/api/meal-orders/{order_id}/staff-zero", json=body)

    assert response.status_code == expected
    row = fetch_one(
        pipeline_db, "SELECT record_status FROM meal_orders WHERE meal_order_id = ?", (ORDER_ID,)
    )
    assert row["record_status"] == "not_recorded"


async def test_staff_zero_twice_is_409(api: RunningApp) -> None:
    url = f"/api/meal-orders/{ORDER_ID}/staff-zero"
    assert (await api.client.post(url, json={"reason": "not_eaten"})).status_code == 200

    response = await api.client.post(url, json={"reason": "refused"})

    assert response.status_code == 409
    await api.settle()
