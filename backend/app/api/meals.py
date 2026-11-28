"""끼니 라우터: `GET /api/meta`, `GET /api/meals/{date}/{meal}` (스펙 3.1·3.3·3.10).

조회 라우트는 `def` + `read_db`다(FastAPI 스레드풀의 요청 스레드에서 읽는다). 끼니 조회는 계획·칸·
기준 사진·발주 요약을 여러 쿼리로 읽으므로 `mode="snapshot"`으로 한 시점에 묶는다. 조회는 모든
날짜를 허용한다(시연일 검사는 쓰기에만). 경로의 `date`가 `YYYY-MM-DD` 실제 날짜가 아니거나 `meal`이
`MealType`이 아니면 422, 배식 계획이 없으면 404다. 기준 사진 업로드(`POST …/baseline`)는 쓰기
API에서 더한다.
"""

from __future__ import annotations

from fastapi import APIRouter, Request

from app.api.deps import read_db
from app.api.pipeline_schemas import MealDate, MealDetailOut, MetaOut
from app.nutrition.types import MealType
from app.services.meals import get_meal_detail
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
