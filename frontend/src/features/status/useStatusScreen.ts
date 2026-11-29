/**
 * 화면 ④ 상태 훅(`docs/specs/frontend-doctor-status.md` '조회 규칙'·'SSE 구독과 재조회 대상'·'처리 상태 화면').
 *
 * - 선택: 날짜·끼니(`useDateMealSelection`, 화면 ①과 같다). 시연일을 모르면 조회하지 않는다(키가 `null`).
 * - 자원: 사진 목록 하나(키: 날짜·끼니). 순서·키 전환·실패 규칙은 `useResource`가 맡는다.
 * - SSE: `statusShouldRefetch`가 참인 이벤트와 연결 `open`(첫 연결·재연결)마다 목록을 다시 읽는다.
 *   비교 값(계획 ID·날짜)은 응답이 아니라 고른 날짜·끼니에서 얻으므로 사진이 0건이어도 이벤트를 받는다.
 * - 재시도: 행마다 요청을 따로 두고(`PhotoStatusTable`), 화면은 결과만 받는다. 성공하면 목록을 다시 읽고
 *   응답으로 행을 바꾸지 않는다(참조 문서 '조회 규칙' 규칙 5). 실패 안내는 화면에 하나이며, 안내를 남긴 날짜·끼니를
 *   보고 있을 때만 내보낸다(`useUploadFlow`의 안내 필터와 같은 방식).
 */
import { useState } from "react";

import { useSystemEvents } from "../../api/events";
import { listPhotos, type PhotoStatusView } from "../../api/photos";
import type { ApiErrorKind, Meal } from "../../api/provisional";
import { statusShouldRefetch } from "../shared/eventRouting";
import { useDateMealSelection } from "../shared/useDateMealSelection";
import type { DemoDate } from "../shared/useDemoDate";
import { useResource, type Resource } from "../shared/useResource";
import { retryFailure } from "./messages";

export interface StatusScreen {
  demo: DemoDate;
  /** 고른 날짜. 시연일을 아직 모르면 `null` */
  date: string | null;
  meal: Meal;
  photos: Resource<PhotoStatusView[]>;
  /** 지금 보고 있는 날짜·끼니에서 남긴 마지막 재시도 실패 안내 */
  notice: string | null;
  selectDate: (date: string) => void;
  selectMeal: (meal: Meal) => void;
  /** 재시도가 접수(202)됐을 때 */
  onRetried: () => void;
  /** 재시도가 실패했을 때 */
  onRetryFailed: (kind: ApiErrorKind) => void;
}

interface StoredNotice {
  /** 안내를 남긴 날짜·끼니 키 */
  key: string | null;
  message: string;
}

export function useStatusScreen(): StatusScreen {
  const { demo, date, meal, setPickedDate, setMeal } = useDateMealSelection();
  const key = date === null ? null : `${date}|${meal}`;
  const [stored, setStored] = useState<StoredNotice | null>(null);
  const photos = useResource({
    key,
    // 키가 `null`이면 부르지 않으므로 여기서 `date`는 늘 문자열이다
    load: (signal) => listPhotos(date ?? "", meal, { signal }),
  });
  const { refetch } = photos;

  useSystemEvents({
    onSystemEvent: (event) => {
      if (date !== null && statusShouldRefetch(event, { date, meal })) void refetch();
    },
    onOpen: () => void refetch(),
  });

  // 날짜 입력을 비우면(빈 문자열) 이전 날짜를 유지한다
  const selectDate = (next: string) => {
    if (next !== "") setPickedDate(next);
  };
  const onRetried = () => {
    setStored(null);
    void refetch();
  };
  const onRetryFailed = (kind: ApiErrorKind) => {
    const failure = retryFailure(kind);
    setStored({ key, message: failure.message });
    if (failure.refetch) void refetch();
  };

  return {
    demo,
    date,
    meal,
    photos,
    notice: stored !== null && stored.key === key ? stored.message : null,
    selectDate,
    selectMeal: setMeal,
    onRetried,
    onRetryFailed,
  };
}
