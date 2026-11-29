/**
 * 환자별 추천 카드 패널(스펙 3.6). `PatientPanels`(키 = 환자 ID) 안에 있어 환자를 바꾸면 다시 마운트된다.
 * 이후 단계의 편집·확정 상태도 이 패널이 보유한다.
 *
 * 다시 만들기·추천 만들기:
 * - 확인 시트를 거친다. 요청 중에는 시트를 연 채 버튼을 막고, 카드 조작도 막는다(`useSubmission`이 중복 제출을 막는다).
 * - 201(새 카드가 `active`든 `failed`든)이면 카드 자원을 `refetch()`한다. 응답 카드로 화면을 바로 바꾸지 않는다
 *   (스펙 3.4 규칙 4). 재조회는 응답을 받은 뒤 보내므로 늦은 응답이 SSE로 이미 읽은 최신 카드를 되돌리지 않는다.
 * - 실패하면 오류 표의 안내를 보이고 카드를 다시 읽는다. 자동 재전송은 없다. 응답을 못 받았어도 서버가 커밋했을 수
 *   있으므로 다시 읽은 카드가 결과를 보인다.
 * - 요청 중 환자를 바꾸거나 화면을 떠나면 `useSubmission`이 응답을 버린다.
 */
import { useState } from "react";

import { regenerateRecommendation, type Recommendation } from "../../api/patients";
import type { ApiErrorKind } from "../../api/provisional";
import { ConfirmSheet } from "../../components/ConfirmSheet";
import { ErrorAlert } from "../shared/MealScreenParts";
import { useSubmission } from "../shared/useSubmission";
import type { Resource } from "../shared/useResource";
import { DoctorPanel } from "./DoctorPanel";
import { PANEL_TITLES, RECOMMENDATION_MESSAGES as M } from "./messages";
import { RecommendationCard, type RegenerateKind } from "./RecommendationCard";

export interface RecommendationPanelProps {
  patientId: string;
  resource: Resource<Recommendation | null>;
}

/**
 * 다시 만들기 실패 안내(스펙 3.6 오류 표). 404 → 찾을 수 없음, 422 → 입력값, 그 밖 → 연결 실패.
 * 계약상 regenerate의 오류 응답은 404뿐이다(`patient-recommendation-api.md`). 422 분기는 공용 오류 표를 따른 방어다.
 */
function regenerateErrorMessage(kind: ApiErrorKind | null): string | null {
  if (kind === null) return null;
  if (kind === "not_found") return M.notFound;
  if (kind === "invalid") return M.invalid;
  return M.unreachable;
}

const SHEETS: Readonly<Record<RegenerateKind, { title: string; message: string; label: string }>> =
  {
    regenerate: {
      title: M.regenerateSheetTitle,
      message: M.regenerateSheetMessage,
      label: M.regenerate,
    },
    create: { title: M.createSheetTitle, message: M.createSheetMessage, label: M.create },
  };

export function RecommendationPanel({ patientId, resource }: RecommendationPanelProps) {
  const submission = useSubmission();
  // 시트 종류는 열 때 잡는다. 시트가 열린 동안 SSE로 카드가 바뀌어도 문구가 바뀌지 않는다
  const [sheet, setSheet] = useState<RegenerateKind | null>(null);
  const { refetch } = resource;

  // 성공·실패 모두 시트를 닫고 카드를 다시 읽는다. 화면 데이터는 이 재조회 응답에서만 온다
  const settle = () => {
    setSheet(null);
    void refetch();
  };
  const confirm = () => {
    submission.submit({ patientId }, (request) => regenerateRecommendation(request.patientId), {
      onSuccess: settle,
      onError: settle,
    });
  };
  // 닫혀 있을 때 문구는 쓰이지 않는다
  const copy = SHEETS[sheet ?? "create"];

  return (
    <>
      <DoctorPanel
        title={PANEL_TITLES.recommendation}
        resource={resource}
        footer={<ErrorAlert message={regenerateErrorMessage(submission.error)} />}
      >
        {(card) => (
          <RecommendationCard
            card={card}
            disabled={submission.busy}
            onRegenerate={(kind) => {
              // 새 시도를 시작하므로 지난 요청의 오류 안내를 지운다
              submission.clearError();
              setSheet(kind);
            }}
          />
        )}
      </DoctorPanel>
      <ConfirmSheet
        open={sheet !== null}
        title={copy.title}
        message={copy.message}
        confirmLabel={copy.label}
        onConfirm={confirm}
        onCancel={() => setSheet(null)}
        busy={submission.busy}
      />
    </>
  );
}
