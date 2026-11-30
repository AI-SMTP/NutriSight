"""업로드 이미지 정규화 (스펙 3.4 2단계).

업로드 바이트를 확장자가 아니라 내용으로 검증하고, 방향을 적용한 뒤 메타데이터 없는 JPEG로
다시 인코딩한다. 허용 형식은 JPEG·PNG·WEBP다. HEIC·GIF·텍스트 등은 거부한다.
`Image.MAX_IMAGE_PIXELS`(Pillow 기본값)는 바꾸지 않고, 상한을 넘는 이미지는 경고 구간까지
오류로 바꿔 거부한다.

긴 변이 `STORED_MAX_SIDE`를 넘으면 비율을 유지해 줄여 저장한다. 그래서 저장한 사진은 Claude
어댑터 전처리의 크기 상한(`image_limits`) 안에 든다(#35).
"""

from __future__ import annotations

import io
import warnings

from PIL import Image, ImageOps

from app.intake.image_limits import ADAPTER_MAX_BYTES, STORED_MAX_SIDE

ALLOWED_FORMATS = ("JPEG", "PNG", "WEBP")
JPEG_QUALITY = 90

# 손상·미지원 바이트를 읽을 때 Pillow가 내는 예외들
_DECODE_ERRORS = (
    OSError,
    SyntaxError,
    ValueError,
    EOFError,
    Image.DecompressionBombError,
    Image.DecompressionBombWarning,
)


class InvalidImageError(Exception):
    """업로드 바이트가 허용 형식의 정상 이미지가 아니다 (HTTP 422)."""


def normalize_image(data: bytes, *, max_side: int = STORED_MAX_SIDE) -> bytes:
    """업로드 바이트를 검증하고 메타데이터 없는 RGB JPEG(품질 90) 바이트로 돌려준다.

    방향을 적용한 뒤 긴 변이 `max_side`(px)를 넘으면 비율을 유지해 줄인다. 손상·미지원 형식·
    픽셀 상한 초과, 또는 결과가 어댑터 파일 크기 상한을 넘으면 `InvalidImageError`를 던진다.
    입력은 바꾸지 않는다.
    """
    if max_side < 1:
        raise ValueError("max_side는 1 이상이어야 한다")
    with warnings.catch_warnings():
        warnings.simplefilter("error", Image.DecompressionBombWarning)
        try:
            _verify(data)
            encoded = _reencode(data, max_side)
        except _DECODE_ERRORS as err:
            raise InvalidImageError("이미지를 읽을 수 없습니다") from err
    if len(encoded) > ADAPTER_MAX_BYTES:
        raise InvalidImageError(f"정규화한 이미지 용량이 상한 {ADAPTER_MAX_BYTES}바이트를 넘습니다")
    return encoded


def _verify(data: bytes) -> None:
    """형식·픽셀 수를 확인하고 `verify()`로 파일 구조를 검사한다.

    허용 형식이 아니면 `Image.open(formats=...)`이 `UnidentifiedImageError`(`OSError`)를 던진다.
    `warnings.catch_warnings()`는 스레드 안전하지 않아 `to_thread`로 동시에 돌면 경고 필터가
    풀릴 수 있으므로, 경고 구간(상한 초과~2배)도 픽셀 수로 한 번 더 막는다.
    `verify()` 뒤 객체는 다시 쓸 수 없다.
    """
    with Image.open(io.BytesIO(data), formats=ALLOWED_FORMATS) as image:
        max_pixels = Image.MAX_IMAGE_PIXELS
        if max_pixels is not None and image.width * image.height > max_pixels:
            raise InvalidImageError(f"이미지 픽셀 수가 상한 {max_pixels}을 넘습니다")
        image.verify()


def _reencode(data: bytes, max_side: int) -> bytes:
    """다시 열어 픽셀을 모두 읽고, EXIF 방향을 적용해 JPEG로 인코딩한다.

    긴 변이 `max_side`(px)를 넘으면 방향 적용 뒤에 비율을 유지해 줄인다.

    방향 적용은 이 함수가 연 객체에 제자리로 해 복사본을 하나 줄인다. `convert()`가 원본
    `info`(JPEG 주석 등)를 복사하고 Pillow JPEG 저장은 `info["comment"]`를 다시 쓰므로,
    저장 전에 `info`를 비워 메타데이터가 남지 않게 한다.
    """
    with Image.open(io.BytesIO(data), formats=ALLOWED_FORMATS) as image:
        image.load()
        ImageOps.exif_transpose(image, in_place=True)
        rgb = image.convert("RGB")
    rgb.thumbnail((max_side, max_side), Image.Resampling.LANCZOS)
    rgb.info = {}
    buffer = io.BytesIO()
    rgb.save(buffer, format="JPEG", quality=JPEG_QUALITY)
    return buffer.getvalue()
