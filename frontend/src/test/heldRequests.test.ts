// 요청 보류 도우미(`holdResponse`·`holdGet`) 계약 테스트.
// - `holdResponse`: 기본 핸들러가 먼저 실행되어 모의 상태 커밋·이벤트 발행이 끝난 뒤 응답 전달만 보류된다.
// - `holdGet`: 경로 패턴의 GET을 도착 순서대로 붙잡고 `pass`·`respond`·`fail`로 끝낸다.
// - `holdPatch`: `holdGet`과 같은 방식으로 PATCH를 붙잡는다. `pass()`는 해제 시점의 모의 상태로 판정한다.
import type { SystemEvent } from "../api/systemEvents";
import { updateCard } from "../mocks/clinical";
import { NS10_CARD_ID } from "../mocks/clinicalFixtures";
import { currentRecommendation } from "../mocks/clinicalQueries";
import { eventBus } from "../mocks/eventBus";
import { mockState } from "../mocks/state";
import { holdGet, holdPatch, holdResponse } from "./heldRequests";

const REGENERATE = "/api/patients/:id/recommendation/regenerate";

function apiUrl(path: string): string {
  return `${globalThis.location.origin}${path}`;
}

/** 프로미스가 아직 끝나지 않았는지(마이크로태스크·매크로태스크 한 바퀴 뒤 확인) */
async function isPending(promise: Promise<unknown>): Promise<boolean> {
  const marker = Symbol("pending");
  const settled = await Promise.race([
    promise.then(
      () => "settled",
      () => "settled",
    ),
    new Promise((resolve) => setTimeout(() => resolve(marker), 20)),
  ]);
  return settled === marker;
}

/** `held`가 `count`건이 될 때까지 기다린다 */
async function waitForHeld(held: readonly unknown[], count: number): Promise<void> {
  await vi.waitFor(() => expect(held).toHaveLength(count));
}

describe("holdResponse", () => {
  it("기본 핸들러로 커밋·이벤트 발행을 먼저 끝내고, 확정된 응답은 release() 때 돌려준다", async () => {
    const events: SystemEvent[] = [];
    const unsubscribe = eventBus.subscribeSystem((event) => events.push(event));
    const hold = holdResponse("post", REGENERATE);

    const response = fetch(apiUrl("/api/patients/NS10/recommendation/regenerate"), {
      method: "POST",
    });
    await hold.committed.promise;

    const committed = currentRecommendation(mockState.get(), "NS10");
    expect(committed?.recommendation_id).not.toBe(NS10_CARD_ID);
    expect(events.map((e) => e.name)).toEqual(["recommendation.created"]);
    expect(await isPending(response)).toBe(true);

    // 해제 전에 상태가 더 바뀌어도 응답은 커밋 시점에 확정된 본문이다
    mockState.reset();
    hold.release();
    const released = await response;
    expect(released.status).toBe(201);
    expect(((await released.json()) as { recommendation_id: string }).recommendation_id).toBe(
      committed?.recommendation_id,
    );
    unsubscribe();
  });

  it("첫 요청 한 건만 붙잡고, 두 번째 요청은 보류 없이 기본 핸들러로 간다", async () => {
    const hold = holdResponse("post", REGENERATE);
    const url = apiUrl("/api/patients/NS10/recommendation/regenerate");

    const first = fetch(url, { method: "POST" });
    await hold.committed.promise;
    const second = await fetch(url, { method: "POST" });

    expect(second.status).toBe(201);
    expect(await isPending(first)).toBe(true);
    hold.release();
    expect((await first).status).toBe(201);
  });

  it("기본 핸들러가 응답하지 않는 요청이면 committed가 실패한다(테스트 설정 오류)", async () => {
    const hold = holdResponse("get", "/api/not-a-route");

    const response = fetch(apiUrl("/api/not-a-route"));

    await expect(hold.committed.promise).rejects.toThrow(/기본 핸들러/);
    expect((await response).status).toBe(500);
  });
});

describe("holdGet", () => {
  it("경로 패턴의 GET을 도착 순서대로 붙잡고 pass·respond·fail로 끝낸다", async () => {
    const { held } = holdGet("/api/patients/:id/recommendation");

    const first = fetch(apiUrl("/api/patients/NS10/recommendation"));
    await waitForHeld(held, 1);
    const second = fetch(apiUrl("/api/patients/NS01/recommendation"));
    await waitForHeld(held, 2);
    const third = fetch(apiUrl("/api/patients/NS02/recommendation"));
    await waitForHeld(held, 3);

    expect(held.map((h) => h.path)).toEqual([
      "/api/patients/NS10/recommendation",
      "/api/patients/NS01/recommendation",
      "/api/patients/NS02/recommendation",
    ]);
    expect(await isPending(first)).toBe(true);

    held[0]!.pass();
    held[1]!.respond({ recommendation_id: "직접 준 본문" });
    held[2]!.fail("server");

    expect(((await (await first).json()) as { recommendation_id: string }).recommendation_id).toBe(
      NS10_CARD_ID,
    );
    expect(await (await second).json()).toEqual({ recommendation_id: "직접 준 본문" });
    expect((await third).status).toBe(500);
  });

  it("경로가 다른 GET은 붙잡지 않는다", async () => {
    const { held } = holdGet("/api/patients/:id/recommendation");

    const response = await fetch(apiUrl("/api/patients/NS10/alert"));

    expect(response.status).toBe(200);
    expect(held).toHaveLength(0);
  });
});

describe("holdPatch", () => {
  const url = () => apiUrl(`/api/recommendations/${NS10_CARD_ID}`);

  function patchBody(expectedUpdatedAt: string): RequestInit {
    return {
      method: "PATCH",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ items: [], expected_updated_at: expectedUpdatedAt }),
    };
  }

  function currentCard() {
    const card = currentRecommendation(mockState.get(), "NS10");
    if (card === null) throw new Error("NS10 카드가 없다");
    return card;
  }

  it("PATCH를 도착 순서대로 붙잡고, pass()는 해제 시점의 모의 상태로 기본 핸들러가 판정한다", async () => {
    const { held } = holdPatch("/api/recommendations/:id");
    const baseline = currentCard().updated_at;

    const first = fetch(url(), patchBody(baseline));
    await waitForHeld(held, 1);
    expect(held[0]!.path).toBe(`/api/recommendations/${NS10_CARD_ID}`);
    expect(await isPending(first)).toBe(true);
    // 붙잡힌 동안에는 커밋되지 않는다
    expect(currentCard().updated_at).toBe(baseline);

    // 해제 전에 카드가 바뀌면 기본 핸들러가 409 stale로 판정한다
    mockState.update((state) => updateCard(state, { ...currentCard(), updated_at: "changed" }));
    held[0]!.pass();
    const response = await first;
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ detail: "stale" });
  });

  it("respond는 200, fail은 오류로 끝내고 모의 상태는 바꾸지 않는다", async () => {
    const { held } = holdPatch("/api/recommendations/:id");
    const baseline = currentCard().updated_at;

    const first = fetch(url(), patchBody(baseline));
    await waitForHeld(held, 1);
    const second = fetch(url(), patchBody(baseline));
    await waitForHeld(held, 2);

    held[0]!.respond({ ok: true });
    held[1]!.fail("conflict");

    const answered = await first;
    expect(answered.status).toBe(200);
    expect(await answered.json()).toEqual({ ok: true });
    expect((await second).status).toBe(409);
    expect(currentCard().updated_at).toBe(baseline);
  });

  it("GET은 붙잡지 않는다", async () => {
    const { held } = holdPatch("/api/recommendations/:id");

    const response = await fetch(apiUrl("/api/patients/NS10/recommendation"));

    expect(response.status).toBe(200);
    expect(held).toHaveLength(0);
  });
});
