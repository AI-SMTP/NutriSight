"""업로드 정규화와 Claude 어댑터 전처리의 이미지 상한 정합 테스트 (#35).

업로드가 받아들인 사진은 어댑터 전처리에서 크기 상한 때문에 거부되지 않아야 한다.
합성 단색 이미지만 쓰고, 큰 이미지는 PNG로 만들어 파일 크기를 작게 둔다.
"""

from __future__ import annotations

import io
from pathlib import Path

import pytest
from PIL import Image

from app.intake.image import normalize_image
from app.intake.image_limits import (
    ADAPTER_MAX_BYTES,
    ADAPTER_MAX_PIXELS,
    ADAPTER_MAX_SIDE,
    STORED_MAX_SIDE,
)
from app.intake.image_preprocessing import prepare_jpeg


def _png(size: tuple[int, int]) -> bytes:
    buffer = io.BytesIO()
    Image.new("RGB", size, color="red").save(buffer, format="PNG")
    return buffer.getvalue()


def _write(tmp_path: Path, data: bytes, name: str = "photo.img") -> Path:
    path = tmp_path / name
    path.write_bytes(data)
    return path


def test_stored_limit_fits_inside_adapter_limits() -> None:
    assert STORED_MAX_SIDE <= ADAPTER_MAX_SIDE
    assert STORED_MAX_SIDE * STORED_MAX_SIDE <= ADAPTER_MAX_PIXELS


@pytest.mark.parametrize(
    "size",
    [
        pytest.param((ADAPTER_MAX_SIDE + 1, 10), id="long-side-over-adapter-limit"),
        pytest.param((5000, 5000), id="pixels-over-adapter-limit"),
        pytest.param((8064, 6048), id="48mp-phone-photo"),
    ],
)
def test_upload_normalized_photo_passes_adapter_preprocessing(
    tmp_path: Path, size: tuple[int, int]
) -> None:
    stored = normalize_image(_png(size))

    prepared = prepare_jpeg(_write(tmp_path, stored), allowed_root=tmp_path)

    assert max(prepared.original_size) <= STORED_MAX_SIDE
    assert len(stored) <= ADAPTER_MAX_BYTES


@pytest.mark.parametrize(
    ("size", "accepted"),
    [
        pytest.param((ADAPTER_MAX_SIDE, 10), True, id="side-at-limit"),
        pytest.param((ADAPTER_MAX_SIDE + 1, 10), False, id="side-over-limit"),
        pytest.param((6000, 4000), True, id="pixels-at-limit"),
        pytest.param((6000, 4001), False, id="pixels-over-limit"),
    ],
)
def test_adapter_preprocessing_limit_boundaries(
    tmp_path: Path, size: tuple[int, int], accepted: bool
) -> None:
    path = _write(tmp_path, _png(size), "photo.png")

    if accepted:
        assert prepare_jpeg(path, allowed_root=tmp_path).original_size == size
    else:
        with pytest.raises(ValueError, match="dimension or pixel limit"):
            prepare_jpeg(path, allowed_root=tmp_path)
