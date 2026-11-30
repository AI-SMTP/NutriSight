/**
 * 패널 공용 조회 상태 표시(`docs/specs/frontend-doctor-status.md` '조회 규칙' 규칙 3). `useResource`의 상태에 따라 하나를 보인다.
 *
 * - `loading`: 불러오는 중 안내
 * - `not_found`: 패널이 넘긴 안내(없으면 기본 안내). `hideNotFound`면 아무것도 그리지 않는다(바깥이 안내한다)
 * - `unreachable`: 연결 실패 안내와 "다시 시도"
 * - `ready`: 데이터(성공한 `null` 포함)를 그린다. 재조회 실패(`refreshError`)면 데이터를 그대로 두고
 *   "새로 고치지 못했습니다 · 다시 시도"를 위에 띄운다.
 *
 * "다시 시도" 줄은 화면 ①②의 `RetryMessage`를 그대로 쓴다. 새 CSS는 두지 않는다.
 */
import type { ReactNode } from "react";

import styles from "./MealScreen.module.css";
import { RetryMessage } from "./MealScreenParts";
import { VIEW_MESSAGES } from "./messages";
import type { Resource } from "./useResource";

/**
 * 패널 조회 상태 문구. 불러오는 중·연결 실패·다시 시도는 화면 ①②와 같다.
 * 재조회 실패·찾을 수 없음은 구현 중 정한 제안 문구다.
 */
export const RESOURCE_MESSAGES = {
  loading: VIEW_MESSAGES.loading,
  unreachable: VIEW_MESSAGES.unreachable,
  retry: VIEW_MESSAGES.retry,
  refreshFailed: VIEW_MESSAGES.refreshFailedGeneric,
  notFound: VIEW_MESSAGES.notFoundGeneric,
} as const;

/** 패널이 쓰는 `useResource` 결과의 일부 */
export type ResourcePanelState<T> = Pick<Resource<T>, "data" | "view" | "refreshError"> & {
  refetch: () => unknown;
};

export interface ResourcePanelProps<T> {
  resource: ResourcePanelState<T>;
  /** 404 안내. 없으면 `RESOURCE_MESSAGES.notFound` */
  notFoundMessage?: string;
  /** 404에 아무것도 그리지 않는다(안내를 패널 바깥이 맡을 때) */
  hideNotFound?: boolean;
  /** 데이터가 준비됐을 때 그린다(`null`일 수 있다) */
  children: (data: T) => ReactNode;
}

export function ResourcePanel<T>({
  resource,
  notFoundMessage,
  hideNotFound = false,
  children,
}: ResourcePanelProps<T>) {
  if (resource.view === "loading") {
    return <p className={styles.messageText}>{RESOURCE_MESSAGES.loading}</p>;
  }
  if (resource.view === "not_found") {
    if (hideNotFound) return null;
    return <p className={styles.messageText}>{notFoundMessage ?? RESOURCE_MESSAGES.notFound}</p>;
  }
  if (resource.view === "unreachable") {
    return <RetryMessage message={RESOURCE_MESSAGES.unreachable} onRetry={resource.refetch} />;
  }
  return (
    <>
      {resource.refreshError && (
        <RetryMessage message={RESOURCE_MESSAGES.refreshFailed} onRetry={resource.refetch} />
      )}
      {/* ready의 data는 성공 응답 그대로다(T가 null을 허용하면 null일 수 있다) */}
      {children(resource.data as T)}
    </>
  );
}
