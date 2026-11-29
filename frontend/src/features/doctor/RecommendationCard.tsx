/**
 * 추천 카드 표시(스펙 3.6 '표시'). 조회 응답의 카드만 그린다(쓰기 응답으로 바꾸지 않는다, 스펙 3.4 규칙 4).
 *
 * - 없음(`null`): "추천 카드가 없습니다" + "추천 만들기"
 * - `failed`: "추천 생성에 실패했습니다" + "다시 만들기"
 * - `active`: 항목 목록, 주의 문구, 마지막 수정 주체·시각 + "다시 만들기". "수정"·"확정"은 다음 단계에서 붙인다.
 * - 카드 조회 경로는 열린 카드(`active`·`failed`)만 돌려준다. 그 밖의 상태가 오면 카드 없음으로 본다 (제안).
 * - 카드 요소에 `data-recommendation-id`를 두고 마지막 수정 시각은 `<time dateTime>`에 서버 문자열 그대로 둔다.
 *   같은 내용으로 다시 만들어진 카드도 ID·시각으로 구분된다.
 */
import type { Recommendation, RecommendationItem } from "../../api/patients";
import { Badge } from "../../components/Badge";
import { Button } from "../../components/Button";
import mealStyles from "../shared/MealScreen.module.css";
import { formatStamp } from "./doctorFormat";
import styles from "./DoctorPage.module.css";
import { ACTOR_LABELS, PRESCRIPTION_TYPE_LABELS } from "./labels";
import { RECOMMENDATION_MESSAGES as M } from "./messages";

export interface RecommendationCardProps {
  /** 지금 카드. 없으면 `null` */
  card: Recommendation | null;
  /** 요청 중이라 카드 조작을 막는지 */
  disabled: boolean;
  /** "추천 만들기"(`create`)·"다시 만들기"(`regenerate`)를 눌렀을 때(확인 시트를 연다). 종류는 카드가 정한다 */
  onRegenerate: (kind: RegenerateKind) => void;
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

function CardItem({ item }: { item: RecommendationItem }) {
  return (
    <li className={styles.entry}>
      <p className={styles.entryHead}>
        <span>{PRESCRIPTION_TYPE_LABELS[item.type]}</span>
        <Badge tone={item.added_by === "agent" ? "accent" : "primary"}>
          {ACTOR_LABELS[item.added_by]}
        </Badge>
      </p>
      <p className={styles.itemTitle}>{item.title}</p>
      <ItemDetails item={item} />
    </li>
  );
}

function ActiveCard({ card }: { card: Recommendation }) {
  return (
    <>
      <ul aria-label={M.itemList} className={styles.plainList}>
        {card.items.map((item) => (
          <CardItem key={item.item_id} item={item} />
        ))}
      </ul>
      {card.cautions.length > 0 && (
        <ul aria-label={M.cautionList} className={styles.cautions}>
          {card.cautions.map((caution, i) => (
            <li key={`${i}:${caution}`}>{caution}</li>
          ))}
        </ul>
      )}
      <p className={styles.itemMeta}>
        {`${M.lastModified} ${ACTOR_LABELS[card.last_modified_by]} · `}
        <time dateTime={card.updated_at}>{formatStamp(card.updated_at)}</time>
      </p>
    </>
  );
}

export function RecommendationCard({ card, disabled, onRegenerate }: RecommendationCardProps) {
  const open = isOpenCard(card) ? card : null;
  return (
    <div className={styles.card} data-recommendation-id={open?.recommendation_id}>
      {open === null && <p className={mealStyles.messageText}>{M.noCard}</p>}
      {open?.status === "failed" && <p className={mealStyles.messageText}>{M.failed}</p>}
      {open?.status === "active" && <ActiveCard card={open} />}
      <div className={styles.actions}>
        <Button
          variant="secondary"
          disabled={disabled}
          onClick={() => onRegenerate(open === null ? "create" : "regenerate")}
        >
          {open === null ? M.create : M.regenerate}
        </Button>
      </div>
    </div>
  );
}
