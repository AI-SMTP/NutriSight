// 모의 이벤트 버스(eventBus.ts) 테스트.
import type { PhotoStatusChangedEvent } from "../api/provisional";
import type { SystemEvent } from "../api/systemEvents";
import { createEventBus } from "./eventBus";

const EVENT: PhotoStatusChangedEvent = {
  photo_id: "mock_photo_1",
  kind: "post",
  patient_id: "NS03",
  meal_plan_id: "2026-11-27_lunch_general",
  meal_order_id: "NS03_2026-11-27_lunch",
  status: "queued",
  stage: null,
  at: "2026-11-27T12:00:00.000Z",
};

describe("createEventBus", () => {
  it("구독자 모두에게 발행 순서대로 전달한다", () => {
    const bus = createEventBus();
    const a: PhotoStatusChangedEvent[] = [];
    const b: PhotoStatusChangedEvent[] = [];
    bus.subscribe((e) => a.push(e));
    bus.subscribe((e) => b.push(e));

    bus.publish(EVENT);
    bus.publish({ ...EVENT, status: "done" });

    expect(a.map((e) => e.status)).toEqual(["queued", "done"]);
    expect(b).toEqual(a);
  });

  it("구독 해제 뒤에는 받지 않는다", () => {
    const bus = createEventBus();
    const listener = vi.fn();
    const unsubscribe = bus.subscribe(listener);

    unsubscribe();
    bus.publish(EVENT);

    expect(listener).not.toHaveBeenCalled();
  });

  it("버스마다 구독자가 따로다", () => {
    const first = createEventBus();
    const second = createEventBus();
    const listener = vi.fn();
    first.subscribe(listener);

    second.publish(EVENT);

    expect(listener).not.toHaveBeenCalled();
  });

  it("publish한 사진 이벤트는 subscribeSystem에 photo.status_changed로 전달된다", () => {
    const bus = createEventBus();
    const received: SystemEvent[] = [];
    bus.subscribeSystem((event) => received.push(event));

    bus.publish(EVENT);

    expect(received).toEqual([{ name: "photo.status_changed", data: EVENT }]);
  });

  it("publishSystem한 사진 이벤트는 subscribe에 데이터만 전달된다", () => {
    const bus = createEventBus();
    const listener = vi.fn();
    bus.subscribe(listener);

    bus.publishSystem({ name: "photo.status_changed", data: EVENT });

    expect(listener).toHaveBeenCalledTimes(1);
    expect(listener).toHaveBeenCalledWith(EVENT);
  });

  it("publishSystem한 사진 외 이벤트는 subscribe에 전달되지 않고 subscribeSystem에만 전달된다", () => {
    const bus = createEventBus();
    const photoListener = vi.fn();
    const systemListener = vi.fn();
    bus.subscribe(photoListener);
    bus.subscribeSystem(systemListener);
    const event: SystemEvent = {
      name: "alert.changed",
      data: {
        patient_id: "NS03",
        alert_id: "alert_1",
        level: "warning",
        previous_level: null,
        at: "2026-11-27T12:00:00.000Z",
      },
    };

    bus.publishSystem(event);

    expect(photoListener).not.toHaveBeenCalled();
    expect(systemListener).toHaveBeenCalledWith(event);
  });

  it("subscribeSystem 해제 뒤에는 받지 않고, 같은 버스의 subscribe 구독은 그대로다", () => {
    const bus = createEventBus();
    const systemListener = vi.fn();
    const photoListener = vi.fn();
    const unsubscribe = bus.subscribeSystem(systemListener);
    const unsubscribePhoto = bus.subscribe(photoListener);

    unsubscribe();
    bus.publish(EVENT);
    expect(systemListener).not.toHaveBeenCalled();
    expect(photoListener).toHaveBeenCalledTimes(1);

    unsubscribePhoto();
    bus.publish(EVENT);
    expect(photoListener).toHaveBeenCalledTimes(1);
  });
});
