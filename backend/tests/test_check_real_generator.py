"""실제 추천 생성기 수동 확인 스크립트(`scripts.check_real_generator`) 테스트 (계획 Story 5).

네트워크를 쓰지 않는다. 스크립트 `main`에 모의 Messages API(`MockAnthropic`) 전송을 넣어
`RECOMMENDER=real`을 고른 앱을 lifespan까지 시작하고 NS01 '다시 만들기'를 부른다. 앱 저장소는
`tmp_path`의 시드 DB, 시연일은 `DEMO_DATE` 환경 변수로 준다.

전체 실행은 `ANTHROPIC_LOG=debug`를 켠 상태를 재현한다. 테스트 프로세스에서는 SDK가 이미
import돼 `setup_logging()`이 다시 돌지 않으므로, 루트 로거에 stderr 처리기를 달고 SDK·HTTP·앱
로거 수준을 `DEBUG`로 올려 그 효과를 직접 만든다.
"""

from __future__ import annotations

import logging
import os
import subprocess
import sys
import warnings
from collections.abc import Callable, Iterator
from pathlib import Path
from typing import Any
from uuid import uuid4

import httpx2
import pytest
from fastapi import FastAPI
from langchain_core.messages import AIMessage
from langchain_core.outputs import ChatGeneration, LLMResult

import app.main
from app import wiring
from app.config import ConfigError, Settings
from app.recommender.agent.graph import CARD_SYSTEM_PROMPT
from app.recommender.agent.tools import SUMMARY_TOOL
from app.recommender.agent_generator import AgentRecommendationGenerator
from app.recommender.fake_generator import FakeRecommendationGenerator
from scripts import check_real_generator as cli
from tests.agent.card_replies import CARD_JSON, card_replies
from tests.agent.conftest import disable_tracing
from tests.agent.payloads import MOCK_ERROR_TEXT, USAGE, MockAnthropic, Reply, error_reply
from tests.conftest import install_app_db
from tests.storage.demo import DEMO

FAKE_KEY = "sk-test-not-real"
LOGGER_NAMES = ("app", "anthropic", "httpx", "httpx2", "httpcore", "httpcore2")
HEADER = (
    "구성",
    "모델",
    "effort",
    "경과 시간(초)",
    "입력/출력 토큰",
    "논리적 모델 호출 수",
    "결과",
)
# 출력 어디에도 나오면 안 되는 조각: 환자 ID, 앱 경로, Anthropic URL, 요청 본문, 응답 본문, 키.
FORBIDDEN = (
    "NS01",
    "/api/patients",
    "api.anthropic.com",
    "/v1/messages",
    CARD_SYSTEM_PROMPT.splitlines()[0],
    SUMMARY_TOOL,
    CARD_JSON["items"][0]["title"],
    FAKE_KEY,
)
FAILURE_FORBIDDEN = (*FORBIDDEN, MOCK_ERROR_TEXT, "ModelCallError", "BadRequestError")
LoggerState = tuple[tuple[logging.Handler, ...], bool, int]


@pytest.fixture(autouse=True)
def no_tracing(monkeypatch: pytest.MonkeyPatch) -> None:
    disable_tracing(monkeypatch)


@pytest.fixture
def seeded_env(
    monkeypatch: pytest.MonkeyPatch, isolated_var_dir: Path, seeded_db: Path
) -> pytest.MonkeyPatch:
    """시드 DB를 `VAR_DIR/app.db`로 놓고 시연일·가짜 키를 환경 변수로 준다."""
    install_app_db(isolated_var_dir, seeded_db)
    monkeypatch.setenv("DEMO_DATE", DEMO.isoformat())
    monkeypatch.setenv("ANTHROPIC_API_KEY", FAKE_KEY)
    return monkeypatch


@pytest.fixture
def debug_logging(
    monkeypatch: pytest.MonkeyPatch, capsys: pytest.CaptureFixture[str]
) -> Iterator[None]:
    """`ANTHROPIC_LOG=debug`의 효과(루트 stderr 처리기, 로거 수준 DEBUG)를 재현한다.

    끝나면 처리기·수준을 되돌린다.
    """
    monkeypatch.setenv("ANTHROPIC_LOG", "debug")
    root = logging.getLogger()
    handler = logging.StreamHandler(sys.stderr)  # capsys가 바꾼 stderr에 쓴다
    levels = {name: logging.getLogger(name).level for name in LOGGER_NAMES}
    root.addHandler(handler)
    for name in LOGGER_NAMES:
        logging.getLogger(name).setLevel(logging.DEBUG)
    yield
    root.removeHandler(handler)
    for name, level in levels.items():
        logging.getLogger(name).setLevel(level)


@pytest.fixture
def builder_calls(monkeypatch: pytest.MonkeyPatch) -> list[str]:
    """`wiring._build_real_agent_model`을 원래 함수로 넘기는 기록 함수로 바꾼다. 받은 라벨 목록."""
    original = wiring._build_real_agent_model
    labels: list[str] = []

    def spy(settings: Settings, setting_label: str = "AGENT=real") -> Any:
        labels.append(setting_label)
        return original(settings, setting_label)

    monkeypatch.setattr(wiring, "_build_real_agent_model", spy)
    return labels


@pytest.fixture
def created_apps(monkeypatch: pytest.MonkeyPatch) -> list[FastAPI]:
    """스크립트가 `app.main.create_app`으로 만든 앱을 모은다."""
    original = app.main.create_app
    apps: list[FastAPI] = []

    def capture(settings: Settings | None = None) -> FastAPI:
        made = original(settings)
        apps.append(made)
        return made

    monkeypatch.setattr(app.main, "create_app", capture)
    return apps


def logger_states() -> dict[str, LoggerState]:
    names = ("", *LOGGER_NAMES)
    return {
        name: (tuple(lg.handlers), lg.propagate, lg.level)
        for name, lg in ((n, logging.getLogger(n)) for n in names)
    }


def run_cli(replies: tuple[Reply, ...]) -> tuple[int, MockAnthropic]:
    mock = MockAnthropic(replies)
    code = cli.main([], transport=httpx2.MockTransport(mock.handle))
    return code, mock


def table_row(out: str) -> dict[str, str]:
    """마크다운 표의 헤더와 데이터 행 하나를 열 이름 → 값으로 돌려준다."""
    lines = [line for line in out.splitlines() if line.startswith("|")]
    assert len(lines) == 3, out
    header, _, row = ([cell.strip() for cell in line.strip("|").split("|")] for line in lines)
    assert tuple(header) == HEADER
    return dict(zip(header, row, strict=True))


def assert_absent(text: str, fragments: tuple[str, ...]) -> None:
    leaked = [fragment for fragment in fragments if fragment in text]
    assert not leaked, leaked


# ---------------------------------------------------------------- 집계 콜백


def _llm_end(usage: dict[str, int] | None) -> LLMResult:
    message = AIMessage("", usage_metadata=None if usage is None else {**usage, "total_tokens": 0})
    return LLMResult(generations=[[ChatGeneration(message=message)]])


def test_collector_counts_model_calls_and_sums_usage() -> None:
    collector = cli.UsageCollector()

    for _ in range(2):
        collector.on_chat_model_start({}, [[]], run_id=uuid4())
    collector.on_llm_end(_llm_end({"input_tokens": 10, "output_tokens": 5}), run_id=uuid4())
    collector.on_llm_end(_llm_end({"input_tokens": 7, "output_tokens": 3}), run_id=uuid4())
    collector.on_llm_end(_llm_end(None), run_id=uuid4())

    assert collector.calls == 2
    assert (collector.input_tokens, collector.output_tokens) == (17, 8)


def test_collector_treats_missing_usage_keys_as_zero() -> None:
    collector = cli.UsageCollector()
    message = AIMessage("")
    # `usage_metadata` 검증을 거치지 않고 키가 빠진 값을 넣는다(모델 복사는 검증하지 않는다).
    partial = message.model_copy(update={"usage_metadata": {"input_tokens": 4}})

    collector.on_llm_end(LLMResult(generations=[[ChatGeneration(message=partial)]]), run_id=uuid4())

    assert (collector.input_tokens, collector.output_tokens) == (4, 0)


def test_collector_raises_errors_and_runs_inline() -> None:
    assert cli.UsageCollector.raise_error is True
    assert cli.UsageCollector.run_inline is True


# ---------------------------------------------------------------- 판정 함수


def _observed(**overrides: object) -> cli.Observed:
    values: dict[str, Any] = {
        "recommender": "real",
        "generator_is_agent": True,
        "builder_calls": 1,
        "post_status": 201,
        "post_body": {"recommendation_id": "rec_1", "status": "active"},
        "get_body": {"recommendation_id": "rec_1", "status": "active"},
    }
    return cli.Observed(**{**values, **overrides})


@pytest.mark.parametrize(
    ("overrides", "expected"),
    [
        ({}, None),
        ({"post_body": {"recommendation_id": "rec_1", "status": "failed"}}, "generation_failed"),
        ({"get_body": {"recommendation_id": "rec_2", "status": "active"}}, "card_mismatch"),
        ({"get_body": {"recommendation_id": "rec_1", "status": "failed"}}, "card_mismatch"),
        ({"get_body": None}, "card_mismatch"),
        (
            {"post_body": {"recommendation_id": "rec_1", "status": "superseded"}},
            "unexpected_status",
        ),
        ({"post_body": {"recommendation_id": "rec_1"}}, "unexpected_status"),
        ({"post_status": 500, "post_body": None, "get_body": None}, "unexpected_status"),
        ({"recommender": "fake"}, "not_real"),
        ({"generator_is_agent": False}, "not_real"),
        ({"builder_calls": 0}, "not_real"),
        ({"builder_calls": 2}, "not_real"),
    ],
)
def test_judge_returns_reason_for_each_condition(
    overrides: dict[str, object], expected: str | None
) -> None:
    assert cli.judge(_observed(**overrides)) == expected


# ---------------------------------------------------------------- 전체 실행


def test_success_run_passes_through_real_registration(
    seeded_env: pytest.MonkeyPatch,
    debug_logging: None,
    builder_calls: list[str],
    created_apps: list[FastAPI],
    capsys: pytest.CaptureFixture[str],
) -> None:
    before = logger_states()

    code, mock = run_cli(card_replies())

    after = logger_states()
    out, err = capsys.readouterr()
    assert code == 0, (out, err)
    # 앱이 등록부의 `real`을 골랐고, 감싼 모델 빌더가 그 생성 함수에서 한 번 불렸다.
    assert len(created_apps) == 1
    state = created_apps[0].state
    assert state.settings.recommender == "real"
    assert isinstance(state.recommendation_generator, AgentRecommendationGenerator)
    assert builder_calls == ["RECOMMENDER=real"]
    assert any(
        isinstance(cb, cli.UsageCollector) for cb in state.recommendation_generator.model.callbacks
    )
    row = table_row(out)
    assert row["구성"] == "RECOMMENDER=real"
    assert row["결과"] == "통과"
    assert row["논리적 모델 호출 수"] == "2"
    assert row["입력/출력 토큰"] == f"{2 * USAGE['input_tokens']}/{2 * USAGE['output_tokens']}"
    assert row["모델"] == state.settings.agent_model
    assert row["effort"] == state.settings.agent_effort
    assert float(row["경과 시간(초)"]) >= 0
    assert "HTTP 요청 수" in out
    assert len(mock.raw) == 2
    assert_absent(out + err, FORBIDDEN)
    assert after == before


def test_failure_run_reports_generation_failed_without_details(
    seeded_env: pytest.MonkeyPatch,
    debug_logging: None,
    capsys: pytest.CaptureFixture[str],
) -> None:
    before = logger_states()

    code, mock = run_cli((error_reply(400),))

    after = logger_states()
    out, err = capsys.readouterr()
    assert code == 1, (out, err)
    assert table_row(out)["결과"] == "실패(generation_failed)"
    assert len(mock.raw) == 1
    assert_absent(out + err, FAILURE_FORBIDDEN)
    assert after == before


def test_not_real_generator_fails_without_model_requests(
    seeded_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    fake = FakeRecommendationGenerator()
    seeded_env.setitem(wiring.RECOMMENDATION_GENERATORS, "real", lambda *_args: fake)

    code, mock = run_cli(card_replies())

    out, err = capsys.readouterr()
    assert code == 1, (out, err)
    assert table_row(out)["결과"] == "실패(not_real)"
    assert mock.raw == []


def test_invalid_settings_reports_unexpected_error_kind_only(
    seeded_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    seeded_env.setenv("RECOMMENDATION_TIMEOUT_S", "not-a-number")

    code, mock = run_cli(card_replies())

    out, err = capsys.readouterr()
    assert code == 1
    assert out == ""
    assert "unexpected_error" in err
    assert "ValidationError" in err
    assert "Traceback" not in err
    assert mock.raw == []


def test_request_error_reports_kind_only_and_restores_loggers(
    seeded_env: pytest.MonkeyPatch,
    debug_logging: None,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def explode(_application: object) -> None:
        raise RuntimeError(f"NS01 {FAKE_KEY} /api/patients")

    seeded_env.setattr(cli, "_request", explode)
    before = logger_states()

    code, _mock = run_cli(card_replies())

    after = logger_states()
    out, err = capsys.readouterr()
    assert code == 1
    assert err == "unexpected_error: RuntimeError\n"
    assert_absent(out + err, FORBIDDEN)
    assert after == before


def test_config_error_in_app_creation_reports_kind_only(
    seeded_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    seeded_env.setenv("INTAKE_ADAPTER", "not-registered")

    code, mock = run_cli(card_replies())

    out, err = capsys.readouterr()
    assert code == 1
    assert out == ""
    assert err == "unexpected_error: ConfigError\n"
    assert "Traceback" not in err
    assert mock.raw == []


def test_keyboard_interrupt_exits_130_with_fixed_message(
    seeded_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def interrupt(_application: object) -> None:
        try:
            raise RuntimeError(f"NS01 {FAKE_KEY}")
        except RuntimeError as err:
            raise KeyboardInterrupt from err

    seeded_env.setattr(cli, "_request", interrupt)

    code, _mock = run_cli(card_replies())

    out, err = capsys.readouterr()
    assert code == 130
    assert out == ""
    assert err == "interrupted\n"


def test_warnings_are_silenced_during_run_and_filters_restored(
    seeded_env: pytest.MonkeyPatch,
    capsys: pytest.CaptureFixture[str],
) -> None:
    def warn(_application: object) -> None:
        warnings.warn(f"NS01 {FAKE_KEY}", UserWarning, stacklevel=1)
        raise RuntimeError("stop")

    seeded_env.setattr(cli, "_request", warn)
    filters_before = list(warnings.filters)

    with warnings.catch_warnings(record=True) as caught:
        warnings.simplefilter("always")
        code, _mock = run_cli(card_replies())
        always_after = list(warnings.filters)

    out, err = capsys.readouterr()
    assert code == 1
    assert caught == []
    assert always_after[0][0] == "always"  # 구간이 끝나면 호출자의 필터로 돌아온다
    assert list(warnings.filters) == filters_before
    assert_absent(out + err, FORBIDDEN)


# ---------------------------------------------------------------- 키 판정 규칙


@pytest.mark.parametrize("key", [None, "", "   ", "sk-test-not-real"])
def test_has_key_matches_wiring_require_rule(key: str | None) -> None:
    settings = Settings(_env_file=None, anthropic_api_key=key)  # pyright: ignore[reportCallIssue]
    try:
        wiring._require_anthropic_key(settings, "RECOMMENDER=real")
    except ConfigError:
        required = False
    else:
        required = True

    assert cli._has_key(settings) is required


# ---------------------------------------------------------------- 키 없음


@pytest.fixture
def run_script(tmp_path: Path) -> Callable[[dict[str, str]], subprocess.CompletedProcess[str]]:
    """dotenv를 끈 깨끗한 하위 프로세스에서 스크립트를 `__main__`으로 실행한다."""
    code = (
        "from app.config import Settings\n"
        "Settings.model_config['env_file'] = None\n"
        "import runpy\n"
        "runpy.run_module('scripts.check_real_generator', run_name='__main__')\n"
    )

    def _run(env: dict[str, str]) -> subprocess.CompletedProcess[str]:
        return subprocess.run(
            [sys.executable, "-c", code],
            cwd=Path(wiring.__file__).resolve().parents[1],
            env=env,
            capture_output=True,
            text=True,
            check=False,
        )

    return _run


@pytest.mark.parametrize("key", [None, "   "], ids=["unset", "blank"])
def test_missing_key_exits_2_before_app_import(
    run_script: Callable[[dict[str, str]], subprocess.CompletedProcess[str]],
    tmp_path: Path,
    key: str | None,
) -> None:
    env = {**os.environ, "RECOMMENDER": "real", "VAR_DIR": str(tmp_path / "var")}
    env.pop("ANTHROPIC_API_KEY", None)
    if key is not None:
        env["ANTHROPIC_API_KEY"] = key

    result = run_script(env)

    assert result.returncode == 2, result.stderr
    assert "missing_api_key" in result.stderr
    assert "Traceback" not in result.stderr
    assert result.stdout == ""
    assert not (tmp_path / "var").exists()
