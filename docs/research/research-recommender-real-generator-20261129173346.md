# 실제 추천 생성기(create_agent 구조화 출력) 백그라운드 단발 실행: Research Report
*Generated: 2026-11-29 | Sources: 9 | Adapters: [adapter-exa, adapter-firecrawl] | Failed: 없음*

## Executive Summary

LangChain `create_agent`는 `response_format`에 `ProviderStrategy`를 주면 공급자 네이티브 구조화 출력을 쓰고, 결과를 상태의 `structured_response`로 돌려준다 ([LangChain Docs: Structured output](https://docs.langchain.com/oss/python/langchain/structured-output)). `ToolStrategy`는 `tool_choice="any"`를 강제해 Anthropic thinking과 함께 쓰면 400으로 거부된다는 보고가 있어 ([GitHub #35539](https://github.com/langchain-ai/langchain/issues/35539)), 저장소가 이미 `ProviderStrategy`를 고른 판단과 일치한다. 그래프 단계 상한은 `GraphRecursionError`로 끝나며 ([LangGraph: GRAPH_RECURSION_LIMIT](https://docs.langchain.com/oss/python/langgraph/errors/GRAPH_RECURSION_LIMIT)), `ChatAnthropic`은 `default_request_timeout`을 지정하지 않으면 HTTP 타임아웃이 사실상 없어질 수 있다 ([GitHub #35597](https://github.com/langchain-ai/langchain/issues/35597)). 맥락을 프롬프트에 미리 넣으면 왕복이 줄지만 데이터와 지시가 섞이는 단점이 있다 ([Bitloops](https://bitloops.com/resources/context-engineering/prompt-injection-vs-tool-calling)).

## 1. create_agent 구조화 출력 전략

- `response_format`은 `ToolStrategy`, `ProviderStrategy`, 스키마 타입, `None` 중 하나다. 스키마 타입만 주면 Anthropic처럼 네이티브 구조화 출력을 지원하는 모델에서 `ProviderStrategy`가 자동 선택된다 ([LangChain Docs](https://docs.langchain.com/oss/python/langchain/structured-output)).
- 결과는 검증된 뒤 에이전트 상태의 `structured_response` 키에 담긴다 ([LangChain Docs](https://docs.langchain.com/oss/python/langchain/structured-output)).
- `ProviderStrategy(strict=...)`는 `langchain>=1.2`에서 생겼고, 문서상 일부 공급자(OpenAI·xAI 예시)에서 지원한다 ([LangChain Docs](https://docs.langchain.com/oss/python/langchain/structured-output)). Anthropic에서의 동작은 이번 조사로 확인하지 못했다(insufficient data found).
- `ToolStrategy` 경로는 `tool_choice="any"`를 하드코딩해, thinking이 켜진 Anthropic 모델에서 `Thinking may not be enabled when tool_choice forces tool use` 400이 난다는 보고가 있다 ([GitHub #35539](https://github.com/langchain-ai/langchain/issues/35539)). 저장소 `build_card_agent` 독스트링의 판단(스펙 1.1)과 같은 내용이다.

## 2. 구조화 출력 실패와 재시도

- `ToolStrategy`에는 `handle_errors`(기본 True)로 검증 오류를 모델에 되돌려 고치게 하는 경로가 있다. 다만 잘못된 구조화 출력 호출과 일반 도구 호출이 한 응답에 같이 오면 재시도 없이 루프가 끝나는 버그 보고가 있다 ([GitHub #40422](https://github.com/langchain-ai/langchain/issues/40422)). 단일 출처라 미검증으로 표시한다.
- 실패 시 `StructuredOutputValidationError`가 발생한다 ([LangChain Reference](https://reference.langchain.com/python/langchain/agents/structured_output/StructuredOutputValidationError)). 저장소는 이 예외를 `ModelErrorBoundary`가 `ModelCallError`로 감싼다고 문서화했다(코드 확인 사실, 웹 출처 아님).
- 추론: `ProviderStrategy` 경로에는 `handle_errors` 같은 자동 재시도가 문서에 보이지 않으므로, 생성기 쪽에서 실패를 한 번에 `GenerationError`로 바꾸고 재시도 여부를 직접 정하는 편이 단순하다.

## 3. 타임아웃·단계 상한

- 그래프가 정해진 단계 수 안에 끝나지 않으면 `GraphRecursionError`가 난다. 상한은 config의 `recursion_limit`으로 조정한다 ([LangGraph Docs](https://docs.langchain.com/oss/python/langgraph/errors/GRAPH_RECURSION_LIMIT); [LangGraph Reference](https://reference.langchain.com/python/langgraph/errors/GraphRecursionError)). 저장소는 `RECURSION_LIMIT = 20`을 그래프 config에 붙인다.
- `ChatAnthropic.default_request_timeout`의 기본값 `None`이 SDK에 그대로 넘어가 HTTP 타임아웃이 꺼지고 무한 대기가 생길 수 있다는 보고가 있다 ([GitHub #35597](https://github.com/langchain-ai/langchain/issues/35597); [LangChain Reference: default_request_timeout](https://reference.langchain.com/python/langchain-anthropic/chat_models/ChatAnthropic/default_request_timeout)). 저장소는 `timeout=settings.agent_turn_timeout_s`를 명시하므로 해당하지 않는다. 카드 생성 전용 모델을 따로 만들면 같은 방식으로 명시해야 한다.
- 이 값은 httpx 단계별 상한이며 요청 전체 상한이 아니다(저장소 `wiring.py` 주석). 따라서 바깥의 `asyncio.wait_for`(`recommendation_timeout_s`)가 실제 상한이다.

## 4. 맥락 주입 대 도구 조회

- 프롬프트 주입은 왕복이 없어 지연이 적고 단순하지만, 데이터와 지시가 한 메시지에 섞이고 토큰을 미리 다 낸다 ([Bitloops](https://bitloops.com/resources/context-engineering/prompt-injection-vs-tool-calling)).
- 도구 조회는 필요한 것만 가져오지만 호출마다 모델 왕복과 토큰이 늘어난다 ([DEV: The Hidden Cost of AI Agents](https://dev.to/gde/the-hidden-cost-of-ai-agents-tokens-tools-retries-and-latency-aj6)). 블로그 출처라 의견으로 본다.
- 접두부 캐싱 아래에서 맥락 추가·제거 비용을 다룬 연구가 있다 ([arXiv 2611.22238](https://arxiv.org/html/2611.22238)). 카드 그래프는 체크포인터가 없는 단발 호출이라 직접 관련은 작다(추론).

## Key Takeaways

- `ProviderStrategy` 선택은 유지한다. `ToolStrategy`는 thinking과 충돌한다.
- 생성기는 `ModelCallError`(구조화 출력 검증 실패 포함)·`GraphRecursionError`를 `GenerationError`로 바꿔야 생성 서비스가 failed 카드를 저장한다.
- 카드 생성용 `ChatAnthropic`을 만들면 `timeout`을 명시하고, 바깥 `asyncio.wait_for`를 실제 상한으로 둔다.
- 요약은 이미 생성기 인자로 받으므로 사용자 메시지에 넣어 왕복 한 번을 줄이는 선택지가 있다. 가이드라인 검색은 질의가 상황에 따라 달라 도구로 남기는 편이 맞다(추론).

## Sources

1. [Structured output - LangChain Docs](https://docs.langchain.com/oss/python/langchain/structured-output) — response_format 전략과 structured_response
2. [GitHub #35539](https://github.com/langchain-ai/langchain/issues/35539) — ToolStrategy의 tool_choice="any"가 Anthropic thinking과 충돌
3. [GitHub #40422](https://github.com/langchain-ai/langchain/issues/40422) — 구조화 출력 오류 + 일반 도구 호출 동시 발생 시 재시도 누락
4. [StructuredOutputValidationError - LangChain Reference](https://reference.langchain.com/python/langchain/agents/structured_output/StructuredOutputValidationError) — 검증 실패 예외
5. [GRAPH_RECURSION_LIMIT - LangGraph Docs](https://docs.langchain.com/oss/python/langgraph/errors/GRAPH_RECURSION_LIMIT) — 단계 상한 오류
6. [GraphRecursionError - LangGraph Reference](https://reference.langchain.com/python/langgraph/errors/GraphRecursionError) — 예외 정의
7. [GitHub #35597](https://github.com/langchain-ai/langchain/issues/35597) — ChatAnthropic 타임아웃 기본값 None 문제
8. [Prompt Injection vs Tool Calling - Bitloops](https://bitloops.com/resources/context-engineering/prompt-injection-vs-tool-calling) — 맥락 전달 방식 비교
9. [The Hidden Cost of AI Agents - DEV](https://dev.to/gde/the-hidden-cost-of-ai-agents-tokens-tools-retries-and-latency-aj6) — 도구 호출 비용

## Methodology

Searched 6 queries. Adapters used: adapter-exa, adapter-firecrawl. Adapters failed: 없음.
Sub-questions investigated: create_agent 구조화 출력 전략, 구조화 출력 실패 처리, 타임아웃·단계 상한, 맥락 주입 대 도구 조회. Sources analyzed: 7 (deep-read), 9 cited.
대상 버전: 저장소 고정 `langchain==1.5.2`, `langchain-anthropic==1.7.13`, `langgraph==1.2.24`.
