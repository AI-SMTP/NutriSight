/**
 * 화면 ③ 패널 공용 틀: 제목이 이름인 영역(region)과 조회 상태 표시(`ResourcePanel`).
 * 패널마다 따로 불러오고 따로 실패한다(`docs/specs/frontend-doctor-status.md` '조회 규칙' 규칙 3). 404 안내는 기본이 "환자를 찾을 수 없습니다"다.
 * 배치·제목은 화면 ①②와 같은 `MealScreen.module.css`의 `.panel`·`.panelTitle`을 쓰고, 테두리·배경만 더한다.
 */
import { useId, type ReactNode, type Ref } from "react";

import mealStyles from "../shared/MealScreen.module.css";
import { ResourcePanel, type ResourcePanelState } from "../shared/ResourcePanel";
import styles from "./DoctorPage.module.css";
import { DOCTOR_MESSAGES } from "./messages";

export interface DoctorPanelProps<T> {
  title: string;
  resource: ResourcePanelState<T>;
  /** 404 안내. 없으면 "환자를 찾을 수 없습니다" */
  notFoundMessage?: string;
  /** 조회 상태와 관계없이 패널 끝에 보일 내용(쓰기 오류 안내 등) */
  footer?: ReactNode;
  /**
   * 제목(`h2`, `tabIndex={-1}`) 참조. 패널 안에서 포커스를 받던 요소가 사라질 때 대신 포커스를 받는다
   * (화면 ①②의 `UploadPanelFrame` 관례)
   */
  titleRef?: Ref<HTMLHeadingElement>;
  children: (data: T) => ReactNode;
}

/** 값 표의 한 줄(`dt`·`dd`). 패널들이 함께 쓴다 */
export function Field({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className={styles.field}>
      <dt className={styles.fieldTerm}>{label}</dt>
      <dd className={styles.fieldValue}>{children}</dd>
    </div>
  );
}

export function DoctorPanel<T>({
  title,
  resource,
  notFoundMessage = DOCTOR_MESSAGES.patientNotFound,
  footer,
  titleRef,
  children,
}: DoctorPanelProps<T>) {
  const titleId = useId();
  return (
    <section aria-labelledby={titleId} className={`${mealStyles.panel} ${styles.panel}`}>
      <h2 ref={titleRef} id={titleId} className={mealStyles.panelTitle} tabIndex={-1}>
        {title}
      </h2>
      <ResourcePanel resource={resource} notFoundMessage={notFoundMessage}>
        {children}
      </ResourcePanel>
      {footer}
    </section>
  );
}
