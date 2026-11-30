"""Claude 어댑터의 식판 사진 검증·축소. 입력 문제는 `EstimationInputError`로 던진다."""

from __future__ import annotations

import os
import stat
from dataclasses import dataclass
from io import BytesIO
from pathlib import Path

from PIL import Image, ImageOps

from .image_limits import ADAPTER_MAX_BYTES, ADAPTER_MAX_PIXELS, ADAPTER_MAX_SIDE
from .types import EstimationInputError

DEFAULT_JPEG_QUALITY = 85
ALLOWED_IMAGE_FORMATS = ("JPEG", "PNG")
# 상한 값은 업로드 정규화와 함께 `image_limits`에 둔다. 테스트가 이 모듈 이름으로 바꿔 쓴다.
MAX_IMAGE_BYTES = ADAPTER_MAX_BYTES
MAX_IMAGE_SIDE = ADAPTER_MAX_SIDE
MAX_IMAGE_PIXELS = ADAPTER_MAX_PIXELS


@dataclass(frozen=True)
class PreparedImage:
    """모델에 보낼 JPEG와 원본·축소 뒤 크기(가로, 세로 px)."""

    jpeg: bytes
    original_size: tuple[int, int]
    preprocessed_size: tuple[int, int]


def _read_image(path: Path, allowed_root: Path) -> bytes:
    """허용 디렉터리 안의 일반 파일만 크기 상한까지 읽는다. 여는 사이 바뀐 파일은 거부한다."""
    try:
        root = allowed_root.resolve(strict=True)
        if not root.is_dir():
            raise EstimationInputError("Allowed image root must be a directory")
        resolved = path.resolve(strict=True)
        if not resolved.is_relative_to(root):
            raise EstimationInputError("Tray photo must be inside the allowed image directory")
        info = resolved.stat()
        if not stat.S_ISREG(info.st_mode):
            raise EstimationInputError("Tray photo must be a regular file")
        if info.st_size > MAX_IMAGE_BYTES:
            raise EstimationInputError("Tray photo exceeds the original file size limit")
        with resolved.open("rb") as file:
            opened = os.fstat(file.fileno())
            if not stat.S_ISREG(opened.st_mode) or not os.path.samestat(info, opened):
                raise EstimationInputError("Tray photo changed while it was being opened")
            data = file.read(MAX_IMAGE_BYTES + 1)
        if len(data) > MAX_IMAGE_BYTES:
            raise EstimationInputError("Tray photo exceeds the original file size limit")
        return data
    except (OSError, RuntimeError) as error:
        raise EstimationInputError("Tray photo path could not be resolved or read") from error


def prepare_jpeg(
    path: Path,
    *,
    allowed_root: Path,
    max_side: int = 1536,
    jpeg_quality: int = DEFAULT_JPEG_QUALITY,
) -> PreparedImage:
    """식판 사진을 검증하고 긴 변 `max_side` 이하로 줄인 JPEG와 크기를 돌려준다.

    JPEG·PNG만 받고, 원본 크기·픽셀 상한을 디코딩 전에 검사한다. EXIF 회전을 반영하고
    투명 배경은 흰색으로 채운다. 입력 문제는 `EstimationInputError`로 던진다.
    """
    if max_side < 1:
        raise ValueError("max_side must be positive")
    if not 1 <= jpeg_quality <= 95:
        raise ValueError("jpeg_quality must be between 1 and 95")

    data = _read_image(path, allowed_root)
    try:
        with Image.open(BytesIO(data), formats=ALLOWED_IMAGE_FORMATS) as probe:
            width, height = original_size = probe.size
            if max(width, height) > MAX_IMAGE_SIDE or width * height > MAX_IMAGE_PIXELS:
                raise EstimationInputError(
                    "Tray photo exceeds the original image dimension or pixel limit"
                )
            probe.verify()
        with Image.open(BytesIO(data), formats=ALLOWED_IMAGE_FORMATS) as source:
            source.load()
            image = ImageOps.exif_transpose(source)
            if "A" in image.getbands() or "transparency" in image.info:
                rgba = image.convert("RGBA")
                rgb = Image.new("RGB", rgba.size, "white")
                rgb.paste(rgba, mask=rgba.getchannel("A"))
            else:
                rgb = image.convert("RGB")
    # 이 모듈의 픽셀 상한(`MAX_IMAGE_PIXELS`)을 먼저 검사하므로 Pillow 기본 상한의 경고
    # (`DecompressionBombWarning`) 구간에는 닿지 않는다. 오류만 입력 오류로 바꾼다.
    except Image.DecompressionBombError as error:
        raise EstimationInputError("Tray photo exceeds Pillow's image safety limit") from error
    except (OSError, EOFError, SyntaxError) as error:
        raise EstimationInputError("Could not decode a valid JPEG or PNG tray photo") from error

    rgb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    rgb.info.clear()
    with BytesIO() as output:
        rgb.save(output, format="JPEG", quality=jpeg_quality)
        return PreparedImage(output.getvalue(), original_size, rgb.size)
