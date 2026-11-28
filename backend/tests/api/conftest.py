"""API 테스트 공통 fixture.

모듈마다 시드 DB(D=2026-12-05)를 새 `VAR_DIR/app.db`로 복사하고 `DEMO_DATE`를 시연일로 고정한
앱을 한 번만 시작한다(같은 앱 인스턴스는 두 번 시작할 수 없다). 테스트가 넣는 행은
`scratch`로 넣어 테스트가 끝나면 지운다.
"""

from __future__ import annotations

from collections.abc import Callable, Iterator
from concurrent.futures import ThreadPoolExecutor
from pathlib import Path
from typing import Any

import pytest
from fastapi.testclient import TestClient

from app.config import Settings, storage_paths
from app.main import create_app
from tests.api.scratch import ScratchRows
from tests.conftest import install_app_db
from tests.storage.demo import DEMO


def make_api_settings(root: Path, seeded_db: Path, **overrides: object) -> Settings:
    """`root/var/app.db`에 시드 DB를 복사하고 그 `VAR_DIR`·시연일을 쓰는 설정을 만든다."""
    var_dir = root / "var"
    install_app_db(var_dir, seeded_db)
    return Settings(_env_file=None, var_dir=var_dir, demo_date=DEMO.isoformat(), **overrides)


@pytest.fixture(scope="module")
def api_settings(tmp_path_factory: pytest.TempPathFactory, seeded_db: Path) -> Settings:
    """모듈 하나가 함께 쓰는 앱 설정."""
    return make_api_settings(tmp_path_factory.mktemp("api"), seeded_db)


@pytest.fixture(scope="module")
def api_db(api_settings: Settings) -> Path:
    """모듈 앱이 쓰는 `app.db` 경로."""
    return storage_paths(api_settings).app_db


@pytest.fixture(scope="module")
def client(api_settings: Settings) -> Iterator[TestClient]:
    """lifespan을 실행한(시작된) 모듈 앱 클라이언트."""
    with TestClient(create_app(api_settings)) as test_client:
        yield test_client


@pytest.fixture
def scratch(api_db: Path) -> Iterator[ScratchRows]:
    """테스트 동안만 남는 행 넣기 도우미."""
    rows = ScratchRows(api_db)
    yield rows
    rows.cleanup()


@pytest.fixture
def write_settings(tmp_path: Path, seeded_db: Path) -> Settings:
    """테스트 하나만 쓰는 앱 설정. DB를 바꾸는 테스트(쓰기 API)가 쓴다."""
    return make_api_settings(tmp_path / "write", seeded_db)


@pytest.fixture
def write_client(write_settings: Settings) -> Iterator[TestClient]:
    """테스트마다 새로 시작하는 앱 클라이언트. 테스트끼리·모듈 앱과 DB를 나누지 않는다.

    서버 예외를 500 응답으로 받아야 하면 `lenient_client`를 쓴다.
    """
    with TestClient(create_app(write_settings)) as test_client:
        yield test_client


@pytest.fixture
def lenient_client(write_settings: Settings) -> Iterator[TestClient]:
    """서버 예외를 500 응답으로 돌려주는 테스트 하나용 앱 클라이언트(카드 없음)."""
    with TestClient(create_app(write_settings), raise_server_exceptions=False) as test_client:
        yield test_client


@pytest.fixture
def pool() -> Iterator[ThreadPoolExecutor]:
    """클라이언트 호출을 보낼 스레드들."""
    executor = ThreadPoolExecutor(max_workers=2)
    yield executor
    executor.shutdown(wait=True)


# 사진 쓰기 API 통합 테스트 -------------------------------------------------------


@pytest.fixture
def pipeline_db(monkeypatch: pytest.MonkeyPatch, isolated_var_dir: Path, seeded_db: Path) -> Path:
    """시연일·Fake 추정기 지연 0을 환경 변수로 고정하고 시드 DB를 `VAR_DIR/app.db`로 복사한다.

    앱 설정은 환경 변수로 읽으므로 테스트는 `Settings()`(또는 덮어쓸 필드만 넘긴 설정)로 앱을
    만든다. 같은 `VAR_DIR`로 앱을 다시 만들면 재시작이 된다.
    """
    monkeypatch.setenv("DEMO_DATE", DEMO.isoformat())
    monkeypatch.setenv("FAKE_INTAKE_DELAY_S", "0")
    return install_app_db(isolated_var_dir, seeded_db)


@pytest.fixture
def register(monkeypatch: pytest.MonkeyPatch) -> Callable[[dict[str, Any], str, object], None]:
    """`wiring` 등록부에 테스트용 구현을 이름으로 넣는다(테스트 끝에 자동 복원)."""

    def _register(registry: dict[str, Any], name: str, instance: object) -> None:
        monkeypatch.setitem(registry, name, lambda settings: instance)

    return _register
