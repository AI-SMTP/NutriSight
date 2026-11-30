"""끼니 라우터: `GET /api/meta`, `GET /api/meals/{date}/{meal}` (스펙 3.1·3.3·3.10).

조회 라우트는 `def` + `read_db`다(FastAPI 스레드풀의 요청 스레드에서 읽는다). 끼니 조회는 계획·칸·
기준 사진·발주 요약을 여러 쿼리로 읽으므로 `mode="snapshot"`으로 한 시점에 묶는다. 조회는 모든
날짜를 허용한다(시연일 검사는 쓰기에만). 경로의 `date`가 `YYYY-MM-DD` 실제 날짜가 아니거나 `meal`이
`MealType`이 아니면 422, 배식 계획이 없으면 404다.

기준 사진 업로드(`POST …/baseline`)는 `async def`다. 이미지 읽기·검증은 요청 안에서, 파일 쓰기 →
등록 쓰기 → 다시 대기열에 넣은 사진 등록은 `run_shielded` 코루틴 안에서 한다(`write_flows`).
"""

from __future__ import annotations

import datetime as dt
from functools import partial

from fastapi import APIRouter, Request, UploadFile, status

from app.api.deps import read_db
from app.api.errors import http_errors
from app.api.pipeline_schemas import BaselineAccepted, MealDate, MealDetailOut, MetaOut
from app.api.write_flows import WriteContext, read_image, save_then_write
from app.nutrition.types import MealType
from app.services.meals import BaselineRegistered, get_meal_detail, register_baseline
from app.storage.queries import get_demo_date

router = APIRouter(prefix="/api", tags=["meals"])


@router.get("/meta")
def get_meta(request: Request) -> MetaOut:
    """시연일(`seed_meta.demo_date`)."""
    return MetaOut(demo_date=read_db(request, get_demo_date))


@router.get("/meals/{date}/{meal}")
def get_meal(request: Request, date: MealDate, meal: MealType) -> MealDetailOut:
    """배식 계획·칸 6개·현재 기준 사진·발주 요약. 계획 없음 → 404, 잘못된 날짜·끼니 → 422."""
    detail = read_db(request, lambda conn: get_meal_detail(conn, date, meal), mode="snapshot")
    return MealDetailOut.model_validate(detail)


@router.post("/meals/{date}/{meal}/baseline", status_code=status.HTTP_201_CREATED)
async def upload_baseline(
    request: Request, date: MealDate, meal: MealType, file: UploadFile
) -> BaselineAccepted:
    """기준 식전 사진을 등록하고 그 끼니의 현재 식후 사진을 다시 분석 대기열에 넣는다.

    계획 없음 404, 시연일 아님 409, 상한 초과 413, 빈 파일·손상·미지원 형식·잘못된 경로 422.
    """
    ctx = WriteContext.of(request)
    with http_errors():
        jpeg = await read_image(file, max_bytes=ctx.upload_max_bytes, slots=ctx.normalize_slots)
        registered = await ctx.shielded(
            _baseline_flow(ctx, jpeg, date, meal), label=f"기준 사진 등록 {date} {meal}"
        )
    return BaselineAccepted.model_validate(registered)


async def _baseline_flow(
    ctx: WriteContext, jpeg: bytes, on: dt.date, meal: MealType
) -> BaselineRegistered:
    """파일 쓰기 → 기준 사진 등록 쓰기(커밋·발행) → 다시 `queued`가 된 사진을 대기열에 넣는다."""
    registered = await save_then_write(
        ctx,
        jpeg,
        lambda photo_id, now: partial(
            register_baseline, on=on, meal=meal, photo_id=photo_id, now=now
        ),
    )
    ctx.enqueue_all(registered.requeued_photo_ids)
    return registered
