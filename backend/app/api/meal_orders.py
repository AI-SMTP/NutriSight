"""발주 라우터: `POST /api/meal-orders/{id}/staff-zero` (스펙 3.3 전량 기록, 3.3a, 3.10).

전량 기록은 `async def`다. "전량 기록 쓰기 → 커밋 → (수준이 올랐으면) 상승 훅 띄우기"를
`run_shielded` 코루틴으로 실행해 요청이 취소돼도 훅은 띄워진다. 응답은 훅을 기다리지 않는다.
요청 본문은 `{reason: refused | not_eaten}`이고 모르는 필드는 422다.
"""

from __future__ import annotations

from functools import partial

from fastapi import APIRouter, Request

from app.api.errors import http_errors
from app.api.pipeline_schemas import PathId, StaffZeroRequest, StaffZeroResult
from app.api.write_flows import WriteContext, spawn_rise_hook
from app.services.meal_actions import StaffZeroReason, StaffZeroRecorded, record_staff_zero

router = APIRouter(prefix="/api", tags=["meal-orders"])


@router.post("/meal-orders/{meal_order_id}/staff-zero")
async def staff_zero(
    request: Request, meal_order_id: PathId, body: StaffZeroRequest
) -> StaffZeroResult:
    """배식 칸마다 섭취 0으로 끼니를 기록한다.

    발주 없음 404, 시연일 아님·`ordered` 아님·쓰기 불가 상태 409,
    잘못된 본문·`meal_order_id` 64자 초과 422.
    """
    ctx = WriteContext.of(request)
    with http_errors():
        recorded = await ctx.shielded(
            _staff_zero_flow(ctx, meal_order_id, body.reason),
            label=f"전량 기록 {meal_order_id!r}",
        )
    return StaffZeroResult.model_validate(recorded)


async def _staff_zero_flow(
    ctx: WriteContext, meal_order_id: str, reason: StaffZeroReason
) -> StaffZeroRecorded:
    """전량 기록 쓰기(커밋·발행) → 수준이 올랐으면 상승 훅을 앱 소유 태스크로 띄운다."""
    recorded = await ctx.runtime.writer.run_write(
        partial(
            record_staff_zero,
            meal_order_id=meal_order_id,
            reason=reason,
            engine=ctx.recommendation_deps.engine,
            now=ctx.runtime.clock.now(),
        )
    )
    spawn_rise_hook(ctx, recorded.outcome, label=f"전량 기록 {meal_order_id!r}")
    return recorded
