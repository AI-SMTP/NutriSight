"""사진 파이프라인 HTTP API 요청·응답 모델 (스펙 3.10).

필드 이름은 화면 ①② 임시 계약(`docs/specs/frontend-shell-upload.md` '데이터 형식') 그대로다.
서비스 결과(frozen dataclass)와 필드 이름이 같은 모델은 `from_attributes`로
`Model.model_validate(view)`가 그대로 읽는다(tuple은 list로 검증된다). 이름이 다른 필드는
`validation_alias`(`MealDetailOut.date` ← `on`)로 맞춘다. 시각(`uploaded_at`·`updated_at`)은 앱
시각 저장 문자열 그대로 돌려준다. 요청 모델은 모르는 필드를 거부한다(`extra="forbid"`, 422).

경로·쿼리의 날짜는 `MealDate`로 받는다: `YYYY-MM-DD` 형식이면서 실제 날짜여야 하고, 아니면 422다.
"""

from __future__ import annotations

import datetime as dt
import re
from typing import Annotated, Literal

from fastapi import Path
from pydantic import BaseModel, BeforeValidator, ConfigDict, Field

from app.nutrition.types import MealType, OrderStatus, RecordStatus
from app.storage.seed_models import DishType, StaffZeroReason

PhotoStatus = Literal[
    "uploaded", "waiting_baseline", "queued", "analyzing", "done", "not_determinable", "failed"
]
PhotoStage = Literal["intake", "nutrition", "alert", "recommendation"]
PhotoOutcome = Literal["no_change", "alert_changed", "warning_raised"]

# 사용자가 보내는 식별자(폼 `patient_id`, 경로 `photo_id`·`meal_order_id`)의 최대 길이.
# 넘으면 422다. 형식은 검사하지 않는다(형식이 맞지 않아도 없는 ID는 404다).
ID_MAX_LENGTH = 64
PathId = Annotated[str, Path(max_length=ID_MAX_LENGTH)]

_ISO_DATE_TEXT = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def _meal_date_text(value: object) -> object:
    """경로·쿼리 날짜를 `YYYY-MM-DD` 문자열로 한정한다. 실제 날짜 변환은 Pydantic에 맡긴다.

    Pydantic의 기본 날짜 해석은 숫자 문자열(유닉스 시각)도 받으므로 형식을 먼저 거른다.
    """
    if isinstance(value, str) and _ISO_DATE_TEXT.fullmatch(value):
        return value
    raise ValueError("날짜는 YYYY-MM-DD 문자열이어야 한다")


# `YYYY-MM-DD` 문자열만 받는 끼니 날짜 입력 타입 (스펙 3.3 공통 검사).
MealDate = Annotated[dt.date, BeforeValidator(_meal_date_text)]


def _room_text(value: object) -> object:
    """병실이 없으면(`patients.room` NULL) 빈 문자열로 바꾼다. 화면 계약은 `room: string`이다."""
    return "" if value is None else value


# 화면 계약(`MealOrderSummary.room: string`)에 맞춘 병실. DB 열은 NULL을 허용한다.
RoomText = Annotated[str, BeforeValidator(_room_text)]


class _ViewModel(BaseModel):
    """서비스 결과 객체의 속성을 읽어 검증하는 응답 모델 기반."""

    model_config = ConfigDict(from_attributes=True)


class _RequestModel(BaseModel):
    """요청 본문 기반. 모르는 필드는 422로 거부한다."""

    model_config = ConfigDict(extra="forbid")


# 조회 ----------------------------------------------------------------------


class MetaOut(BaseModel):
    """시연 메타 정보. `demo_date`는 DB의 `seed_meta.demo_date`다."""

    demo_date: dt.date


class SlotOut(_ViewModel):
    """배식 칸 하나. 미배식 칸은 `menu_name = null`, `served_g = 0`이다."""

    slot_id: str
    position: str
    dish_type: DishType
    menu_name: str | None
    served_g: float
    energy_kcal: float
    protein_g: float


class PostPhotoOut(_ViewModel):
    """발주에 현재 연결된 식후 사진 요약."""

    photo_id: str
    status: PhotoStatus
    stage: PhotoStage | None


class MealOrderSummaryOut(_ViewModel):
    """화면 ② 환자 목록·업로드 현황용 발주 요약. 병실이 없으면 `room = ""`다."""

    meal_order_id: str
    patient_id: str
    display_name: str
    room: RoomText
    order_status: OrderStatus
    record_status: RecordStatus
    staff_zero_reason: StaffZeroReason | None
    post_photo: PostPhotoOut | None


class BaselinePhotoOut(_ViewModel):
    """끼니의 현재 기준 식전 사진."""

    photo_id: str
    uploaded_at: str


class MealDetailOut(_ViewModel):
    """끼니 조회 결과. `slots`는 `slot_id` 순, `orders`는 `patient_id` 순이다."""

    meal_plan_id: str
    date: dt.date = Field(validation_alias="on")  # 서비스 `MealDetail.on`을 읽는다
    meal: MealType
    slots: list[SlotOut]
    baseline_photo: BaselinePhotoOut | None
    orders: list[MealOrderSummaryOut]


class PhotoStatusView(_ViewModel):
    """끼니의 현재 식후 사진 한 장 (사진 목록)."""

    photo_id: str
    meal_order_id: str
    patient_id: str
    display_name: str
    status: PhotoStatus
    stage: PhotoStage | None
    outcome: PhotoOutcome | None
    error: str | None
    uploaded_at: str
    updated_at: str


# 쓰기 응답 -----------------------------------------------------------------


class BaselineAccepted(_ViewModel):
    """기준 사진 등록 201 응답."""

    photo_id: str
    uploaded_at: str


class PostPhotoAccepted(_ViewModel):
    """식후 사진 등록 202 응답."""

    photo_id: str
    meal_order_id: str
    status: PhotoStatus


class RetryAccepted(_ViewModel):
    """재시도 202 응답. 상태는 항상 `queued`다."""

    photo_id: str
    status: Literal["queued"]


class StaffZeroRequest(_RequestModel):
    """전량 기록 요청."""

    reason: StaffZeroReason


class StaffZeroResult(_ViewModel):
    """전량 기록 200 응답."""

    meal_order_id: str
    record_status: Literal["recorded"]
    staff_zero_reason: StaffZeroReason
