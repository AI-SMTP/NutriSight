"""업로드 파트 읽기 (스펙 3.4 1단계).

`file` 파트를 64 KiB 단위로 읽으며 누적 크기가 상한을 넘으면 그 자리에서 멈춘다. 라우터는
`UploadTooLargeError`를 413, `EmptyUploadError`를 422로 바꾼다.
"""

from __future__ import annotations

from fastapi import UploadFile

READ_CHUNK_BYTES = 64 * 1024


class UploadTooLargeError(Exception):
    """업로드 크기가 `UPLOAD_MAX_BYTES`를 넘는다 (HTTP 413)."""


class EmptyUploadError(Exception):
    """업로드 파일이 비었다 (HTTP 422)."""


async def read_upload_bytes(upload: UploadFile, *, max_bytes: int) -> bytes:
    """업로드 바이트를 모두 읽는다. 상한 초과·빈 파일이면 예외를 던진다."""
    chunks: list[bytes] = []
    total_bytes = 0
    while chunk := await upload.read(READ_CHUNK_BYTES):
        total_bytes += len(chunk)
        if total_bytes > max_bytes:
            raise UploadTooLargeError(f"업로드 크기가 상한 {max_bytes}바이트를 넘습니다")
        chunks.append(chunk)
    if total_bytes == 0:
        raise EmptyUploadError("업로드 파일이 비었습니다")
    return b"".join(chunks)
