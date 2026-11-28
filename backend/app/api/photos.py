"""사진 라우터: `GET /api/photos?date=&meal=` (스펙 3.1·3.3·3.10).

사진 목록은 `def` + `read_db(mode="snapshot")`다. 계획 조회와 현재 식후 사진 목록 조회를 한
스냅샷에서 읽는다. 두 쿼리 모두 필수이고 형식이 틀리면 422, 배식 계획이 없으면 404다. 업로드·
재시도(`POST /photos`, `POST /photos/{id}/retry`)는 쓰기 API에서 더한다.
"""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.api.deps import read_db
from app.api.pipeline_schemas import MealDate, PhotoStatusView
from app.nutrition.types import MealType
from app.services.meal_actions import list_photos

router = APIRouter(prefix="/api", tags=["photos"])


@router.get("/photos")
def get_photos(request: Request, date: MealDate, meal: MealType) -> list[PhotoStatusView]:
    """그 끼니의 현재 식후 사진, `patient_id` 순. 계획 없음 → 404, 쿼리 누락·형식 오류 → 422."""
    rows = read_db(request, lambda conn: list_photos(conn, date, meal), mode="snapshot")
    return [PhotoStatusView.model_validate(row) for row in rows]
