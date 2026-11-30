# 에이전트 대화(T5) 기술 위험: 리서치 보고서
*작성: 2026-11-29 | 본문을 읽은 출처 12건 | 어댑터: adapter-exa, adapter-firecrawl | 실패: 없음(일부 질의는 한쪽 어댑터가 결과 0건) | 로컬 실험 4건(네트워크 호출 없음)*

## Executive Summary
Claude Opus 5.5와 Sonnet 5.5는 강제 도구 호출(`tool_choice` `any`/`tool`)을 400으로 거부한다. `create_agent`의 `ToolStrategy`는 `tool_choice="any"`를 보내므로 쓸 수 없고, `ProviderStrategy`(또는 스키마 타입 자동 선택)는 `output_config.format`으로 나가 강제 호출이 없다. 이 프로젝트가 쓸 버전(langchain 1.5.2, langchain-anthropic 1.7.13)으로 요청 페이로드를 확인해 같은 결과를 얻었다. Opus 5.5의 thinking 블록은 그 앞의 `system`·`tools`·모든 메시지에 묶여 있어, 대화는 덧붙이기만 해야 한다. 스트리밍과 SQLite 체크포인터를 거쳐도 thinking 서명은 다음 요청에 그대로 되돌아갔다(모의 응답 기준). 가장 큰 실무 위험은 중단이다. 도구 실행 중 취소나 도구 예외가 나면 체크포인트에 결과 없는 `tool_use`가 남고, 다음 질문이 그 뒤에 붙어 API가 거부하는 대화 모양이 된다.

## 1. 구조화 출력과 강제 도구 호출
- Opus 5.5는 `tool_choice`가 `{"type":"any"}`나 `{"type":"tool"}`이면 400을 돌려준다. `auto`·`none`만 지원하고, 스키마에 맞는 JSON은 strict tool use나 structured outputs를 쓰라고 안내한다 ([What's new in Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5)). Sonnet 5.5도 adaptive thinking에서 강제 호출이 400이다 ([Thinking in tool and multi-turn workflows](https://platform.claude.com/docs/en/build-with-claude/thinking-tool-workflows)).
- `create_agent`의 `response_format`은 `ToolStrategy`, `ProviderStrategy`, 스키마 타입(모델 프로필로 자동 선택)을 받는다. 결과는 `structured_response`에 담긴다 ([LangChain Structured output](https://docs.langchain.com/oss/python/langchain/structured-output)).
- `ToolStrategy`는 `bind_tools(..., tool_choice="any")`로 이어져 Opus 5.5에서 400이 난다. 2026-09-23 등록된 이슈이고 조회 시점에 열려 있었다 ([langchain #40777](https://github.com/langchain-ai/langchain/issues/40777)). 같은 원인의 이전 이슈도 있다 ([langchain #35539](https://github.com/langchain-ai/langchain/issues/35539)).
- **로컬 실험(모의 전송)**: 두 모델 모두 프로필의 `structured_output`이 `True`였다.

| `response_format` | `tool_choice` | `output_config.format` | 결과 |
| --- | --- | --- | --- |
| 스키마 타입 | 없음 | `json_schema` | `structured_response` 채워짐 |
| `ProviderStrategy(Card)` | 없음 | `json_schema` | `structured_response` 채워짐 |
| `ToolStrategy(Card)` | `{"type":"any"}` | 없음 | 실제 API라면 400 |
| `None` | 없음 | 없음 | 구조화 출력 없음 |

- 모의 응답이므로 실제 모델이 도구 호출과 구조화 출력을 함께 쓸 때 스키마를 지키는지는 확인하지 못했다.

## 2. thinking 블록과 여러 턴 대화
- Opus 5.5는 thinking을 끌 수 없다. `disabled`와 `enabled`+`budget_tokens`는 400이다. 기본 effort는 `medium`이고 thinking 본문은 기본 표시 설정에서 빈 문자열로 온다 ([What's new in Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5)).
- thinking 블록은 그 앞의 `system`, `tools`, 모든 이전 메시지와 모델에 묶인다. 하나라도 바뀌면 접두부 검사에 실패하고 400이 날 수 있다. 대화에는 덧붙이기만 하라고 안내한다 ([Preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking)).
- 도구 결과를 돌려줄 때 어시스턴트 메시지를 받은 그대로 되돌려야 한다 ([Thinking in tool and multi-turn workflows](https://platform.claude.com/docs/en/build-with-claude/thinking-tool-workflows)).
- langchain-anthropic 1.5.3에서, 스트리밍 중 본문이 빈 thinking 블록의 `thinking` 키가 빠져 다음 요청이 거부되던 문제가 고쳐졌다고 한다. 2차 자료 하나뿐이라 교차 확인은 못 했다 ([remio](https://www.remio.ai/post/anthropic-github-fixes-two-hidden-failures-in-langchain-1-5-3)).
- **로컬 실험**: 스트리밍 + `AsyncSqliteSaver`로 도구 호출이 있는 2턴을 돌렸다. 요청마다 에이전트와 도구를 새로 만들어도 네 요청의 `tools`가 같았고, 앞 요청의 `messages`가 뒤 요청의 접두부였으며, thinking 블록은 `thinking: ""`과 서명을 그대로 지녔다.
- 추론: 시연일·환자 요약·현재 카드처럼 바뀌는 값을 system 프롬프트나 도구 설명에 넣으면 다음 턴에서 접두부가 깨진다. 스레드 안에서 고정인 값만 넣고, 바뀌는 값은 도구 결과로 준다.

## 3. 체크포인터와 중단
- `AsyncSqliteSaver`는 `aiosqlite` 연결 하나를 쓰고, 연결을 닫지 않으면 프로세스가 끝나지 않을 수 있다. 쓰기 성능 때문에 운영용으로는 권하지 않는다 ([AsyncSqliteSaver](https://reference.langchain.com/python/langgraph.checkpoint.sqlite/aio/AsyncSqliteSaver)).
- FastAPI에서 클라이언트가 끊기면 핸들러 구조에 따라 실행이 멈추거나 끝까지 간다. 멈춘 뒤 같은 스레드에 다시 보내면 부수 효과가 있는 단계가 두 번 실행된 측정 사례가 있다 ([Ranjan Kumar](https://ranjankumar.in/fastapi-langgraph-client-disconnect-durability)). 개인 블로그 한 건이다.
- `delete_thread()`를 해도 지운 글이 DB 파일에 남는다는 이슈가 있다 ([langgraph #9362](https://github.com/langchain-ai/langgraph/issues/9362)). 이 프로젝트의 리셋은 파일 자체를 지운다.
- **로컬 실험(가짜 채팅 모델 + `create_agent` + `AsyncSqliteSaver`)**:

| 상황 | 체크포인트에 남는 메시지 | 다음 질문 때 모델이 받는 것 |
| --- | --- | --- |
| 정상 | Human, AI(tool_use), Tool, AI | 정상 |
| 도구 실행 중 취소 | Human, AI(tool_use) | AI(tool_use) 바로 뒤 Human. 결과 없는 `tool_use` |
| 도구가 예외를 던짐 | Human, AI(tool_use). 예외가 그래프 밖으로 나옴 | 위와 같음 |
| 모델 호출 예외 | Human, AI(tool_use), Tool | 유효한 모양 |
| `durability="exit"`로 취소 | Human, AI(tool_use) | 위와 같음 |

- **복구 실험**: 질문을 넣기 전에 마지막 AI 메시지의 짝 없는 호출마다 `ToolMessage(status="error")`를 `aupdate_state(..., as_node="tools")`로 덧붙였다. 다음 요청은 `tool_result`(`is_error: true`)와 새 질문이 한 user 메시지로 나갔고 접두부도 유지됐다. 두 번 불러도 추가하지 않았다.

## 4. 스트림 이벤트 변환
- `astream`은 `updates`(단계별 상태), `messages`(토큰과 메타데이터), `custom`(도구 안에서 보낸 값)을 함께 받을 수 있다 ([LangChain Streaming](https://docs.langchain.com/oss/python/langchain/streaming)). 같은 문서는 `stream_events(version="v3")`도 소개한다.
- **로컬 실험**: `stream_mode=["messages","updates","custom"]`에서 `AIMessageChunk.text`가 비어 있지 않은 조각이 답변 토큰이고, `tool_call_chunks`의 `name`이 있는 조각이 도구 호출 시작, `ToolMessage`가 도구 끝, `get_stream_writer()`로 보낸 값이 `custom`으로 왔다. thinking 조각은 `text`가 빈 문자열이었다.

## 5. LLM 없는 에이전트
- LangChain은 `GenericFakeChatModel`로 도구 호출과 답변을 각본으로 주는 테스트를 안내한다. `bind_tools`가 없어 하위 클래스가 필요하다 ([LangChain Unit testing](https://docs.langchain.com/oss/python/langchain/test/unit-testing)).
- **로컬 실험**: `BaseChatModel`을 상속해 `bind_tools`·`_astream`을 구현한 가짜 모델로 같은 `create_agent` 그래프·도구·체크포인터·스트림이 동작했다.

## 6. 의존성
- **로컬 실험**: `backend/pyproject.toml`·`uv.lock` 사본에 langchain 1.5.2, langchain-anthropic 1.7.13, langgraph 1.2.24, langgraph-checkpoint-sqlite 3.1.3을 더해 해석했다. 패키지 20개가 추가됐고 기존 패키지의 버전 변경·삭제는 없었다(`anthropic==2.14.0` 유지). anthropic 2.x는 `httpx2`를 쓰므로 모의 전송도 `httpx2.MockTransport`여야 한다.
- `langsmith`가 함께 설치된다. 추적 환경 변수가 켜져 있으면 대화가 외부로 나갈 수 있다(추론, 직접 확인하지 않음).

## Key Takeaways
- 구조화 출력은 `ProviderStrategy`를 명시한다. `ToolStrategy`는 쓰지 않는다.
- system 프롬프트와 도구 정의는 스레드 안에서 바이트 단위로 고정한다. 바뀌는 값은 도구 결과로 준다.
- 도구는 예상한 실패를 예외가 아니라 결과 문자열로 돌려준다. 그래도 남는 중단에 대비해 질문을 받기 전에 짝 없는 호출을 메운다.
- 대화 실행은 요청과 분리한 앱 소유 태스크로 돌리고, 같은 스레드의 동시 실행을 막는다.
- 가짜 에이전트를 가짜 채팅 모델 + 같은 `create_agent` 그래프로 만들면 실제와 다른 부분이 모델 하나로 줄어든다(추론).
- 모의 응답으로 확인할 수 없는 것: 실제 모델의 스키마 준수, 실제 서명 검증. 실제 키로 짧게 확인해야 한다.

## Sources
1. [What's new in Claude Opus 5.5](https://platform.claude.com/docs/en/models/opus-5-5/whats-new-opus-5-5) — 강제 도구 호출·thinking 변경
2. [Thinking in tool and multi-turn workflows](https://platform.claude.com/docs/en/build-with-claude/thinking-tool-workflows) — 도구 왕복 규칙
3. [Preserved thinking](https://platform.claude.com/docs/en/build-with-claude/preserved-thinking) — 접두부 검사
4. [LangChain Structured output](https://docs.langchain.com/oss/python/langchain/structured-output) — 전략 선택
5. [langchain #40777](https://github.com/langchain-ai/langchain/issues/40777) — Opus 5.5 강제 호출 문제
6. [langchain #35539](https://github.com/langchain-ai/langchain/issues/35539) — `response_format`과 thinking 충돌
7. [LangChain Streaming](https://docs.langchain.com/oss/python/langchain/streaming) — 스트림 모드
8. [AsyncSqliteSaver](https://reference.langchain.com/python/langgraph.checkpoint.sqlite/aio/AsyncSqliteSaver) — 체크포인터
9. [FastAPI + LangGraph: What a Client Disconnect Commits](https://ranjankumar.in/fastapi-langgraph-client-disconnect-durability) — 연결 끊김
10. [langgraph #9362](https://github.com/langchain-ai/langgraph/issues/9362) — 삭제 후 잔존
11. [LangChain Unit testing](https://docs.langchain.com/oss/python/langchain/test/unit-testing) — 가짜 채팅 모델
12. [remio](https://www.remio.ai/post/anthropic-github-fixes-two-hidden-failures-in-langchain-1-5-3) — langchain-anthropic 1.5.3 수정(2차 자료)

## Methodology
검색 쿼리 11개 × 어댑터 2개. 사용 어댑터: adapter-exa, adapter-firecrawl. 실패 어댑터: 없음(exa 1개, firecrawl 1개 쿼리는 결과 0건).
하위 질문: (1) 구조화 출력과 강제 도구 호출, (2) 여러 턴 thinking 보존, (3) SQLite 체크포인터와 중단, (4) 스트림을 SSE로 변환, (5) LLM 없는 에이전트 테스트. 본문은 Exa `/contents`로 읽었고 긴 문서는 앞부분 위주로 읽었다. 로컬 실험은 저장소 밖 임시 가상 환경에서 모의 전송과 가짜 모델로 실행했고 API 키와 네트워크를 쓰지 않았다(패키지 설치 제외).
