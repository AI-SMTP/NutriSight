"""업로드 이미지 정규화 `normalize_image` 테스트 (스펙 3.4 2단계, G9).

테스트 이미지는 모두 Pillow로 만든 작은 합성 이미지다. 저장소에 사진 파일을 두지 않는다.
"""

from __future__ import annotations

import io

import pytest
from PIL import Image

from app.intake import image as image_module
from app.intake.image import InvalidImageError, normalize_image
from app.intake.image_limits import STORED_MAX_SIDE

EXIF_ORIENTATION_TAG = 0x0112


def _encode(
    fmt: str, size: tuple[int, int] = (8, 4), *, mode: str = "RGB", **params: object
) -> bytes:
    """단색 합성 이미지를 `fmt` 형식 바이트로 만든다."""
    buffer = io.BytesIO()
    Image.new(mode, size, color="red" if mode == "RGB" else None).save(buffer, format=fmt, **params)
    return buffer.getvalue()


def _jpeg_with_orientation(orientation: int, size: tuple[int, int]) -> bytes:
    """EXIF 방향 태그가 붙은 JPEG 바이트를 만든다."""
    exif = Image.Exif()
    exif[EXIF_ORIENTATION_TAG] = orientation
    return _encode("JPEG", size, exif=exif.tobytes())


def _open(data: bytes) -> Image.Image:
    return Image.open(io.BytesIO(data))


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(_encode("JPEG"), id="jpeg"),
        pytest.param(_encode("PNG"), id="png"),
        pytest.param(_encode("PNG", mode="RGBA"), id="png-rgba"),
        pytest.param(_encode("WEBP"), id="webp"),
        pytest.param(_jpeg_with_orientation(1, (8, 4)), id="jpeg-with-exif"),
    ],
)
def test_normalize_image_reencodes_allowed_formats_as_jpeg_without_exif(data: bytes) -> None:
    result = normalize_image(data)

    image = _open(result)
    assert image.format == "JPEG"
    assert image.mode == "RGB"
    assert image.size == (8, 4)
    assert len(image.getexif()) == 0
    assert "exif" not in image.info


def test_normalize_image_applies_exif_orientation() -> None:
    # 방향 6(시계 방향 90도 회전 필요): 저장 8x4 → 표시 4x8
    data = _jpeg_with_orientation(6, (8, 4))

    image = _open(normalize_image(data))

    assert image.size == (4, 8)
    assert len(image.getexif()) == 0


def test_normalize_image_drops_jpeg_comment_and_icc_profile() -> None:
    # Pillow JPEG 저장은 원본 info의 comment를 다시 쓰므로 메타데이터 제거를 따로 확인한다
    icc_profile = b"\x00" * 128
    data = _encode("JPEG", comment=b"patient-name", icc_profile=icc_profile)

    image = _open(normalize_image(data))

    assert "comment" not in image.info
    assert "icc_profile" not in image.info


def test_normalize_image_does_not_mutate_input() -> None:
    data = _encode("PNG")
    original = bytes(data)

    normalize_image(data)

    assert data == original


# HEIC 컨테이너(ISO BMFF `ftyp` 상자, 브랜드 heic)를 흉내 낸 바이트
_HEIC_LIKE = b"\x00\x00\x00\x18ftypheic\x00\x00\x00\x00mif1heic" + b"\x00" * 64


@pytest.mark.parametrize(
    "data",
    [
        pytest.param(_encode("JPEG")[:40], id="truncated-jpeg-header"),
        pytest.param(_encode("JPEG", (64, 64))[:-200], id="truncated-jpeg-body"),
        pytest.param(_encode("GIF", mode="P"), id="gif"),
        pytest.param(b"hello, this is not an image\n", id="text"),
        pytest.param(_HEIC_LIKE, id="heic-like"),
        pytest.param(b"", id="empty"),
    ],
)
def test_normalize_image_rejects_invalid_or_unsupported_bytes(data: bytes) -> None:
    with pytest.raises(InvalidImageError):
        normalize_image(data)


@pytest.mark.parametrize(
    "size",
    [
        # MAX_IMAGE_PIXELS=100: 144픽셀은 경고(DecompressionBombWarning) 구간, 400픽셀은 오류 구간
        pytest.param((12, 12), id="bomb-warning"),
        pytest.param((20, 20), id="bomb-error"),
    ],
)
def test_normalize_image_rejects_images_over_pixel_limit(
    monkeypatch: pytest.MonkeyPatch, size: tuple[int, int]
) -> None:
    data = _encode("PNG", size)
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100)

    with pytest.raises(InvalidImageError):
        normalize_image(data)


def test_normalize_image_accepts_image_at_pixel_limit(monkeypatch: pytest.MonkeyPatch) -> None:
    data = _encode("PNG", (10, 10))
    monkeypatch.setattr(Image, "MAX_IMAGE_PIXELS", 100)

    assert _open(normalize_image(data)).size == (10, 10)


# 저장 크기 상한 (#35) ------------------------------------------------------------


@pytest.mark.parametrize(
    ("size", "expected"),
    [
        pytest.param((16, 9), (16, 9), id="at-limit-landscape"),
        pytest.param((9, 16), (9, 16), id="at-limit-portrait"),
        pytest.param((17, 9), (16, 8), id="over-limit-landscape"),
        pytest.param((32, 24), (16, 12), id="over-limit-keeps-aspect"),
        pytest.param((10, 40), (4, 16), id="over-limit-portrait"),
    ],
)
def test_normalize_image_shrinks_long_side_to_max_side(
    size: tuple[int, int], expected: tuple[int, int]
) -> None:
    result = normalize_image(_encode("PNG", size), max_side=16)

    assert _open(result).size == expected


def test_normalize_image_shrinks_after_exif_orientation() -> None:
    # 방향 6: 저장 40x10 → 표시 10x40 → 긴 변 16으로 축소하면 4x16
    result = normalize_image(_jpeg_with_orientation(6, (40, 10)), max_side=16)

    assert _open(result).size == (4, 16)


def test_normalize_image_default_max_side_is_stored_limit() -> None:
    data = _encode("PNG", (STORED_MAX_SIDE + 1, 10))

    assert _open(normalize_image(data)).size[0] == STORED_MAX_SIDE


def test_normalize_image_rejects_output_over_adapter_byte_limit(
    monkeypatch: pytest.MonkeyPatch,
) -> None:
    monkeypatch.setattr(image_module, "ADAPTER_MAX_BYTES", 10)

    with pytest.raises(InvalidImageError, match="용량"):
        normalize_image(_encode("PNG", (8, 4)))


def test_normalize_image_rejects_non_positive_max_side() -> None:
    with pytest.raises(ValueError, match="max_side"):
        normalize_image(_encode("PNG"), max_side=0)
