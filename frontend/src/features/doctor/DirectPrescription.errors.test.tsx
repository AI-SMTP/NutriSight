// 화면 ③ 직접 처방의 응답 분류·안내·포커스 테스트(`docs/specs/frontend-doctor-status.md` '직접 처방'). 환자는 NS03이다.
// - 응답 유실(확인 흐름)은 연결 오류·5xx만이다. 그 밖의 4xx는 404·422처럼 안내를 보이고 입력을 유지한다.
//   연결 오류의 확인 흐름은 `DirectPrescription.test.tsx`의 "첫 자동 확인 중 선택지 숨김"이 본다.
// - 직접 처방 영역 안에서 포커스를 받던 요소가 사라지면 영역 제목("직접 처방")으로 포커스를 옮긴다.
import { waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { http } from "msw";

import { detailResponse } from "../../mocks/errorHandlers";
import { server } from "../../mocks/server";
import { dialog } from "../../test/confirmItems";
import {
  CHECKING,
  commitElsewhere,
  confirmButton,
  DIRECT_PATH,
  directButton,
  directEditor,
  directField,
  directRegion,
  GET_HISTORY,
  queryDirectEditor,
  reachChecking,
  reachUnconfirmed,
  RECHECK,
  renderDirect,
  SAVED,
  shows,
  submitDirect,
  TITLE,
  waitUnconfirmed,
} from "../../test/directPrescription";
import { holdGet } from "../../test/heldRequests";
import { count } from "../../test/recommendationCard";

const directTitle = () =>
  within(directRegion()).getByRole("heading", { name: "직접 처방", level: 2 });

/** 상태 코드 `status`의 실패 응답(본문은 FastAPI 기본 형태) */
const failWith = (status: number) => () => detailResponse(status, "모의 오류");

describe("화면 ③ 직접 처방 응답 분류·안내·포커스", () => {
  it.each([
    [400, "서버에 연결할 수 없습니다. 다시 시도하세요."],
    [429, "서버에 연결할 수 없습니다. 다시 시도하세요."],
    [404, "환자 또는 카드를 찾을 수 없습니다."],
    [422, "입력값을 확인하세요."],
  ])(
    "%i 응답은 응답 유실로 보지 않고 안내와 입력을 유지해 다시 제출할 수 있다",
    async (status, message) => {
      const user = userEvent.setup();
      const { requests } = await renderDirect({ sse: true });
      server.use(http.post(DIRECT_PATH, failWith(status)));
      // 덮어쓴 핸들러가 POST에 응답하므로 POST는 기록에 없다. 제출 전 기록 길이 뒤만 본다
      const mark = requests.length;
      await submitDirect(user);

      await waitFor(() =>
        expect(within(directEditor()).getByRole("alert")).toHaveTextContent(message),
      );
      expect(shows(CHECKING)).toBe(false);
      expect(directField(1, "제목")).toHaveValue(TITLE);
      expect(directField(1, "제목")).not.toHaveAttribute("readonly");
      expect(confirmButton()).toBeEnabled();
      expect(dialog()).toBeNull();
      // 확인 흐름(처방 이력 재조회)으로 가지 않는다
      expect(count(requests.slice(mark), GET_HISTORY)).toBe(0);
    },
  );

  it.each([500, 503])("%i 응답은 응답 유실로 보고 확인 중으로 둔다", async (status) => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    server.use(http.post(DIRECT_PATH, failWith(status)));
    const { held } = holdGet(DIRECT_PATH);
    await submitDirect(user);

    await waitFor(() => expect(held).toHaveLength(1));
    expect(shows(CHECKING)).toBe(true);
    expect(confirmButton()).toBeDisabled();
    held[0]!.respond([]);
    await waitUnconfirmed();
  });

  it("실패 안내는 초안을 고치면 지운다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: true });
    server.use(http.post(DIRECT_PATH, failWith(422)));
    await submitDirect(user);
    await waitFor(() => expect(within(directEditor()).queryByRole("alert")).not.toBeNull());

    await user.type(directField(1, "제목"), " 추가");

    expect(within(directEditor()).queryByRole("alert")).toBeNull();
    expect(directField(1, "제목")).toHaveValue(`${TITLE} 추가`);
  });

  it("포커스: 201 뒤 편집기가 닫히면 직접 처방 제목으로 간다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: true });
    await submitDirect(user);

    await waitFor(() => expect(queryDirectEditor()).toBeNull());
    await waitFor(() => expect(directTitle()).toHaveFocus());
  });

  it("포커스: 결과 미확인에서 다시 확인으로 저장 확인되면 직접 처방 제목으로 간다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    const { bodies } = await reachUnconfirmed(user);
    commitElsewhere(bodies[0]!, false);

    await user.click(directButton(RECHECK));

    await waitFor(() => expect(shows(SAVED)).toBe(true));
    await waitFor(() => expect(directTitle()).toHaveFocus());
  });

  it("포커스: 응답 유실 직후 확인 중에도 포커스는 body로 빠지지 않고 직접 처방 제목에 있다", async () => {
    const user = userEvent.setup();
    await renderDirect({ sse: false });
    const { held } = await reachChecking(user);

    expect(shows(CHECKING)).toBe(true);
    await waitFor(() => expect(directTitle()).toHaveFocus());
    expect(document.activeElement).not.toBe(document.body);
    held[0]!.respond([]);
    await waitUnconfirmed();
  });
});
