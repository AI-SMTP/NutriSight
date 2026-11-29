/**
 * 화면 ④ 사진 처리 상태 표(`docs/specs/frontend-doctor-status.md` '처리 상태 화면').
 *
 * - 열: 환자(이름·ID), 상태, 단계(`analyzing`일 때만), 결과(`done`일 때만), 오류(`failed`일 때만), 시각.
 * - 실패 사진의 오류 원문은 서버 예외 문자열이 섞일 수 있어 접힌 `<details>` "상세"에만 둔다.
 *   기본 표시는 단계 이름과 공통 안내다.
 * - 재시도: 행마다 `useSubmission`을 따로 둬 그 행의 버튼만 막는다. 끼니를 바꿔 행이 사라지면(언마운트)
 *   늦은 응답은 버린다. 결과는 `onRetried`·`onRetryFailed`로 화면에 넘기고 응답으로 행을 바꾸지 않는다.
 */
import { retryPhoto, type PhotoStatusView } from "../../api/photos";
import { toApiError, type ApiErrorKind, type PhotoStage } from "../../api/provisional";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import { formatClock } from "../../lib/format";
import { useSubmission } from "../shared/useSubmission";
import {
  OUTCOME_LABELS,
  STAGE_LABELS,
  STAGE_ORDER,
  STATUS_LABELS,
  STATUS_TONES,
  UNKNOWN_STAGE_LABEL,
  parsePhotoError,
} from "./labels";
import { STATUS_MESSAGES } from "./messages";
import styles from "./PhotoStatusTable.module.css";

interface PhotoStatusTableProps {
  rows: readonly PhotoStatusView[];
  onRetried: () => void;
  onRetryFailed: (kind: ApiErrorKind) => void;
}

type RowProps = Omit<PhotoStatusTableProps, "rows"> & { row: PhotoStatusView };

const COLUMNS = ["환자", "상태", "단계", "결과", "오류", "시각"] as const;

export function PhotoStatusTable({ rows, onRetried, onRetryFailed }: PhotoStatusTableProps) {
  return (
    <table className={styles.table} aria-label="사진 처리 상태">
      <thead>
        <tr>
          {COLUMNS.map((column) => (
            <th key={column} scope="col" className={styles.headCell}>
              {column}
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {rows.map((row) => (
          <PhotoRow
            key={row.photo_id}
            row={row}
            onRetried={onRetried}
            onRetryFailed={onRetryFailed}
          />
        ))}
      </tbody>
    </table>
  );
}

function PhotoRow({ row, onRetried, onRetryFailed }: RowProps) {
  return (
    <tr>
      <td className={styles.cell} data-column="patient">
        <span className={styles.name} data-testid={`patient-${row.patient_id}`}>
          {row.display_name}
        </span>
        <span className={styles.muted}>{row.patient_id}</span>
      </td>
      <td className={styles.cell} data-column="status">
        <div className={styles.statusLine}>
          <span data-testid="status-label">
            <Badge tone={STATUS_TONES[row.status]}>{STATUS_LABELS[row.status]}</Badge>
          </span>
          {row.status === "failed" && (
            <RetryControl row={row} onRetried={onRetried} onRetryFailed={onRetryFailed} />
          )}
        </div>
      </td>
      <td className={styles.cell} data-column="stage">
        {row.status === "analyzing" && row.stage !== null && <StageProgress current={row.stage} />}
      </td>
      <td className={styles.cell} data-column="outcome">
        {row.status === "done" && row.outcome !== null && OUTCOME_LABELS[row.outcome]}
      </td>
      <td className={styles.cell} data-column="error">
        {row.status === "failed" && <PhotoError error={row.error} />}
      </td>
      <td className={styles.cell} data-column="time">
        <span>업로드 {formatClock(row.uploaded_at)}</span>
        <span className={styles.muted}>갱신 {formatClock(row.updated_at)}</span>
      </td>
    </tr>
  );
}

/**
 * 단계 점 진행 표시. 지금 단계에 `aria-current="step"`, 지난 단계는 `data-state="done"`.
 * 점 색(지난 단계 주색, 지금 단계 보라, 남은 단계 회색)은 장식이고, 상태는 글자 굵기와
 * `aria-current`로도 전달한다.
 */
function StageProgress({ current }: { current: PhotoStage }) {
  const currentIndex = STAGE_ORDER.indexOf(current);
  return (
    <ol className={styles.stageList} aria-label="처리 단계">
      {STAGE_ORDER.map((stage, index) => (
        <li
          key={stage}
          className={styles.stageItem}
          data-state={index < currentIndex ? "done" : index === currentIndex ? "current" : "todo"}
          aria-current={index === currentIndex ? "step" : undefined}
        >
          {STAGE_LABELS[stage]}
        </li>
      ))}
    </ol>
  );
}

/** 실패 오류: 단계 이름 + 공통 안내, 원문은 접힌 "상세" 안 */
function PhotoError({ error }: { error: string | null }) {
  const parsed = parsePhotoError(error);
  return (
    <div className={styles.error}>
      <p className={styles.errorStage}>{parsed?.stageLabel ?? UNKNOWN_STAGE_LABEL}</p>
      <p className={styles.errorGuide}>{STATUS_MESSAGES.failedGuide}</p>
      {parsed !== null && parsed.raw !== "" && (
        <details className={styles.details}>
          <summary className={styles.summary}>상세</summary>
          <pre className={styles.raw}>{parsed.raw}</pre>
        </details>
      )}
    </div>
  );
}

/** 실패 행의 재시도 버튼. 요청 중에는 이 행의 버튼만 막는다 */
function RetryControl({ row, onRetried, onRetryFailed }: RowProps) {
  const submission = useSubmission();
  const handleClick = () => {
    submission.submit({ photoId: row.photo_id }, (request) => retryPhoto(request.photoId), {
      onSuccess: () => onRetried(),
      onError: (error) => onRetryFailed(toApiError(error).kind),
    });
  };
  return (
    <Button
      variant="secondary"
      disabled={submission.busy}
      aria-label={`${row.display_name} ${STATUS_MESSAGES.retry}`}
      onClick={handleClick}
    >
      {STATUS_MESSAGES.retry}
    </Button>
  );
}
