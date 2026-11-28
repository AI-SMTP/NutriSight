"""업로드 바이트 읽기 `read_upload_bytes` 테스트 (스펙 3.4 1단계, G9)."""

from __future__ import annotations

import io

import pytest
from fastapi import UploadFile

from app.api.uploads import EmptyUploadError, UploadTooLargeError, read_upload_bytes

# 64 KiB 읽기 단위보다 큰 상한으로 여러 번 나눠 읽는 경로를 함께 검증한다
MAX_BYTES = 200_000


def _upload(data: bytes) -> UploadFile:
    return UploadFile(file=io.BytesIO(data), filename="tray.jpg")


async def test_read_upload_bytes_returns_all_bytes_at_exact_limit() -> None:
    data = bytes(range(256)) * (MAX_BYTES // 256) + b"\x07" * (MAX_BYTES % 256)
    assert len(data) == MAX_BYTES

    result = await read_upload_bytes(_upload(data), max_bytes=MAX_BYTES)

    assert result == data


async def test_read_upload_bytes_returns_small_file() -> None:
    result = await read_upload_bytes(_upload(b"abc"), max_bytes=MAX_BYTES)

    assert result == b"abc"


async def test_read_upload_bytes_rejects_one_byte_over_limit() -> None:
    with pytest.raises(UploadTooLargeError):
        await read_upload_bytes(_upload(b"\x00" * (MAX_BYTES + 1)), max_bytes=MAX_BYTES)


async def test_read_upload_bytes_stops_reading_once_limit_exceeded() -> None:
    upload = _upload(b"\x00" * (MAX_BYTES * 10))

    with pytest.raises(UploadTooLargeError):
        await read_upload_bytes(upload, max_bytes=MAX_BYTES)

    # 상한을 넘긴 읽기 단위에서 멈추고 나머지는 읽지 않는다
    assert upload.file.tell() < MAX_BYTES * 2


async def test_read_upload_bytes_rejects_empty_file() -> None:
    with pytest.raises(EmptyUploadError):
        await read_upload_bytes(_upload(b""), max_bytes=MAX_BYTES)
