"""Evaluate the final Claude intake adapter using a local JSON request."""

import argparse
import asyncio
import json
from dataclasses import asdict
from pathlib import Path

from app.config import ConfigError, Settings
from app.intake.claude_estimator import ClaudeIntakeEstimator
from app.intake.types import EstimationError, EstimationRequest, SlotSpec
from app.wiring import build_claude_estimator


def build_estimator(settings: Settings, *, image_root: Path) -> ClaudeIntakeEstimator:
    """앱과 같은 생성 함수로 추정기를 만든다(모델·timeout·재시도 설정이 같다)."""
    return build_claude_estimator(settings, image_root=image_root)


async def run(request_path: Path, image_root: Path) -> None:
    settings = Settings()

    request_path = request_path.resolve()
    data = json.loads(request_path.read_text(encoding="utf-8-sig"))

    request = EstimationRequest(
        meal_order_id=data["meal_order_id"],
        baseline_image=request_path.parent / data["baseline_image"],
        post_image=request_path.parent / data["post_image"],
        slots=tuple(SlotSpec(**slot) for slot in data["slots"]),
    )

    estimator = build_estimator(settings, image_root=image_root)
    try:
        result = await estimator.estimate(request)
    finally:
        await estimator.aclose()

    print(json.dumps(asdict(result), ensure_ascii=False, indent=2))


def main() -> None:
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("request", type=Path)
    parser.add_argument("--image-root", type=Path, required=True)
    args = parser.parse_args()

    try:
        asyncio.run(run(args.request, args.image_root))
    except (OSError, ValueError, KeyError, TypeError, ConfigError, EstimationError) as error:
        parser.exit(1, f"Intake evaluation failed: {error}\n")


if __name__ == "__main__":
    main()
