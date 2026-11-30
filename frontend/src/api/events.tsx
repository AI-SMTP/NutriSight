/**
 * 시스템 이벤트(SSE) 구독 Provider와 `useSystemEvents` 훅.
 *
 * - 정본: `docs/specs/frontend-shell-upload.md` 'SSE 구독'(Vitest의 주입식 구독 포함)·'끼니 조회 순서 규칙'(SSE를 받으면 재조회).
 * - 화면 ①②의 공통 레이아웃에 Provider 하나를 두고, 그 Provider가 마운트된 동안 연결 하나를 연다.
 *   레이아웃 안에서 화면을 오가도 연결은 그대로이고, 레이아웃을 벗어나면 `close()`한다.
 * - 구독 화면에는 `photo.status_changed` 데이터와 연결 `open`(첫 연결·재연결 모두)을 알린다.
 *   거르기(`meal_plan_id`)와 재조회는 화면이 한다. `kind`가 있든 없든 그대로 넘긴다.
 * - 화면 ③④용으로 시스템 이벤트 6종(`systemEvents.ts`)을 이름별 유니온으로 `onSystemEvent`에 넘긴다.
 *   `photo.status_changed`는 `onSystemEvent`와 `onPhotoStatusChanged`에 모두 넘긴다.
 *   화면이 쓰는 ID 필드가 문자열이 아니면 버린다(필수 필드 표는 `systemEvents.ts`).
 * - 연결 상태(`connecting`·`open`)를 `useSystemEventsState()`로 읽는다. `open`을 받으면 `open`,
 *   `error`(끊김·재연결 시도)를 받으면 `connecting`이다 (제안).
 * - 재연결은 브라우저 `EventSource`의 자동 재연결에 맡기고, 재연결 때 오는 `open`을 그대로 알린다.
 *   `Last-Event-ID` 재전송은 쓰지 않는다.
 * - 한계: 서버가 200이 아니거나 `text/event-stream`이 아닌 응답을 주면 브라우저가 연결을 CLOSED로
 *   만들고 다시 연결하지 않는다. 파일럿에서는 이를 받아들인다(수동 재연결을 두지 않는다).
 * - 연결 함수는 주입할 수 있다. 기본값은 `new EventSource("/api/events")`이고,
 *   Vitest는 모의 이벤트 버스를 발행기로 쓰는 연결(`src/test/mockConnect.ts`)을 넣는다.
 */
import {
  createContext,
  useContext,
  useEffect,
  useEffectEvent,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";

import {
  EVENTS_PATH,
  PHOTO_STATUS_CHANGED_EVENT,
  type PhotoStatusChangedEvent,
} from "./provisional";
import { parseSystemEvent, SYSTEM_EVENT_NAMES, type SystemEvent } from "./systemEvents";

/** Provider가 쓰는 연결의 최소 형태. 브라우저 `EventSource`가 그대로 맞는다 */
export interface SystemEventSource {
  addEventListener(type: string, listener: (event: Event) => void): void;
  close(): void;
}

/** 연결을 새로 여는 함수 */
export type ConnectSystemEvents = () => SystemEventSource;

export interface SystemEventsHandlers {
  /** `photo.status_changed`를 받을 때마다 부른다 */
  onPhotoStatusChanged?: (event: PhotoStatusChangedEvent) => void;
  /** 연결이 열릴 때마다(첫 연결·재연결) 부른다 */
  onOpen?: () => void;
  /** 시스템 이벤트 6종을 받을 때마다 이름별 유니온으로 부른다 */
  onSystemEvent?: (event: SystemEvent) => void;
}

/** 연결 상태. 연결이 열리기 전·끊긴 뒤 재연결 중이면 `connecting` */
export type SystemEventsState = "connecting" | "open";

/** 기본 연결: 같은 출처의 `/api/events` */
export const connectEventSource: ConnectSystemEvents = () => new EventSource(EVENTS_PATH);

/** 레지스트리 구독자. 사진 이벤트 호환 콜백은 `useSystemEvents`가 `onSystemEvent` 위에서 처리한다 */
type RegistryHandlers = Pick<SystemEventsHandlers, "onOpen" | "onSystemEvent">;

interface Registry {
  subscribe(handlers: RegistryHandlers): () => void;
  notifyOpen(): void;
  notifyError(): void;
  notifySystemEvent(event: SystemEvent): void;
  /** 연결 상태 구독(`useSyncExternalStore`용) */
  subscribeState(listener: () => void): () => void;
  getState(): SystemEventsState;
}

function createRegistry(): Registry {
  let subscribers: ReadonlySet<RegistryHandlers> = new Set();
  let stateListeners: ReadonlySet<() => void> = new Set();
  let state: SystemEventsState = "connecting";

  function setState(next: SystemEventsState): void {
    if (state === next) return;
    state = next;
    for (const listener of stateListeners) listener();
  }

  return {
    subscribe(handlers) {
      subscribers = new Set([...subscribers, handlers]);
      return () => {
        subscribers = new Set([...subscribers].filter((h) => h !== handlers));
      };
    },
    notifyOpen() {
      setState("open");
      for (const handlers of subscribers) handlers.onOpen?.();
    },
    notifyError() {
      setState("connecting");
    },
    notifySystemEvent(event) {
      for (const handlers of subscribers) handlers.onSystemEvent?.(event);
    },
    subscribeState(listener) {
      stateListeners = new Set([...stateListeners, listener]);
      return () => {
        stateListeners = new Set([...stateListeners].filter((l) => l !== listener));
      };
    },
    getState() {
      return state;
    },
  };
}

/**
 * 메시지 데이터를 이벤트로 읽는다. 화면이 쓰는 `meal_plan_id`·`photo_id`가 문자열이 아니면
 * (JSON 오류 포함) 버린다. 나머지 필드는 계약(`PhotoStatusChangedEvent`)을 믿는다.
 */
export function parsePhotoStatusChanged(event: Event): PhotoStatusChangedEvent | null {
  return parseSystemEvent(PHOTO_STATUS_CHANGED_EVENT, event)?.data ?? null;
}

const SystemEventsContext = createContext<Registry | null>(null);

export interface SystemEventsProviderProps {
  /** 연결 함수. 마운트할 때 한 번만 부르며, 마운트 뒤 바뀌어도 다시 연결하지 않는다 */
  connect?: ConnectSystemEvents;
  children?: ReactNode;
}

export function SystemEventsProvider({
  connect = connectEventSource,
  children,
}: SystemEventsProviderProps) {
  const [registry] = useState(createRegistry);
  // 연결 함수가 다시 렌더할 때 새 함수로 와도 연결을 다시 만들지 않도록 이펙트 의존성에서 뺀다.
  // StrictMode 개발 모드에서는 이펙트가 두 번 실행되어 connect가 두 번 불리고 첫 연결은 바로 닫힌다.
  const openConnection = useEffectEvent(() => connect());

  useEffect(() => {
    const source = openConnection();
    source.addEventListener("open", () => registry.notifyOpen());
    source.addEventListener("error", () => registry.notifyError());
    for (const name of SYSTEM_EVENT_NAMES) {
      source.addEventListener(name, (event) => {
        const parsed = parseSystemEvent(name, event);
        if (parsed !== null) registry.notifySystemEvent(parsed);
      });
    }
    return () => source.close();
  }, [registry]);

  return <SystemEventsContext value={registry}>{children}</SystemEventsContext>;
}

/**
 * 시스템 이벤트를 구독한다. 콜백은 항상 마지막 렌더의 것을 부르므로 매 렌더 새 함수를 넘겨도 된다.
 * `SystemEventsProvider` 안에서만 쓴다.
 */
export function useSystemEvents({
  onPhotoStatusChanged,
  onOpen,
  onSystemEvent,
}: SystemEventsHandlers): void {
  const registry = useRegistry("useSystemEvents");
  const handleOpen = useEffectEvent(() => {
    onOpen?.();
  });
  const handleSystem = useEffectEvent((event: SystemEvent) => {
    onSystemEvent?.(event);
    if (event.name === PHOTO_STATUS_CHANGED_EVENT) onPhotoStatusChanged?.(event.data);
  });

  useEffect(
    () =>
      registry.subscribe({
        onOpen: () => handleOpen(),
        onSystemEvent: (event) => handleSystem(event),
      }),
    [registry],
  );
}

/** 연결 상태(`connecting`·`open`)를 읽는다. `SystemEventsProvider` 안에서만 쓴다 */
export function useSystemEventsState(): SystemEventsState {
  const registry = useRegistry("useSystemEventsState");
  return useSyncExternalStore(registry.subscribeState, registry.getState);
}

function useRegistry(hookName: string): Registry {
  const registry = useContext(SystemEventsContext);
  if (registry === null) {
    throw new Error(`${hookName}는 SystemEventsProvider 안에서만 쓸 수 있습니다`);
  }
  return registry;
}
