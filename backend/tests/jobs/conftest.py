"""사진 처리 단계 테스트 fixture. 시드 DB 복사본 `service_db`를 쓴다."""

from __future__ import annotations

import shutil
from collections.abc import AsyncIterator
from pathlib import Path

import pytest

from tests.jobs.support import PipelineEnvs


@pytest.fixture
def service_db(tmp_path: Path, seeded_db: Path) -> Path:
    """테스트마다 새로 복사한 시드 DB 경로."""
    path = tmp_path / "seeded.db"
    shutil.copyfile(seeded_db, path)
    return path


@pytest.fixture
async def envs(service_db: Path, isolated_var_dir: Path) -> AsyncIterator[PipelineEnvs]:
    """`PipelineEnv` 공장. 테스트가 끝나면 만든 런타임을 모두 정리한다."""
    factory = PipelineEnvs(service_db, isolated_var_dir)
    try:
        yield factory
    finally:
        await factory.close_all()
