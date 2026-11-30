// 화면 ④ 문구 표와 오류 해석(`docs/specs/frontend-doctor-status.md` '처리 상태 화면', 시스템 구조 4절 "화면 ④ 표시").
import type { PhotoOutcome, PhotoStage, PhotoStatus } from "../../api/provisional";
import type { BadgeTone } from "../../components/Badge";
import {
  OUTCOME_LABELS,
  STAGE_LABELS,
  STAGE_ORDER,
  STATUS_LABELS,
  STATUS_TONES,
  UNKNOWN_STAGE_LABEL,
  parsePhotoError,
} from "./labels";

describe("화면 ④ 상태 문구", () => {
  it.each([
    ["uploaded", "업로드됨"],
    ["waiting_baseline", "기준 사진 대기"],
    ["queued", "대기 중"],
    ["analyzing", "분석 중"],
    ["done", "완료"],
    ["not_determinable", "판단 불가"],
    ["failed", "실패"],
  ] as const satisfies readonly (readonly [PhotoStatus, string])[])("%s → %s", (status, label) => {
    expect(STATUS_LABELS[status]).toBe(label);
  });

  it("상태 7종 모두에 문구가 있다", () => {
    expect(Object.keys(STATUS_LABELS)).toHaveLength(7);
  });
});

// 최종안 FinalStatus 아트보드 기준 상태 배지 tone(팀 제안안). `uploaded`는 아트보드에 없어 대기 계열과 같게 둔다.
describe("화면 ④ 상태 배지 tone", () => {
  it.each([
    ["uploaded", "neutral"],
    ["waiting_baseline", "neutral"],
    ["queued", "neutral"],
    ["analyzing", "accent"],
    ["done", "primary"],
    ["not_determinable", "caution"],
    ["failed", "danger"],
  ] as const satisfies readonly (readonly [PhotoStatus, BadgeTone])[])(
    "%s → %s",
    (status, tone) => {
      expect(STATUS_TONES[status]).toBe(tone);
    },
  );

  it("상태 7종 모두에 tone이 있다", () => {
    expect(Object.keys(STATUS_TONES)).toHaveLength(7);
  });
});

describe("화면 ④ 단계·결과 문구", () => {
  it.each([
    ["intake", "섭취 추정"],
    ["nutrition", "영양 계산"],
    ["alert", "경고 평가"],
    ["recommendation", "처방 추천"],
  ] as const satisfies readonly (readonly [PhotoStage, string])[])(
    "단계 %s → %s",
    (stage, label) => {
      expect(STAGE_LABELS[stage]).toBe(label);
    },
  );

  it("단계 순서는 섭취 추정 → 영양 계산 → 경고 평가 → 처방 추천이다", () => {
    expect(STAGE_ORDER.map((stage) => STAGE_LABELS[stage])).toEqual([
      "섭취 추정",
      "영양 계산",
      "경고 평가",
      "처방 추천",
    ]);
  });

  it.each([
    ["no_change", "변화 없음"],
    ["alert_changed", "경고 수준 바뀜"],
    ["warning_raised", "경고 상승"],
  ] as const satisfies readonly (readonly [PhotoOutcome, string])[])(
    "결과 %s → %s",
    (outcome, label) => {
      expect(OUTCOME_LABELS[outcome]).toBe(label);
    },
  );
});

describe("parsePhotoError", () => {
  it.each([
    ["intake: VLM timeout", "섭취 추정"],
    ["nutrition: recipe missing", "영양 계산"],
    ["alert: db locked", "경고 평가"],
    ["recommendation: agent error", "처방 추천"],
    [" intake : spaced", "섭취 추정"],
    ["upload: unknown stage", UNKNOWN_STAGE_LABEL],
    ["콜론 없는 오류", UNKNOWN_STAGE_LABEL],
    ["", UNKNOWN_STAGE_LABEL],
  ])("%j → 단계 %s, 원문 그대로", (error, stageLabel) => {
    expect(parsePhotoError(error)).toEqual({ stageLabel, raw: error });
  });

  it("모르는 단계 문구는 '알 수 없는 단계'다", () => {
    expect(UNKNOWN_STAGE_LABEL).toBe("알 수 없는 단계");
  });

  it("오류가 없으면(null) null이다", () => {
    expect(parsePhotoError(null)).toBeNull();
  });

  it("원문의 두 번째 콜론 뒤(Traceback 등)는 단계 이름 판정에 쓰지 않는다", () => {
    const error = "intake: Traceback (most recent call last): File x";
    expect(parsePhotoError(error)).toEqual({ stageLabel: "섭취 추정", raw: error });
  });
});
