/**
 * 추천 카드 표시(`docs/specs/frontend-doctor-status.md` '추천 카드 조작' > '표시'). 조회 응답의 카드만 그린다(쓰기 응답으로 바꾸지 않는다, 참조 문서 '조회 규칙' 규칙 5).
 *
 * - 없음(`null`): "추천 카드가 없습니다" + "추천 만들기"
 * - `failed`: "추천 생성에 실패했습니다" + "다시 만들기"
 * - `active`: 머리 줄(마지막 수정 주체·시각), 항목 목록(항목마다 확정 체크 상자, 유형은 유형별 색 칩), "확인할 점" 카드에 묶은
 *   주의 문구, 버튼 줄("확정"(주 버튼)·"n개 선택"·"수정"·"다시 만들기"). "n개 선택"은 버튼 밖 글자라 "확정" 이름은 그대로다.
 * - 조작 잠금은 패널이 잠금 표로 정해 넘긴다(`locks`). 편집기·확인 시트는 `RecommendationPanel`이 카드 표시와 따로 그린다.
 * - "확정"은 잠금과 별도로 정리된 선택이 1~100개일 때만 열린다. 항목이 100개를 넘으면 상한 안내를 보인다.
 * - 카드 조회 경로는 열린 카드(`active`·`failed`)만 돌려준다. 그 밖의 상태가 오면 카드 없음으로 본다 (제안).
 * - 카드 요소에 `data-recommendation-id`를 두고 마지막 수정 시각은 `<time dateTime>`에 서버 문자열 그대로 둔다.
 *   같은 내용으로 다시 만들어진 카드도 ID·시각으로 구분된다.
 */
import type { ReactNode, Ref } from "react";

import type { Recommendation, RecommendationItem } from "../../api/patients";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import mealStyles from "../shared/MealScreen.module.css";
import { ItemCheckbox } from "./ConfirmItems";
import { formatStamp } from "../../lib/format";
import styles from "./DoctorPage.module.css";
import { ACTOR_LABELS, PRESCRIPTION_TYPE_LABELS, PRESCRIPTION_TYPE_TINTS } from "./labels";
import {
  CONFIRM_MESSAGES as C,
  EDIT_MESSAGES as E,
  RECOMMENDATION_MESSAGES as M,
} from "./messages";
import type { CardLocks } from "./panelLocks";
import type { ConfirmControls } from "./useConfirmItems";

export interface RecommendationCardProps {
  /** 지금 카드. 없으면 `null` */
  card: Recommendation | null;
  /** 카드 조작 잠금(패널 잠금 표 `cardLocks`) */
  locks: CardLocks;
  /** "추천 만들기"(`create`)·"다시 만들기"(`regenerate`)를 눌렀을 때(확인 시트를 연다). 종류는 카드가 정한다 */
  onRegenerate: (kind: RegenerateKind) => void;
  /** "수정"을 눌렀을 때(`active` 카드만). 보이는 카드를 넘긴다 */
  onEdit: (card: Recommendation) => void;
  /** "수정" 버튼 참조(편집이 끝나면 포커스를 돌려준다) */
  editButtonRef?: Ref<HTMLButtonElement>;
  /** 보이는 카드 기준으로 정리된 확정 선택 조작(`active` 카드만 쓴다) */
  confirm: (card: Recommendation) => ConfirmControls;
}

/** 항목 체크 상자에 필요한 값 */
interface ItemSelect {
  controls: ConfirmControls;
  disabled: boolean;
}

/** 확인 시트 종류. 열린 카드(`active`·`failed`)가 있으면 다시 만들기, 없으면 추천 만들기다 */
export type RegenerateKind = "regenerate" | "create";

/** 열린 카드(`active`·`failed`)인지. 아니면 카드 없음으로 본다 */
function isOpenCard(card: Recommendation | null): card is Recommendation {
  return card !== null && (card.status === "active" || card.status === "failed");
}

function ItemDetails({ item }: { item: RecommendationItem }) {
  const facts = [
    item.duration_days === null ? null : `${M.durationPrefix} ${item.duration_days}일`,
    item.review_date === null ? null : `${M.reviewDatePrefix} ${item.review_date}`,
  ].filter((fact) => fact !== null);
  const evidence = item.evidence.map((ref) => `${ref.doc_id} · ${ref.section}`).join(", ");
  return (
    <>
      {item.detail !== "" && <p className={styles.fieldValue}>{item.detail}</p>}
      {facts.length > 0 && <p className={styles.itemMeta}>{facts.join(" · ")}</p>}
      {evidence !== "" && <p className={styles.itemMeta}>{`${M.evidencePrefix} ${evidence}`}</p>}
    </>
  );
}

function CardItem({ item, select }: { item: RecommendationItem; select?: ItemSelect }) {
  return (
    <li className={styles.entry}>
      <p className={styles.entryHead}>
        {select && <ItemCheckbox item={item} {...select} />}
        {/* 유형→토큰 매핑을 PRESCRIPTION_TYPE_TINTS 한 곳에 두어 contrast.test.ts가 직접 검사하게 하려고
            data-* 선택자 CSS 대신 인라인 style로 바탕을 준다. data-type은 테스트 훅이다. */}
        <span
          className={styles.typeChip}
          data-type={item.type}
          style={{ background: `var(--${PRESCRIPTION_TYPE_TINTS[item.type]})` }}
        >
          {PRESCRIPTION_TYPE_LABELS[item.type]}
        </span>
        <Badge tone={item.added_by === "agent" ? "accent" : "primary"}>
          {ACTOR_LABELS[item.added_by]}
        </Badge>
      </p>
      <p className={styles.itemTitle}>{item.title}</p>
      <ItemDetails item={item} />
    </li>
  );
}

/**
 * `active` 카드 본문. 편집기의 고정 사본("최신 카드")도 같은 모양으로 보인다(체크 상자 없이).
 * `select`가 있으면 항목마다 확정 체크 상자를 둔다
 */
export function ActiveCard({ card, select }: { card: Recommendation; select?: ItemSelect }) {
  return (
    <>
      <div className={styles.cardHead}>
        <p className={styles.itemMeta}>
          {`${M.lastModified} ${ACTOR_LABELS[card.last_modified_by]} · `}
          <time dateTime={card.updated_at}>{formatStamp(card.updated_at)}</time>
        </p>
      </div>
      <ul aria-label={M.itemList} className={styles.plainList}>
        {card.items.map((item) => (
          <CardItem key={item.item_id} item={item} select={select} />
        ))}
      </ul>
      {card.cautions.length > 0 && (
        <div className={styles.cautionCard}>
          <p className={styles.cautionTitle}>{M.cautionTitle}</p>
          <ul aria-label={M.cautionList} className={styles.cautions}>
            {card.cautions.map((caution, i) => (
              <li key={`${i}:${caution}`}>{caution}</li>
            ))}
          </ul>
        </div>
      )}
    </>
  );
}

interface ActiveBodyProps extends Omit<RecommendationCardProps, "card" | "confirm"> {
  card: Recommendation;
  controls: ConfirmControls;
  regenerateButton: ReactNode;
}

/** `active` 카드: 항목(체크 상자)·상한 안내·버튼 줄("확정"·"n개 선택"·"수정"·"다시 만들기") */
function ActiveBody({
  card,
  controls,
  locks,
  onEdit,
  editButtonRef,
  regenerateButton,
}: ActiveBodyProps) {
  return (
    <>
      <ActiveCard card={card} select={{ controls, disabled: locks.confirm }} />
      {controls.overLimit && (
        <p role="status" className={styles.itemMeta}>
          {C.limit}
        </p>
      )}
      <div className={styles.actions}>
        <Button disabled={locks.confirm || !controls.canOpen} onClick={controls.onOpen}>
          {C.confirm}
        </Button>
        <span className={styles.selectedCount}>{C.selectedCount(controls.selectedCount)}</span>
        <Button
          ref={editButtonRef}
          variant="secondary"
          disabled={locks.edit}
          onClick={() => onEdit(card)}
        >
          {E.edit}
        </Button>
        {regenerateButton}
      </div>
    </>
  );
}

export function RecommendationCard({ card, confirm, ...rest }: RecommendationCardProps) {
  const open = isOpenCard(card) ? card : null;
  const regenerateButton = (
    <Button
      variant="secondary"
      disabled={rest.locks.regenerate}
      onClick={() => rest.onRegenerate(open === null ? "create" : "regenerate")}
    >
      {open === null ? M.create : M.regenerate}
    </Button>
  );
  return (
    <div className={styles.card} data-recommendation-id={open?.recommendation_id}>
      {open === null && <p className={mealStyles.messageText}>{M.noCard}</p>}
      {open?.status === "failed" && <p className={mealStyles.messageText}>{M.failed}</p>}
      {open?.status === "active" ? (
        <ActiveBody
          {...rest}
          card={open}
          controls={confirm(open)}
          regenerateButton={regenerateButton}
        />
      ) : (
        <div className={styles.actions}>{regenerateButton}</div>
      )}
    </div>
  );
}
