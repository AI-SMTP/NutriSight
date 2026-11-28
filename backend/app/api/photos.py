"""사진 라우터: `GET /api/photos?date=&meal=` (스펙 3.1·3.3·3.10).

사진 목록은 `def` + `read_db(mode="snapshot")`다. 계획 조회와 현재 식후 사진 목록 조회를 한
스냅샷에서 읽는다. 두 쿼리 모두 필수이고 형식이 틀리면 422, 배식 계획이 없으면 404다.

식후 사진 업로드(`POST /photos`)와 재시도(`POST /photos/{id}/retry`)는 `async def`다. "쓰기 →
커밋 → 대기열 등록"을 `run_shielded` 코루틴으로 실행해 요청이 취소돼도 커밋된 `queued` 사진은
대기열에 들어간다(`write_flows`). 업로드의 이미지 읽기·검증은 요청 안에서 한다.
"""

from __future__ import annotations

import datetime as dt
from functools import partial
from typing import Annotated

from fastapi import APIRouter, Form, Request, UploadFile, status

from app.api.deps import read_db
from app.api.errors import http_errors
from app.api.pipeline_schemas import (
    ID_MAX_LENGTH,
    MealDate,
    PathId,
    PhotoStatusView,
    PostPhotoAccepted,
    RetryAccepted,
)
from app.api.write_flows import WriteContext, read_image, save_then_write
from app.nutrition.types import MealType
from app.services.meal_actions import PhotoRetried, list_photos, retry_photo
from app.services.meals import PostPhotoRegistered, register_post_photo

QUEUED = "queued"

router = APIRouter(prefix="/api", tags=["photos"])


@router.get("/photos")
def get_photos(request: Request, date: MealDate, meal: MealType) -> list[PhotoStatusView]:
    """그 끼니의 현재 식후 사진, `patient_id` 순. 계획 없음 → 404, 쿼리 누락·형식 오류 → 422."""
    rows = read_db(request, lambda conn: list_photos(conn, date, meal), mode="snapshot")
    return [PhotoStatusView.model_validate(row) for row in rows]


@router.post("/photos", status_code=status.HTTP_202_ACCEPTED)
async def upload_post_photo(
    request: Request,
    file: UploadFile,
    patient_id: Annotated[str, Form(max_length=ID_MAX_LENGTH)],
    date: Annotated[MealDate, Form()],
    meal: Annotated[MealType, Form()],
) -> PostPhotoAccepted:
    """식후 사진을 등록한다. 기준 사진이 있으면 `queued`로 대기열에 넣고, 없으면 `waiting_baseline`.

    계획·환자 없음 404, 시연일 아님·발주 없음·쓰기 불가 상태 409, 상한 초과 413, 빈 파일·손상·
    미지원 형식·잘못된 폼 422(`patient_id` 64자 초과 포함).
    """
    ctx = WriteContext.of(request)
    with http_errors():
        jpeg = await read_image(file, max_bytes=ctx.upload_max_bytes, slots=ctx.normalize_slots)
        registered = await ctx.shielded(
            _post_photo_flow(ctx, jpeg, date, meal, patient_id),
            label=f"식후 사진 등록 {patient_id!r} {date} {meal}",
        )
    return PostPhotoAccepted.model_validate(registered)


async def _post_photo_flow(
    ctx: WriteContext, jpeg: bytes, on: dt.date, meal: MealType, patient_id: str
) -> PostPhotoRegistered:
    """파일 쓰기 → 식후 사진 등록 쓰기(커밋·발행) → `queued`면 대기열에 넣는다."""
    registered = await save_then_write(
        ctx,
        jpeg,
        lambda photo_id, now: partial(
            register_post_photo,
            on=on,
            meal=meal,
            patient_id=patient_id,
            photo_id=photo_id,
            now=now,
        ),
    )
    if registered.status == QUEUED:
        ctx.enqueue_all((registered.photo_id,))
    return registered


@router.post("/photos/{photo_id}/retry", status_code=status.HTTP_202_ACCEPTED)
async def retry(request: Request, photo_id: PathId) -> RetryAccepted:
    """`failed` 현재 식후 사진을 다시 대기열에 넣는다.

    사진 없음 404, 기준 사진·현재 식후 사진 아님·`failed` 아님·시연일 끼니 아님 409,
    `photo_id` 64자 초과 422.
    """
    ctx = WriteContext.of(request)
    with http_errors():
        retried = await ctx.shielded(_retry_flow(ctx, photo_id), label=f"사진 재시도 {photo_id!r}")
    return RetryAccepted.model_validate(retried)


async def _retry_flow(ctx: WriteContext, photo_id: str) -> PhotoRetried:
    """재시도 쓰기(커밋·발행) → 대기열에 넣는다."""
    retried = await ctx.runtime.writer.run_write(
        partial(retry_photo, photo_id=photo_id, now=ctx.runtime.clock.now())
    )
    ctx.enqueue_all((retried.photo_id,))
    return retried
