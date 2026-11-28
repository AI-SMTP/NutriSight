"""사진 파이프라인의 쓰기·조회 SQL (스펙 3.1 저장소 계층).

사진·발주·칸별 섭취·일별 섭취·판정 쓰기와 사진 조회만 둔다. 상태 규칙 검사·커밋·이벤트 발행·
시각 생성(`next_timestamp`)은 서비스와 작업 실행기가 맡는다.
**현재 식후 사진**은 `meal_orders.post_photo_id`가 가리키는 사진이다(스펙 3.2).
"""

from __future__ import annotations

import sqlite3
from collections.abc import Iterable
from dataclasses import asdict, fields
from datetime import date

from app.nutrition.types import AlertResult, DailyIntake, MealType, OrderStatus, RecordStatus
from app.storage.codec import alert_columns, daily_intake_columns, quality_issues_to_json
from app.storage.records import (
    OrderStateRow,
    PhotoInsert,
    PhotoRow,
    PhotoStatusRow,
    PlanOrderRow,
    SlotIntakeRow,
)

_PHOTO_COLUMNS = tuple(f.name for f in fields(PhotoInsert))
_PHOTO_SELECT = ", ".join(f"ph.{name}" for name in _PHOTO_COLUMNS)
_IN_PROGRESS_STATUSES = ("uploaded", "queued", "analyzing")
_T3_SEQ_GLOB = "[0-9]" * 6


def _insert(conn: sqlite3.Connection, table: str, columns: dict[str, object]) -> None:
    names = ", ".join(columns)
    marks = ", ".join("?" for _ in columns)
    conn.execute(f"INSERT INTO {table} ({names}) VALUES ({marks})", tuple(columns.values()))


# 사진 ----------------------------------------------------------------------


def _photo(row: sqlite3.Row) -> PhotoRow:
    return PhotoRow(**dict(row))


def insert_photo(conn: sqlite3.Connection, photo: PhotoInsert) -> None:
    """사진 한 행을 넣는다."""
    _insert(conn, "photos", asdict(photo))


def get_photo(conn: sqlite3.Connection, photo_id: str) -> PhotoRow | None:
    """ID로 사진을 읽는다. 종류·상태와 관계없다. 없으면 None."""
    row = conn.execute(
        f"SELECT {_PHOTO_SELECT} FROM photos AS ph WHERE ph.photo_id = ?", (photo_id,)
    ).fetchone()
    return None if row is None else _photo(row)


def list_current_post_photos(
    conn: sqlite3.Connection, meal_plan_id: str
) -> tuple[PhotoStatusRow, ...]:
    """그 계획 발주들의 현재 식후 사진, `patient_id` 순. 환자 표시 이름을 붙인다."""
    rows = conn.execute(
        "SELECT ph.photo_id, o.meal_order_id, o.patient_id, pt.display_name, ph.status, "
        "ph.stage, ph.outcome, ph.error, ph.uploaded_at, ph.updated_at "
        "FROM meal_orders AS o "
        "JOIN photos AS ph ON ph.photo_id = o.post_photo_id "
        "JOIN patients AS pt ON pt.patient_id = o.patient_id "
        "WHERE o.meal_plan_id = ? ORDER BY o.patient_id",
        (meal_plan_id,),
    ).fetchall()
    return tuple(PhotoStatusRow(**dict(row)) for row in rows)


def list_recovery_photos(conn: sqlite3.Connection) -> tuple[PhotoRow, ...]:
    """현재 식후 사진 중 `uploaded`·`queued`·`analyzing`인 것, `uploaded_at`·`photo_id` 순.

    `stage`로 추천 대기(`recommendation`)와 다시 분석할 사진을 가르는 일은 호출자 몫이다(3.7).
    """
    marks = ", ".join("?" for _ in _IN_PROGRESS_STATUSES)
    rows = conn.execute(
        f"SELECT {_PHOTO_SELECT} FROM photos AS ph "
        "JOIN meal_orders AS o ON o.post_photo_id = ph.photo_id "
        f"WHERE ph.status IN ({marks}) ORDER BY ph.uploaded_at, ph.photo_id",
        _IN_PROGRESS_STATUSES,
    ).fetchall()
    return tuple(_photo(row) for row in rows)


def update_photo_status(
    conn: sqlite3.Connection,
    photo_id: str,
    *,
    expected_status: str,
    expected_updated_at: str,
    status: str,
    stage: str | None,
    outcome: str | None,
    error: str | None,
    updated_at: str,
) -> bool:
    """상태와 작업 토큰(`updated_at`)이 기대값과 같을 때만 사진 상태를 바꾼다 (스펙 3.6).

    바꿨으면 True, 영향 행이 0이면 False다. `updated_at`(새 토큰)은 호출자가 만든다.
    """
    cursor = conn.execute(
        "UPDATE photos SET status = ?, stage = ?, outcome = ?, error = ?, updated_at = ? "
        "WHERE photo_id = ? AND status = ? AND updated_at = ?",
        (status, stage, outcome, error, updated_at, photo_id, expected_status, expected_updated_at),
    )
    return cursor.rowcount > 0


# 발주 ----------------------------------------------------------------------


def get_order_patient_day(conn: sqlite3.Connection, meal_order_id: str) -> tuple[str, date] | None:
    """발주의 환자와 배식 계획 날짜. 발주가 없으면 None."""
    row = conn.execute(
        "SELECT o.patient_id, p.date FROM meal_orders AS o "
        "JOIN meal_plans AS p ON p.meal_plan_id = o.meal_plan_id WHERE o.meal_order_id = ?",
        (meal_order_id,),
    ).fetchone()
    return None if row is None else (row[0], date.fromisoformat(row[1]))


def get_order_state(conn: sqlite3.Connection, meal_order_id: str) -> OrderStateRow | None:
    """발주의 환자·계획·날짜·끼니·상태·현재 식후 사진. 발주가 없으면 None."""
    row = conn.execute(
        "SELECT o.meal_order_id, o.patient_id, o.meal_plan_id, p.date, p.meal, o.order_status, "
        "o.record_status, o.post_photo_id FROM meal_orders AS o "
        "JOIN meal_plans AS p ON p.meal_plan_id = o.meal_plan_id WHERE o.meal_order_id = ?",
        (meal_order_id,),
    ).fetchone()
    if row is None:
        return None
    return OrderStateRow(
        meal_order_id=row["meal_order_id"],
        patient_id=row["patient_id"],
        meal_plan_id=row["meal_plan_id"],
        on=date.fromisoformat(row["date"]),
        meal=MealType(row["meal"]),
        order_status=OrderStatus(row["order_status"]),
        record_status=RecordStatus(row["record_status"]),
        post_photo_id=row["post_photo_id"],
    )


def first_order_date(conn: sqlite3.Connection, patient_id: str) -> date | None:
    """그 환자의 가장 이른 발주 날짜(배식 계획 날짜). 발주가 없으면 None."""
    row = conn.execute(
        "SELECT MIN(p.date) FROM meal_orders AS o "
        "JOIN meal_plans AS p ON p.meal_plan_id = o.meal_plan_id WHERE o.patient_id = ?",
        (patient_id,),
    ).fetchone()
    return None if row[0] is None else date.fromisoformat(row[0])


_PLAN_ORDER_SELECT = (
    "SELECT o.meal_order_id, o.patient_id, pt.display_name, pt.room, o.order_status, "
    "o.record_status, o.staff_zero_reason, ph.photo_id AS post_photo_id, "
    "ph.status AS post_status, ph.stage AS post_stage "
    "FROM meal_orders AS o "
    "JOIN patients AS pt ON pt.patient_id = o.patient_id "
    "LEFT JOIN photos AS ph ON ph.photo_id = o.post_photo_id "
)


def _plan_order(row: sqlite3.Row) -> PlanOrderRow:
    values = dict(row)
    return PlanOrderRow(
        **{
            **values,
            "order_status": OrderStatus(values["order_status"]),
            "record_status": RecordStatus(values["record_status"]),
        }
    )


def list_plan_orders(conn: sqlite3.Connection, meal_plan_id: str) -> tuple[PlanOrderRow, ...]:
    """그 계획의 발주 전체, `patient_id` 순. 환자 표시 이름·병실과 현재 식후 사진 요약을 붙인다."""
    rows = conn.execute(
        f"{_PLAN_ORDER_SELECT}WHERE o.meal_plan_id = ? ORDER BY o.patient_id", (meal_plan_id,)
    ).fetchall()
    return tuple(_plan_order(row) for row in rows)


def get_plan_order(
    conn: sqlite3.Connection, meal_plan_id: str, patient_id: str
) -> PlanOrderRow | None:
    """그 계획에서 그 환자의 발주. 없으면 None."""
    row = conn.execute(
        f"{_PLAN_ORDER_SELECT}WHERE o.meal_plan_id = ? AND o.patient_id = ?",
        (meal_plan_id, patient_id),
    ).fetchone()
    return None if row is None else _plan_order(row)


def get_plan_baseline_photo_id(conn: sqlite3.Connection, meal_plan_id: str) -> str | None:
    """배식 계획의 현재 기준 사진 ID. 계획이 없거나 기준 사진이 없으면 None."""
    row = conn.execute(
        "SELECT baseline_photo_id FROM meal_plans WHERE meal_plan_id = ?", (meal_plan_id,)
    ).fetchone()
    return None if row is None else row[0]


def set_plan_baseline(conn: sqlite3.Connection, meal_plan_id: str, photo_id: str) -> None:
    """배식 계획의 현재 기준 사진을 바꾼다. 이전 기준 사진 행은 남는다."""
    conn.execute(
        "UPDATE meal_plans SET baseline_photo_id = ? WHERE meal_plan_id = ?",
        (photo_id, meal_plan_id),
    )


def set_order_photo(
    conn: sqlite3.Connection,
    meal_order_id: str,
    *,
    post_photo_id: str,
    record_status: RecordStatus,
) -> None:
    """발주의 현재 식후 사진과 기록 상태를 바꾼다."""
    conn.execute(
        "UPDATE meal_orders SET post_photo_id = ?, record_status = ? WHERE meal_order_id = ?",
        (post_photo_id, str(record_status), meal_order_id),
    )


def set_order_record_status(
    conn: sqlite3.Connection, meal_order_id: str, record_status: RecordStatus
) -> None:
    """발주의 기록 상태만 바꾼다. 끼니 합계·칸별 섭취·현재 식후 사진은 그대로 둔다."""
    conn.execute(
        "UPDATE meal_orders SET record_status = ? WHERE meal_order_id = ?",
        (str(record_status), meal_order_id),
    )


def set_order_record(
    conn: sqlite3.Connection,
    meal_order_id: str,
    *,
    record_status: RecordStatus,
    energy_kcal_est: float | None,
    protein_g_est: float | None,
    incomplete: bool,
    staff_zero_reason: str | None,
) -> None:
    """발주의 기록 상태·끼니 합계·`incomplete`·`staff_zero_reason`을 바꾼다."""
    conn.execute(
        "UPDATE meal_orders SET record_status = ?, energy_kcal_est = ?, protein_g_est = ?, "
        "incomplete = ?, staff_zero_reason = ? WHERE meal_order_id = ?",
        (
            str(record_status),
            energy_kcal_est,
            protein_g_est,
            int(incomplete),
            staff_zero_reason,
            meal_order_id,
        ),
    )


def detach_order_photo(conn: sqlite3.Connection, meal_order_id: str) -> None:
    """발주와 현재 식후 사진의 연결을 끊는다(`post_photo_id = NULL`). 사진 행은 남는다."""
    conn.execute(
        "UPDATE meal_orders SET post_photo_id = NULL WHERE meal_order_id = ?", (meal_order_id,)
    )


# 칸별 섭취 ------------------------------------------------------------------


def replace_slot_intakes(
    conn: sqlite3.Connection, meal_order_id: str, rows: Iterable[SlotIntakeRow]
) -> None:
    """발주의 칸별 섭취를 모두 지우고 `rows`로 다시 넣는다. 빈 `rows`면 지우기만 한다."""
    conn.execute("DELETE FROM slot_intakes WHERE meal_order_id = ?", (meal_order_id,))
    conn.executemany(
        "INSERT INTO slot_intakes (meal_order_id, slot_id, intake_fraction_est, status, "
        "quality_issues, estimate_basis) VALUES (?, ?, ?, ?, ?, ?)",
        [
            (
                meal_order_id,
                r.slot_id,
                r.intake_fraction_est,
                str(r.status),
                quality_issues_to_json(r.quality_issues),
                r.estimate_basis,
            )
            for r in rows
        ],
    )


# 일별 섭취·판정 ------------------------------------------------------------


def upsert_daily_intake(
    conn: sqlite3.Connection, patient_id: str, day: date, intake: DailyIntake
) -> None:
    """그날 `daily_intakes` 행을 넣거나, 이미 있으면 모든 값을 바꾼다."""
    columns = daily_intake_columns(patient_id, day, intake)
    names = ", ".join(columns)
    marks = ", ".join("?" for _ in columns)
    updates = ", ".join(
        f"{name} = excluded.{name}" for name in columns if name not in ("patient_id", "date")
    )
    conn.execute(
        f"INSERT INTO daily_intakes ({names}) VALUES ({marks}) "
        f"ON CONFLICT (patient_id, date) DO UPDATE SET {updates}",
        tuple(columns.values()),
    )


def insert_alert(
    conn: sqlite3.Connection,
    alert_id: str,
    patient_id: str,
    evaluated_at: str,
    alert: AlertResult,
) -> None:
    """판정 한 행을 넣는다. `alert_id`·`evaluated_at`은 호출자가 정한다(스펙 3.5)."""
    _insert(conn, "alerts", alert_columns(alert_id, patient_id, evaluated_at, alert))


def count_t3_alerts(conn: sqlite3.Connection, patient_id: str, day: date) -> int:
    """그 환자의 그날 T3 판정(`alert_<patient_id>_<day>_<6자리>`) 수. 시드 판정은 세지 않는다."""
    # 접두는 GLOB 메타문자를 피해 substr로 비교하고, 나머지 전체가 숫자 6자리인지 GLOB으로 본다.
    prefix = f"alert_{patient_id}_{day.isoformat()}_"
    row = conn.execute(
        "SELECT COUNT(*) FROM alerts WHERE patient_id = ? "
        "AND substr(alert_id, 1, ?) = ? AND substr(alert_id, ?) GLOB ?",
        (patient_id, len(prefix), prefix, len(prefix) + 1, _T3_SEQ_GLOB),
    ).fetchone()
    return int(row[0])


def max_evaluated_at_on(conn: sqlite3.Connection, patient_id: str, day: date) -> str | None:
    """판정일이 `day`인 그 환자 판정의 가장 큰 `evaluated_at`(원문). 없으면 None."""
    row = conn.execute(
        "SELECT MAX(evaluated_at) FROM alerts WHERE patient_id = ? "
        "AND substr(evaluated_at, 1, 10) = ?",
        (patient_id, day.isoformat()),
    ).fetchone()
    return row[0]


def has_card_since_alert(conn: sqlite3.Connection, patient_id: str, alert_id: str) -> bool:
    """그 환자의 추천 카드 중 판정 `alert_id` 또는 그보다 뒤 판정을 가리키는 것이 있는가.

    상태는 따지지 않는다. 판정 순서는 `(evaluated_at, alert_id)`이다. 없는 판정이면 False.
    """
    row = conn.execute(
        "SELECT 1 FROM recommendations AS r "
        "JOIN alerts AS a ON a.alert_id = r.alert_id AND a.patient_id = r.patient_id "
        "JOIN alerts AS base ON base.alert_id = ? AND base.patient_id = r.patient_id "
        "WHERE r.patient_id = ? "
        "AND (a.evaluated_at > base.evaluated_at "
        "OR (a.evaluated_at = base.evaluated_at AND a.alert_id >= base.alert_id)) "
        "LIMIT 1",
        (alert_id, patient_id),
    ).fetchone()
    return row is not None
