"""실제 추천 생성기 수동 확인 (계획 Story 5, 스펙 G4).

실행: `cd backend && uv run python -m scripts.check_real_generator`.

`Settings(recommender="real")`로 앱을 만들어 등록부의 `real` 생성 함수가 실제로 선택되게 하고,
lifespan까지 시작한 뒤 NS01 '다시 만들기'(`POST .../recommendation/regenerate`)와 현재 카드 조회
(`GET .../recommendation`)를 부른다. 실제 Anthropic API를 부른다.

측정은 앱 생성 동안만 `wiring._build_real_agent_model`을 감싸 생성기 모델에 붙인 집계 콜백으로
한다(계획 P1·P5). 앱 코드는 바꾸지 않는다. 출력은 환자 ID·요청 내용이 없는 마크다운 표 한 줄과
안내 한 줄이다. 실행 구간의 로그(생성 서비스 경고, SDK·HTTP 디버그 로그)는 메모리에만 모으고
출력하지 않는다(계획 P6). 앱 모듈(`app.main`)은 키 확인 뒤 함수 안에서 import한다(계획 P7).

종료 코드: 통과 0, 실패 1, 키 없음 2. 실패 사유는 고정 값(`not_real`·`generation_failed`·
`unexpected_status`·`card_mismatch`·`unexpected_error`)만 쓴다. 계획 P6 표 밖의 사유로, 실행 중
Ctrl+C(`KeyboardInterrupt`)는 stderr에 고정 문구 `interrupted`만 내고 130으로 끝난다(체인된 예외
메시지는 내지 않는다). 실행 구간의 `warnings` 경고도 출력하지 않는다.
"""

from __future__ import annotations

import argparse
import logging
import os
import sys
import time
import warnings
from collections.abc import Iterator, Mapping
from contextlib import contextmanager
from dataclasses import dataclass
from typing import TYPE_CHECKING, Any
from unittest.mock import patch

from langchain_core.callbacks import BaseCallbackHandler
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, LLMResult
from langsmith import tracing_context

if TYPE_CHECKING:
    from collections.abc import Callable

    import httpx2
    from fastapi import FastAPI
    from langchain_core.language_models import BaseChatModel

    from app.config import Settings

    ModelBuilder = Callable[[Settings, str], BaseChatModel]

PATIENT_ID = "NS01"  # 섭취 기록과 카드가 있는 모의 환자. 출력에는 쓰지 않는다
REGENERATE_PATH = f"/api/patients/{PATIENT_ID}/recommendation/regenerate"
CURRENT_PATH = f"/api/patients/{PATIENT_ID}/recommendation"
SETTING_LABEL = "RECOMMENDER=real"
EXIT_OK = 0
EXIT_FAILED = 1
EXIT_NO_KEY = 2
EXIT_INTERRUPTED = 130  # 셸 관례: 128 + SIGINT(2)
INTERRUPTED_MESSAGE = "interrupted"
# 실행 구간 동안 처리기를 메모리 처리기로 바꾸는 로거. 앱, SDK(`anthropic`·`httpx2`),
# `TestClient`의 HTTP 클라이언트(starlette는 `httpx2`를 먼저 쓰고 없으면 `httpx`),
# 그 아래 연결 계층.
QUIET_LOGGERS = ("app", "anthropic", "httpx", "httpx2", "httpcore", "httpcore2")
# 모델 복사(`model_copy`)는 검증기를 다시 돌리지 않는다. 이 필드가 차 있으면 넣은 전송과 충돌한다
# (`tests/agent/payloads.py`의 `attach`와 같은 조건).
TRANSPORT_CONFLICTS = ("client", "async_client", "anthropic_proxy")
CACHED_CLIENTS = ("_client", "_async_client")
HEADER = (
    "구성",
    "모델",
    "effort",
    "경과 시간(초)",
    "입력/출력 토큰",
    "논리적 모델 호출 수",
    "결과",
)
RETRY_NOTE = "HTTP 요청 수는 SDK 재시도로 논리적 모델 호출 수 이상, 최대 2배일 수 있다."
NO_KEY_MESSAGE = (
    "missing_api_key: ANTHROPIC_API_KEY가 없다. 환경 변수나 backend/.env에 키를 넣고 다시 "
    "실행하라. 이 스크립트는 실제 API를 부른다"
)


# ---------------------------------------------------------------- 집계


class UsageCollector(BaseCallbackHandler):
    """생성기 모델의 논리적 호출 수와 입력/출력 토큰 합계를 센다(계획 P1).

    `raise_error`: 집계 오류를 삼키지 않고 올려 측정값이 조용히 틀리지 않게 한다.
    `run_inline`: 비동기 그래프에서도 이벤트 루프 안에서 차례로 불려 합산 순서가 섞이지 않는다.
    """

    raise_error = True
    run_inline = True

    def __init__(self) -> None:
        super().__init__()
        self.calls = 0
        self.input_tokens = 0
        self.output_tokens = 0

    def on_chat_model_start(self, serialized: dict[str, Any], messages: Any, **kwargs: Any) -> None:
        self.calls += 1

    def on_llm_end(self, response: LLMResult, **kwargs: Any) -> None:
        for generations in response.generations:
            for generation in generations:
                if not isinstance(generation, ChatGeneration):
                    continue
                message = generation.message
                usage = message.usage_metadata if isinstance(message, AIMessage) else None
                if usage:
                    self.input_tokens += usage.get("input_tokens", 0)
                    self.output_tokens += usage.get("output_tokens", 0)


# ---------------------------------------------------------------- 판정


@dataclass(frozen=True)
class Observed:
    """판정에 쓰는 관측값. 본문은 응답 JSON(없으면 `None`)이다."""

    recommender: str
    generator_is_agent: bool
    builder_calls: int
    post_status: int | None = None
    post_body: Mapping[str, Any] | None = None
    get_body: Mapping[str, Any] | None = None


def app_reason(recommender: str, generator_is_agent: bool, builder_calls: int) -> str | None:
    """앱이 실제 등록 경로로 만들어졌는지. 아니면 `not_real`."""
    if recommender != "real" or not generator_is_agent or builder_calls != 1:
        return "not_real"
    return None


def judge(observed: Observed) -> str | None:
    """통과면 `None`, 아니면 고정 실패 사유(계획 P1 결과 판정, P6 사유 표)."""
    reason = app_reason(observed.recommender, observed.generator_is_agent, observed.builder_calls)
    if reason is not None:
        return reason
    if observed.post_status != 201 or observed.post_body is None:
        return "unexpected_status"
    status = observed.post_body.get("status")
    if status == "failed":
        return "generation_failed"
    if status != "active":
        return "unexpected_status"
    get_body = observed.get_body or {}
    same = all(
        get_body.get(key) == observed.post_body.get(key) for key in ("recommendation_id", "status")
    )
    return None if same else "card_mismatch"


# ---------------------------------------------------------------- 출력


@dataclass(frozen=True)
class Report:
    model_id: str
    effort: str
    elapsed_s: float | None
    collector: UsageCollector
    reason: str | None
    post_status: int | None


def render(report: Report) -> str:
    """마크다운 표(헤더·구분·데이터 한 줄)와 HTTP 요청 수 안내. 환자 정보·본문은 넣지 않는다."""
    if report.reason is None:
        result = "통과"
    elif report.reason == "unexpected_status":
        result = f"실패(unexpected_status {report.post_status})"
    else:
        result = f"실패({report.reason})"
    elapsed = "-" if report.elapsed_s is None else f"{report.elapsed_s:.1f}"
    collector = report.collector
    cells = (
        SETTING_LABEL,
        report.model_id,
        report.effort,
        elapsed,
        f"{collector.input_tokens}/{collector.output_tokens}",
        str(collector.calls),
        result,
    )
    return "\n".join(
        (
            "| " + " | ".join(HEADER) + " |",
            "|" + "|".join(" --- " for _ in HEADER) + "|",
            "| " + " | ".join(cells) + " |",
            "",
            RETRY_NOTE,
        )
    )


# ---------------------------------------------------------------- 로그 차단


class _MemoryHandler(logging.Handler):
    """기록을 메모리에만 모은다. 출력하지 않는다."""

    def __init__(self) -> None:
        super().__init__(level=logging.NOTSET)
        self.records: list[logging.LogRecord] = []

    def emit(self, record: logging.LogRecord) -> None:
        self.records.append(record)


@contextmanager
def _quiet_logs() -> Iterator[_MemoryHandler]:
    """루트와 `QUIET_LOGGERS`의 처리기를 메모리 처리기 하나로 바꾸고, 끝나면 모두 되돌린다.

    루트에 처리기가 있으므로 `logging.lastResort`(stderr)도 쓰이지 않는다. SDK가 `ANTHROPIC_LOG`로
    루트에 달아 둔 `basicConfig` 처리기도 이 구간 동안 떨어진다. `warnings` 경고도 이 구간 동안
    무시하고, 끝나면 경고 필터를 되돌린다(`catch_warnings`).
    """
    memory = _MemoryHandler()
    root = logging.getLogger()
    named = [logging.getLogger(name) for name in QUIET_LOGGERS]
    saved = [(lg, list(lg.handlers), lg.propagate, lg.level) for lg in (root, *named)]
    try:
        with warnings.catch_warnings():
            warnings.simplefilter("ignore")
            root.handlers = [memory]
            for lg in named:
                lg.handlers = [memory]
                lg.propagate = False
            yield memory
    finally:
        for lg, handlers, propagate, level in saved:
            lg.handlers = handlers
            lg.propagate = propagate
            lg.setLevel(level)


# ---------------------------------------------------------------- 실행


class TransportConflictError(Exception):
    """모델에 모의 전송을 넣을 수 없다."""


def _blocked_sync_client() -> httpx2.Client:
    """동기 경로로는 요청을 보내지 않는 클라이언트(그래프는 비동기 클라이언트만 쓴다).

    SDK(`httpx2`)는 `ANTHROPIC_LOG`를 지운 뒤에 불러오도록 함수 안에서 import한다.
    """
    import httpx2

    class _AsyncOnlyTransport(httpx2.BaseTransport):
        def handle_request(self, request: httpx2.Request) -> httpx2.Response:
            raise RuntimeError("확인 스크립트는 비동기 클라이언트만 쓴다")

    return httpx2.Client(transport=_AsyncOnlyTransport())


class _ModelWrapper:
    """`wiring._build_real_agent_model` 대신 들어가 생성기 모델에만 집계 콜백(과 전송)을 붙인다."""

    def __init__(
        self,
        original: ModelBuilder,
        collector: UsageCollector,
        transport: httpx2.AsyncBaseTransport | None,
    ) -> None:
        self._original = original
        self._collector = collector
        self._transport = transport
        self.calls = 0
        self.clients: list[Any] = []

    def __call__(self, settings: Settings, setting_label: str = "AGENT=real") -> BaseChatModel:
        model = self._original(settings, setting_label)
        if setting_label != SETTING_LABEL:
            return model
        self.calls += 1
        update: dict[str, Any] = {"callbacks": [self._collector]}
        if self._transport is not None:
            update.update(self._clients(model))
        return model.model_copy(update=update)

    def _clients(self, model: BaseChatModel) -> dict[str, Any]:
        import anthropic

        conflicts = [name for name in TRANSPORT_CONFLICTS if getattr(model, name, None) is not None]
        conflicts += sorted(set(CACHED_CLIENTS).intersection(vars(model)))
        if conflicts:
            raise TransportConflictError(", ".join(conflicts))
        async_client = anthropic.DefaultAsyncHttpxClient(transport=self._transport)
        sync_client = _blocked_sync_client()
        self.clients += [async_client, sync_client]
        return {"http_async_client": async_client, "http_client": sync_client}

    def close(self) -> None:
        """넣은 HTTP 클라이언트를 닫는다."""
        import asyncio

        for client in self.clients:
            if hasattr(client, "aclose"):
                asyncio.run(client.aclose())
            else:
                client.close()


def _has_key(settings: Settings) -> bool:
    """`wiring._require_anthropic_key`와 같은 규칙: 앞뒤 공백을 지우고 비어 있지 않다."""
    key = settings.anthropic_api_key
    return key is not None and bool(key.get_secret_value().strip())


def _request(application: FastAPI) -> tuple[float, int, Any, Any]:
    """lifespan을 실행하고 다시 만들기 → 현재 카드 조회. (경과 시간, POST 상태, 두 본문)."""
    from fastapi.testclient import TestClient

    with TestClient(application) as client:
        started = time.perf_counter()
        posted = client.post(REGENERATE_PATH)
        elapsed = time.perf_counter() - started
        if posted.status_code != 201:
            return elapsed, posted.status_code, None, None
        current = client.get(CURRENT_PATH)
        return elapsed, posted.status_code, posted.json(), current.json()


def _run(transport: httpx2.AsyncBaseTransport | None) -> int:
    """P7 순서 (3)~(7). 키 없음은 2, 그 밖은 판정대로 0 또는 1."""
    from app import wiring
    from app.config import Settings

    settings = Settings(recommender="real")
    if not _has_key(settings):
        print(NO_KEY_MESSAGE, file=sys.stderr)
        return EXIT_NO_KEY

    from app.main import create_app  # 모듈 수준 앱이 여기서 만들어진다(감싸기 전)
    from app.recommender.agent_generator import AgentRecommendationGenerator

    collector = UsageCollector()
    wrapper = _ModelWrapper(wiring._build_real_agent_model, collector, transport)
    try:
        with patch.object(wiring, "_build_real_agent_model", wrapper):
            application = create_app(settings)
        state = application.state
        recommender = state.settings.recommender
        is_agent = isinstance(state.recommendation_generator, AgentRecommendationGenerator)
        reason = app_reason(recommender, is_agent, wrapper.calls)
        elapsed: float | None = None
        status: int | None = None
        if reason is None:
            elapsed, status, post_body, get_body = _request(application)
            observed = Observed(recommender, is_agent, wrapper.calls, status, post_body, get_body)
            reason = judge(observed)
    finally:
        wrapper.close()
    report = Report(settings.agent_model, settings.agent_effort, elapsed, collector, reason, status)
    print(render(report))
    return EXIT_OK if reason is None else EXIT_FAILED


def _build_parser() -> argparse.ArgumentParser:
    return argparse.ArgumentParser(
        prog="python -m scripts.check_real_generator",
        description=(
            "RECOMMENDER=real 앱으로 모의 환자 추천 카드를 한 번 다시 만들어 확인한다. "
            "실제 API를 쓴다."
        ),
    )


def main(
    argv: list[str] | None = None, *, transport: httpx2.AsyncBaseTransport | None = None
) -> int:
    """확인을 돌려 표를 출력하고 종료 코드를 돌려준다. `transport`는 테스트용 주입 지점이다.

    예외 문자열에는 키·요청 본문이 섞일 수 있어 traceback 대신 예외 종류 이름만 알린다.
    """
    _build_parser().parse_args(argv)
    # SDK import 시점의 `setup_logging()`이 루트에 stderr 처리기를 달지 못하게 한다.
    os.environ.pop("ANTHROPIC_LOG", None)
    with _quiet_logs(), tracing_context(enabled=False):
        try:
            return _run(transport)
        except KeyboardInterrupt:  # 사용자 중단: 고정 문구만 내고 체인된 예외는 출력하지 않는다
            print(INTERRUPTED_MESSAGE, file=sys.stderr)
            return EXIT_INTERRUPTED
        except Exception as err:  # 스크립트 경계: 종류만 알리고 실패로 끝낸다
            print(f"unexpected_error: {type(err).__name__}", file=sys.stderr)
            return EXIT_FAILED


if __name__ == "__main__":
    raise SystemExit(main())
