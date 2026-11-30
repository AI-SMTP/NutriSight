"""끼니 조회와 기준·식후 사진 등록 서비스 (스펙 3.2 사진 상태 전이, 3.3 서비스 규칙).

모든 함수는 열린 연결을 받는 동기 함수다. 쓰기 함수는 커밋·발행하지 않고 `WriteResult`로
결과와 이벤트를 돌려준다(커밋은 쓰기 실행기, 대기열 등록은 3.3a 쓰기 흐름 몫).
사진 파일은 호출자가 먼저 쓴다(3.4). 여기서는 검사와 행 삽입·상태 변경만 한다.
시연일 검사는 쓰기에만 적용하고 조회는 모든 날짜를 허용한다.
"""

from __future__ import annotations

import sqlite3
from dataclasses import asdict, dataclass
from datetime import date, datetime

from app.events.bus import Event
from app.nutrition.types import MealType, OrderStatus, RecordStatus
from app.services.clock import format_app_timestamp, next_timestamp
from app.services.patients import require_patient
from app.services.ports import PatientNotFoundError
from app.services.unit_of_work import WriteResult
from app.storage import pipeline
from app.storage.photos import PHOTO_SUFFIX
from app.storage.queries import get_demo_date, get_meal_plan
from app.storage.records import MealPlan, MealPlanSlot, PhotoInsert, PhotoRow, PlanOrderRow

__all__ = [
    "PHOTO_STATUS_CHANGED_EVENT",
    "BaselinePhoto",
    "BaselineRegistered",
    "MealDetail",
    "MealOrderNotFoundError",
    "MealOrderSummary",
    "MealPlanNotFoundError",
    "MealWriteConflictError",
    "PatientNotFoundError",
    "PhotoNotFoundError",
    "PostPhotoRef",
    "PostPhotoRegistered",
    "check_order_writable",
    "get_meal_detail",
    "photo_status_event",
    "register_baseline",
    "register_post_photo",
    "requeue_photo",
    "require_demo_day",
    "require_meal_plan",
]

PHOTO_STATUS_CHANGED_EVENT = "photo.status_changed"
PHOTO_DIR_NAME = "photos"
DATA_SOURCE_UPLOAD = "upload"
WRITABLE_RECORD_STATUSES = frozenset({RecordStatus.NOT_RECORDED, RecordStatus.NOT_DETERMINABLE})
# 기준 사진 등록·교체 때 다시 대기열에 넣는 현재 식후 사진 상태 (스펙 3.3 기준 사진 등록 3단계)
REQUEUE_STATUSES = frozenset(
    {"waiting_baseline", "queued", "analyzing", "done", "not_determinable", "failed"}
)


# 예외 ----------------------------------------------------------------------


class MealServiceError(Exception):
    """끼니·사진 서비스 예외의 공통 기반. 환자 없음은 포트의 `PatientNotFoundError`를 쓴다."""


class MealPlanNotFoundError(MealServiceError):
    """그 날짜·끼니의 배식 계획(`general`)이 없다 (404)."""


class MealOrderNotFoundError(MealServiceError):
    """발주가 없다 (404, 전량 기록)."""


class PhotoNotFoundError(MealServiceError):
    """사진이 없다 (404, 재시도)."""


class MealWriteConflictError(MealServiceError):
    """시연일이 아니거나 발주 상태가 쓰기를 허용하지 않는다 (409)."""


# 레코드 --------------------------------------------------------------------


@dataclass(frozen=True)
class PostPhotoRef:
    """발주에 현재 연결된 식후 사진 요약."""

    photo_id: str
    status: str
    stage: str | None


@dataclass(frozen=True)
class MealOrderSummary:
    """화면 ② 환자 목록·업로드 현황용 발주 요약."""

    meal_order_id: str
    patient_id: str
    display_name: str
    room: str | None
    order_status: OrderStatus
    record_status: RecordStatus
    staff_zero_reason: str | None
    post_photo: PostPhotoRef | None


@dataclass(frozen=True)
class BaselinePhoto:
    """끼니의 현재 기준 식전 사진."""

    photo_id: str
    uploaded_at: str


@dataclass(frozen=True)
class MealDetail:
    """끼니 조회 결과. `slots`는 `slot_id` 순, `orders`는 `patient_id` 순이다."""

    meal_plan_id: str
    on: date
    meal: MealType
    slots: tuple[MealPlanSlot, ...]
    baseline_photo: BaselinePhoto | None
    orders: tuple[MealOrderSummary, ...]


@dataclass(frozen=True)
class BaselineRegistered:
    """기준 사진 등록 결과. `requeued_photo_ids`는 커밋 뒤 대기열에 넣을 사진(`patient_id` 순)."""

    photo_id: str
    meal_plan_id: str
    uploaded_at: str
    requeued_photo_ids: tuple[str, ...]


@dataclass(frozen=True)
class PostPhotoRegistered:
    """식후 사진 등록 결과. `status`가 `queued`면 커밋 뒤 대기열에 넣는다."""

    photo_id: str
    meal_order_id: str
    status: str


# 공통 검사 -----------------------------------------------------------------


def require_meal_plan(conn: sqlite3.Connection, on: date, meal: MealType) -> MealPlan:
    """그 날짜·끼니의 일반식 배식 계획. 없으면 `MealPlanNotFoundError`."""
    plan = get_meal_plan(conn, on, meal)
    if plan is None:
        raise MealPlanNotFoundError(f"배식 계획이 없다: {on.isoformat()} {meal}")
    return plan


def require_demo_day(conn: sqlite3.Connection, on: date) -> None:
    """쓰기 대상 끼니의 날짜가 시연일이 아니면 `MealWriteConflictError`."""
    demo_date = get_demo_date(conn)
    if on != demo_date:
        raise MealWriteConflictError(
            f"시연일({demo_date.isoformat()}) 끼니만 쓸 수 있다: {on.isoformat()}"
        )


def check_order_writable(order_status: OrderStatus, record_status: RecordStatus) -> None:
    """`ordered`가 아니거나 기록 상태가 `not_recorded`·`not_determinable`이 아니면 409."""
    if order_status != OrderStatus.ORDERED:
        raise MealWriteConflictError(f"발주 상태가 ordered가 아니다: {order_status}")
    if record_status not in WRITABLE_RECORD_STATUSES:
        raise MealWriteConflictError(f"기록 상태가 쓰기를 허용하지 않는다: {record_status}")


# 이벤트 --------------------------------------------------------------------


def photo_status_event(photo: PhotoRow, *, patient_id: str | None, at: str) -> Event:
    """`photo.status_changed` 이벤트(스펙 3.8). 기준 사진이면 `patient_id`에 None을 넘긴다."""
    return Event(
        PHOTO_STATUS_CHANGED_EVENT,
        {
            "photo_id": photo.photo_id,
            "kind": photo.kind,
            "patient_id": patient_id,
            "meal_plan_id": photo.meal_plan_id,
            "meal_order_id": photo.meal_order_id,
            "status": photo.status,
            "stage": photo.stage,
            "outcome": photo.outcome,
            "at": at,
        },
    )


# 끼니 조회 -----------------------------------------------------------------


def get_meal_detail(conn: sqlite3.Connection, on: date, meal: MealType) -> MealDetail:
    """배식 계획·칸·현재 기준 사진·발주 요약. 계획이 없으면 `MealPlanNotFoundError`."""
    plan = require_meal_plan(conn, on, meal)
    return MealDetail(
        meal_plan_id=plan.meal_plan_id,
        on=plan.on,
        meal=plan.meal,
        slots=plan.slots,
        baseline_photo=_baseline_photo(conn, plan.baseline_photo_id),
        orders=tuple(
            _order_summary(row) for row in pipeline.list_plan_orders(conn, plan.meal_plan_id)
        ),
    )


def _baseline_photo(conn: sqlite3.Connection, photo_id: str | None) -> BaselinePhoto | None:
    photo = None if photo_id is None else pipeline.get_photo(conn, photo_id)
    return None if photo is None else BaselinePhoto(photo.photo_id, photo.uploaded_at)


def _order_summary(row: PlanOrderRow) -> MealOrderSummary:
    post = None
    if row.post_photo_id is not None and row.post_status is not None:
        post = PostPhotoRef(row.post_photo_id, row.post_status, row.post_stage)
    return MealOrderSummary(
        meal_order_id=row.meal_order_id,
        patient_id=row.patient_id,
        display_name=row.display_name,
        room=row.room,
        order_status=row.order_status,
        record_status=row.record_status,
        staff_zero_reason=row.staff_zero_reason,
        post_photo=post,
    )


# 사진 등록 -----------------------------------------------------------------


def _new_photo(
    *,
    photo_id: str,
    kind: str,
    meal_plan_id: str,
    meal_order_id: str | None,
    uploader_role: str,
    status: str,
    at: str,
) -> PhotoInsert:
    return PhotoInsert(
        photo_id=photo_id,
        kind=kind,
        meal_plan_id=meal_plan_id,
        meal_order_id=meal_order_id,
        uploader_role=uploader_role,
        file_path=f"{PHOTO_DIR_NAME}/{photo_id}{PHOTO_SUFFIX}",
        status=status,
        stage=None,
        outcome=None,
        error=None,
        uploaded_at=at,
        updated_at=at,
        data_source=DATA_SOURCE_UPLOAD,
    )


def _inserted(conn: sqlite3.Connection, photo: PhotoInsert) -> PhotoRow:
    pipeline.insert_photo(conn, photo)
    return PhotoRow(**asdict(photo))


def register_baseline(
    conn: sqlite3.Connection, on: date, meal: MealType, *, photo_id: str, now: datetime
) -> WriteResult[BaselineRegistered]:
    """기준 사진 행을 넣고 계획의 기준 사진을 바꾼 뒤 현재 식후 사진을 다시 대기열 상태로 둔다.

    `daily_intakes`·`alerts`는 다시 계산하지 않는다(스펙 3.3). `now`는 앱 시계 현재 시각이다.
    """
    plan = require_meal_plan(conn, on, meal)
    require_demo_day(conn, on)

    at = format_app_timestamp(now)
    baseline = _inserted(
        conn,
        _new_photo(
            photo_id=photo_id,
            kind="baseline",
            meal_plan_id=plan.meal_plan_id,
            meal_order_id=None,
            uploader_role="dietitian",
            status="done",
            at=at,
        ),
    )
    pipeline.set_plan_baseline(conn, plan.meal_plan_id, photo_id)

    events = [photo_status_event(baseline, patient_id=None, at=at)]
    requeued: list[str] = []
    for current in pipeline.list_current_post_photos(conn, plan.meal_plan_id):
        if current.status not in REQUEUE_STATUSES:
            continue
        photo = requeue_photo(conn, current.photo_id, current.status, current.updated_at, now)
        pipeline.set_order_photo(
            conn,
            current.meal_order_id,
            post_photo_id=photo.photo_id,
            record_status=RecordStatus.PENDING,
        )
        events.append(photo_status_event(photo, patient_id=current.patient_id, at=photo.updated_at))
        requeued.append(photo.photo_id)

    value = BaselineRegistered(photo_id, plan.meal_plan_id, at, tuple(requeued))
    return WriteResult(value, tuple(events))


def requeue_photo(
    conn: sqlite3.Connection, photo_id: str, status: str, updated_at: str, now: datetime
) -> PhotoRow:
    """사진을 `queued`로 바꾸고(`stage`·`outcome`·`error` 비움) 바뀐 행을 돌려준다."""
    _, token = next_timestamp(now, updated_at)
    changed = pipeline.update_photo_status(
        conn,
        photo_id,
        expected_status=status,
        expected_updated_at=updated_at,
        status="queued",
        stage=None,
        outcome=None,
        error=None,
        updated_at=token,
    )
    photo = pipeline.get_photo(conn, photo_id)
    if not changed or photo is None:
        # 같은 쓰기 트랜잭션 안에서 방금 읽은 행이라 일어나지 않는다.
        raise RuntimeError(f"사진 상태를 바꾸지 못했다: {photo_id}")
    return photo


def register_post_photo(
    conn: sqlite3.Connection,
    on: date,
    meal: MealType,
    patient_id: str,
    *,
    photo_id: str,
    now: datetime,
) -> WriteResult[PostPhotoRegistered]:
    """검사 뒤 식후 사진 행을 넣고 발주의 현재 식후 사진으로 둔다(스펙 3.3 식후 사진 등록).

    계획·환자 없음은 404, 시연일 아님·그 계획에 발주 없음·쓰기 불가 상태는 409 예외다.
    기준 사진이 있으면 `queued`, 없으면 `waiting_baseline`으로 만든다.
    """
    plan = require_meal_plan(conn, on, meal)
    require_patient(conn, patient_id)
    require_demo_day(conn, on)
    order = pipeline.get_plan_order(conn, plan.meal_plan_id, patient_id)
    if order is None:
        raise MealWriteConflictError(f"그 끼니에 환자 발주가 없다: {patient_id}")
    check_order_writable(order.order_status, order.record_status)

    at = format_app_timestamp(now)
    status = "queued" if plan.baseline_photo_id is not None else "waiting_baseline"
    photo = _inserted(
        conn,
        _new_photo(
            photo_id=photo_id,
            kind="post",
            meal_plan_id=plan.meal_plan_id,
            meal_order_id=order.meal_order_id,
            uploader_role="caregiver",
            status=status,
            at=at,
        ),
    )
    pipeline.set_order_photo(
        conn, order.meal_order_id, post_photo_id=photo_id, record_status=RecordStatus.PENDING
    )
    value = PostPhotoRegistered(photo_id, order.meal_order_id, status)
    return WriteResult(value, (photo_status_event(photo, patient_id=patient_id, at=at),))
