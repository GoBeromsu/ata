# Ataraxia 사용 안내

[처음으로](../README.md) · [English](english.md) · [구현과 제약](architecture.md) · [테스트 결과](evaluation.md)

## 내 폴더에서 시작하기

macOS 또는 Linux에서 Node.js 24.15 이상과 npm으로 설치합니다.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
```

터미널에서 노트가 있는 폴더로 이동한 뒤 `ata` 또는 `ataraxia`를 입력하세요. `.md`나 `.markdown` 파일이 있으면 됩니다. 특정 편집기, 플러그인, 계정은 필요 없습니다. 첫 화면은 영어이며 한국어 질문은 그대로 입력하면 됩니다.

![한국어로 질문하고 첫 번째 근거를 찾은 실제 터미널 화면](images/retrieval.png)

| 명령 | 동작 |
| --- | --- |
| `ata` | 지정해 둔 폴더가 없으면 현재 폴더를 엽니다. |
| `ata .` · `ata ./Notes` | 이번에만 현재 폴더 또는 지정한 폴더를 엽니다. |
| `ata -p "지난 회의에서 정한 일정은?"` | 첫 근거나 모델 답변을 출력하고 종료합니다. 파이프로 질문을 넘겨도 됩니다. |
| `ata -c` | 이 폴더의 마지막 질문을 입력창에 불러옵니다. |
| `ata -r` · `ata -r 작업ID` | [이전 질문 목록](images/history.png)에서 고르거나 작업 ID의 고유한 앞부분으로 불러옵니다. |
| `ata init .` | 현재 폴더를 기본값으로 저장하고 편집 가능한 프로필을 준비합니다. |
| `ata doctor` | 경로와 노트 수, 건너뛴 파일, 한도, 모델을 확인합니다. 개인 경로가 포함될 수 있습니다. |

질문을 다시 열면 먼저 수정할 수 있습니다. **Enter**를 눌러야 현재 설정으로 새 질문을 보냅니다. 중단한 작업을 같은 ID로 재시도하려면 `ata resume`을 사용하세요.

폴더 선택은 명령에 지정한 경로 또는 `--vault`, `ATA_VAULT`, `ata init`으로 저장한 기본값, 현재 폴더 순입니다. 상위 폴더는 검색하지 않습니다. 홈 디렉터리와 파일 시스템 최상위는 자동으로 열지 않습니다. 프로필은 노트 폴더와 분리하세요. 새 경로로 `ata init`을 실행하면 없는 폴더는 만들고 이전 기본 폴더의 모델 선택은 해제합니다. 기존 노트와 답변 취향은 유지합니다. 한 번만 다른 폴더를 열면 기존 설정 파일은 바뀌지 않습니다. 작업 이력과 기억은 실제 폴더 경로별로 분리됩니다.

## 찾고 읽기

질문을 바로 입력하세요. 한글과 영어를 함께 쓸 수 있습니다. 모델이 꺼져 있으면 가장 관련 있는 문단과 다른 후보의 제목을 보여줍니다. `/search`는 모델 선택과 관계없이 로컬 검색만 합니다. 질문마다 새로 검색하므로 후속 질문에도 주제나 단서를 적어 주세요.

| 키 또는 명령 | 동작 |
| --- | --- |
| `/` 또는 **Ctrl+K** | 명령 목록을 입력창 위에 엽니다. 화살표로 선택하고 **Tab**으로 완성합니다. |
| **Ctrl+O** 또는 `/details` | 인용한 문단, 경로와 줄 번호, 해시, 보고된 토큰 사용량을 펼치거나 접습니다. |
| `1` + **Enter** | 첫 번째 자료를 엽니다. 웹 참고문헌이면 해당 페이지를 요청합니다. |
| `/read 연구/회상.md` | 보관함 안의 노트를 엽니다. 긴 노트는 인용 위치 근처의 일부를 보여줍니다. |
| `/recent` | 최근 수정한 노트 제목을 최대 세 개 표시합니다. |
| **PgUp** · **PgDn** | 긴 답변이나 원문을 스크롤합니다. |
| **Esc** | 작업 중단, 입력 취소, 상세 닫기 또는 이전 화면 복귀에 씁니다. |
| `/home` · `/help` · `/quit` | 처음 화면, 도움말, 종료로 이동합니다. |

[좁은 창에서 질문한 화면](images/narrow.png) · [명령 선택 화면](images/commands.png)

![상세 화면에 보이는 세 출처의 원문과 줄 번호](images/details.png)

터미널 밖에서도 같은 검색을 실행할 수 있습니다. `--json`을 붙이면 구조화된 결과를 받습니다.

```sh
ata search "인출 연습" --limit 3
ata --json ask "인출 연습 일주일 뒤 정답률은?"
ata read "연구/회상.md" --line 8 --count 12
ata history
```

본문, 제목, 소제목, 태그, 파일명으로 문단을 찾고 파일마다 상위 한 문단을 보여줍니다. 단어가 완전히 다른 동의어까지 찾는 데는 한계가 있습니다. 보이는 `.md`, `.markdown` 파일을 읽으며 숨김 경로와 링크, `node_modules`는 제외합니다. 파일당 최대 2 MiB, 한 번에 5,000개 노트, 48 MiB, 80,000개 문단까지 색인합니다. 한도에 닿으면 `--vault`로 더 작은 폴더를 선택하세요.

## 모델을 쓰고 싶을 때

```sh
ata init .
ata login
ata models chatgpt-subscription
ata model chatgpt-subscription/gpt-5.5
ata ask "인출 연습의 효과를 보여주는 원문을 인용해 줘"
ata compose "인출 연습 실험을 독서 모임에 소개할 두 문단을 써 줘"
ata verify "인출 연습은 언제나 다시 읽기보다 좋다"
```

예시 ID는 설치한 Senpi의 카탈로그에 있습니다. 실제로는 **내 `ata models` 목록**과 제공자 이용 조건을 확인하고 사용하세요. 기본 `ata login`은 Senpi의 `chatgpt-subscription` OAuth 경로를 사용합니다. API 키 방식은 `ata login openai --api-key`처럼 제공자와 옵션을 지정하면 터미널에서 비공개로 입력받습니다. 키를 명령행, 노트, `config.yaml`에 넣지 마세요. 사용 권한이 만료되면 같은 제공자로 다시 로그인하세요.

- `ata model`로 확인하고 `ata model off`로 해제합니다. `ata --model 제공자/모델 ask "질문"`은 한 번만, 터미널의 `/model 제공자/모델`은 이번 세션에만 적용합니다.
- `ata --local`은 모델을 끕니다. 직접 요청한 웹 조사, Aside, 수동 업데이트는 네트워크를 사용할 수 있습니다.
- 로그인과 모델 목록은 [Senpi](https://github.com/code-yeongyu/senpi)가 관리합니다. 표준 위치는 `~/.senpi/agent`의 `auth.json`과 `models.json`입니다. 분리하려면 신뢰하는 절대 경로를 `SENPI_CODING_AGENT_DIR`로 지정하세요. 작업 폴더의 런타임 설정은 자동으로 불러오지 않습니다.
- 모델에는 질문, 신뢰하는 프로필과 절차, 관련 발췌가 전송됩니다. 로컬 노트 질문은 지정된 번호 주변의 문장을 추가로 읽을 수 있습니다. 웹 조사의 모델에는 파일 도구와 보관함 기억이 주어지지 않습니다.
- 답변의 인용 번호가 유효한지 검사합니다. 터미널의 `/verify`는 첫 원문도 함께 보여줍니다. 모델의 인용에 문제가 생기면 답변을 숨기고 찾은 근거를 남깁니다. 인용이 주장을 실제로 뒷받침하는지는 원문을 열어 판단하세요. 모델이 없을 때 `compose`와 `verify`도 관련 근거만 돌려줍니다.

<details>
<summary>이미 실행 중인 로컬 모델 연결 예시</summary>

OpenAI 호환 서버를 본인이 관리하는 경우 쓸 수 있습니다. 예시의 주소와 모델 ID는 실제 서버에 맞게 바꾸세요. 별도 Senpi 디렉터리의 `models.json`에 아래 항목을 넣고 해당 디렉터리를 지정합니다. 기존 파일을 덮어쓰지 마세요. 이 예시는 인증을 요구하지 않는 루프백 서버용입니다.

```json
{
  "providers": {
    "local": {
      "baseUrl": "http://127.0.0.1:8080/v1",
      "api": "openai-completions",
      "apiKey": "local-only",
      "models": [
        {"id": "qwen", "contextWindow": 32768, "maxTokens": 600, "reasoning": false}
      ]
    }
  }
}
```

```sh
export SENPI_CODING_AGENT_DIR="$HOME/.ata-local-model"
ata models local
ata --model local/qwen ask "인출 연습 실험에는 몇 명이 참여했지?"
```

서버의 실제 문맥 크기와 출력 한도를 맞추세요. 너무 작은 문맥은 SDK가 거절할 수 있습니다. [llama.cpp에서 확인한 응답과 캐시 수치](evaluation.md#sdk-integration--2026-12-20)

</details>

## 조사와 원문 저장

```text
/research 인출 연습
/research https://example.org/
/capture
/note 복습 메모 | 책을 덮고 먼저 기억나는 내용을 적어 본다.
```

주제를 검색하면 Wikipedia와 Crossref에 질의합니다. 한글이 들어가면 한국어 Wikipedia를 사용합니다. 제목과 발췌에서 주요 검색어를 모두 확인할 수 있는 결과만 남깁니다. 긴 질문은 짧은 주제로 바꾸고 결과가 적으면 원어로도 시도하세요. 서지 정보와 초록은 원문을 대신할 수 없으므로 번호를 입력해 해당 문서를 여세요. URL은 공개 HTTP(S) 문서만 읽습니다. 최대 2 MiB의 HTML과 일반 텍스트, Markdown을 처리합니다. 로그인, JavaScript 실행, PDF가 필요한 페이지는 열리지 않을 수 있습니다.

`/capture`는 현재 열린 웹 원문을 저장합니다. 유효한 템플릿 이름을 붙여 `/capture idea`처럼 쓸 수 있습니다. 이미 읽은 원문 바이트를 사용합니다. 명령행에서 `ata capture https://example.org/`를 실행하면 그 시점에 다시 가져옵니다. 직접 쓴 내용은 다음과 같이 저장할 수 있습니다.

```sh
printf '%s\n' '책을 덮고 기억나는 내용을 적는다.' | ata capture "복습 메모" \
  --stdin --template idea --reflection "다음 독서 모임에서 해 볼 실험" \
  --fields '{"project":"독서 모임","reviewed":false}'
```

한 번에 `--stdin`, `--file`, `--text` 중 하나를 사용합니다. 출처 주소가 있으면 `--source URL`을 추가하세요. `ata provenance "저장된 상대 경로.md"`로 원문 버전과 보관된 바이트의 검증 결과를 봅니다.

- 보이는 노트에는 제목, 태그, 수집 시각, 출처 주소, 본문, 해석과 해시가 기록됩니다. 받은 원문 바이트는 보관함의 `.ata/sources/` 아래에 별도 보관합니다. 노트를 백업할 때 숨김 폴더도 포함하세요.
- 같은 출처와 바이트는 기존 노트를 사용합니다. HTML의 추출 본문이 같을 때도 재사용합니다. URL이 없으면 원문 바이트가 기준입니다. 제목, 템플릿, 메모만 바꿔 같은 자료를 저장해도 기존 노트를 고치지 않습니다. 추가 해석은 원래 노트에 직접 적으세요.
- 같은 URL의 내용이 바뀌면 새 노트에 이전 버전의 해시가 연결됩니다. 파일을 옮겨도 원본 메타데이터를 유지하세요. 링크를 지원하는 로컬 파일 시스템이 필요합니다.

### Aside는 직접 요청할 때만

```text
/aside
/aside 지금 열어 둔 문서의 제목과 원문 링크를 알려 줘
/aside exec --session <id> 이어서 근거가 되는 문장만 찾아 줘
```

첫 줄은 설치된 [Aside CLI](https://docs.aside.com/help/developers)의 버전과 도움말만 보여줍니다. 다음 두 줄은 **실제 브라우저 작업**입니다. 해당 계정의 권한과 과금이 적용될 수 있습니다. 새 작업은 로컬 호스트와 Guard 권한을 사용합니다. 기존 세션은 원래 권한을 유지합니다. Guard에서도 브라우저 동작이 가능합니다.

Ataraxia는 직접 입력한 요청만 전달합니다. 현재 노트나 직전 질문을 붙이지 않습니다. 답변에서 **Ctrl+O**를 누르면 이어갈 때 쓸 세션 ID가 나타납니다. Aside 응답은 일반 모델 질문, 작업 기록, `/capture`의 입력에 포함되지 않습니다. 요청 문장은 로컬 프로세스 인수로 전달되므로 비밀을 넣지 마세요.

**Esc는 대기를 중단합니다.** 브라우저 쪽 작업은 계속될 수 있습니다. 재시도 전에 Aside에서 상태를 확인하세요. ID를 알고 있다면 `aside session stop --host local <id>`를 터미널에서 실행할 수 있습니다.

## 내 취향과 기억

`ata doctor`의 `home`은 기본적으로 `~/.ata`입니다. 바꾸려면 `--home` 또는 `ATA_HOME`을 사용하세요. 보관함과 서로 겹치지 않는 폴더로 지정합니다.

| 편집할 곳 | 용도 |
| --- | --- |
| `SOUL.md` | Ataraxia의 어조와 생각하는 원칙 |
| `USER.md` | 직접 입력하거나 승인한 답변 취향. 같은 프로필의 보관함에 공통 적용 |
| `skills/ask.md`, `compose.md`, `verify.md`, `research.md` | 작업별 지침. 다음 요청부터 읽습니다. |
| `config.yaml` | 보관함, 모델, 한도, 노트 템플릿 |
| `ata doctor`의 `state` 아래 `MEMORY.md` | 해당 보관함에서 승인한 기억 |

`/interview`는 네 가지 질문을 합니다. 빈 답은 건너뜁니다. 마지막 화면에서 검토하고 `네` 또는 `yes`를 입력해야 저장합니다. `ata preferences --undo`는 마지막으로 승인한 추가 내용을 취소합니다.

```text
/remember 실험을 비교할 때는 표본 수와 관찰 기간을 먼저 써 줘
/memory
/approve <id>
/undo
```

`/reject <id>`로 제안을 버릴 수 있습니다. 대기 중인 제안은 모델에 들어가지 않습니다. 직접 파일을 편집한 뒤에는 되돌리기가 수동 편집을 덮어쓰지 않습니다. 원래 내용은 해당 폴더의 변경 이력에서 확인하세요. 새 버전을 설치해도 개인 파일은 그대로 둡니다.

## 노트 형식 바꾸기

[기본 설정](../defaults/config.yaml)의 `templates` 아래에 다음처럼 항목을 추가할 수 있습니다. 다른 템플릿을 유지하세요.

```yaml
  reading:
    folder: Reading/Papers
    tags: [paper, 독서]
    fields:
      kind: paper
      reviewed: false
    body: |
      # {{title}}

      ## 내 해석
      {{reflection}}

      ## 원문
      {{content}}

      {{source}}
```

`ata doctor`로 구성을 검사하고 `ata capture "문헌 메모" --file "원문.md" --template reading`처럼 지정합니다. 기본값은 `defaultTemplate`에서 정합니다. 폴더는 보관함 기준의 보이는 상대 경로입니다. 추가 필드는 문자열, 숫자, 참·거짓, 문자열 배열입니다. 원문 식별자와 출처 등 [예약 필드](../src/config.ts)는 덮어쓸 수 없습니다. 본문에는 `{{content}}`가 반드시 들어가며 `title`, `reflection`, `source`, `captured`, `snapshot`을 함께 쓸 수 있습니다.

## 중단, 복구와 사용량

`ata history` 또는 `/history`에서 최근 작업을 찾습니다. `ata resume`은 최근 중단된 읽기 작업을 다시 시도합니다. `ata resume 작업ID`로 중단하거나 실패한 작업을 지정할 수 있습니다. 강제 종료 직후에는 앞선 작업의 잠금이 풀릴 때까지 약 30초가 걸릴 수 있습니다.

재개하면 **현재의 자료를 다시 읽습니다**. 같은 작업 ID와 원래 모델을 사용하며, 모델 선택이 바뀌면 거절합니다. 이미 완료된 작업이나 저장 명령은 재실행하지 않습니다. 모델 비용이 다시 생길 수 있습니다.

`config.yaml`의 `limits`에서 `seconds` 2–600초, `turns` 1–12회, `results` 1–12개를 정할 수 있습니다. 기본값은 90초, 5회, 5개입니다. 일시적 제공자 오류에는 한 번 재시도할 수 있습니다. 중복 읽기와 예산 초과를 중단하고 제공자를 임의로 바꾸지 않습니다.

`Ctrl+O` 또는 `ata --json history`에서 제공자가 보고한 입력, 출력, 캐시 읽기·쓰기와 비용 추정치를 확인하세요. 캐시 카운터는 응답 재사용 횟수가 아닙니다. 0이면 미보고일 수도 있습니다. 비용을 알 수 없으면 금액을 확정하지 않습니다.

## 외부 에이전트에서 사용하기

Ataraxia는 공식 MCP SDK의 stdio 서버를 제공합니다. 사용할 클라이언트의 설정 형식에 맞추어 명령과 절대 경로를 지정하세요. `command -v ata`로 실행 파일 경로를 알 수 있습니다.

```json
{
  "mcpServers": {
    "ata": {
      "command": "/absolute/path/to/ata",
      "args": ["--vault", "/absolute/path/to/shared-notes", "mcp"]
    }
  }
}
```

기본 도구는 `search`와 `read`입니다. 클라이언트는 지정한 폴더 안의 허용된 모든 노트를 읽을 수 있습니다. 공유할 파일만 들어 있는 폴더로 범위를 줄이세요. `--allow-research`를 추가하면 클라이언트가 공개 인터넷으로 질의를 보낼 수 있습니다.

저장 권한이 필요하면 사용자가 직접 검토한 로컬 파일을 다음 형식으로 준비합니다.

```json
{"title":"회의 기록","text":"다음 주에는 실험 결과를 검토한다.","template":"idea"}
```

```sh
ata --vault "/absolute/path/to/shared-notes" mcp --allow-capture "/absolute/path/to/approved.json"
```

시작할 때 읽은 단일 초안만 허용합니다. 클라이언트는 `capture`에 `{"confirm":true}`를 보내 그 초안을 저장할 수 있습니다. 파일을 바꾼 후에는 서버를 재시작하세요. 사용 권한과 처리 기록은 `state/mcp-audit.jsonl`에 남습니다. MCP에서 모델, 셸, 임의 파일 저장, Aside, 계정, 취향 변경을 제공하지 않습니다.

## 데이터와 권한

| 작업 | 외부로 전송 | 로컬 기록 |
| --- | --- | --- |
| 검색과 읽기 | 없음 | 요청별 임시 색인 |
| 질문, 초안, 검토 | 모델을 켠 경우 프로필과 질문, 관련 발췌 | 질문, 시각, 상태, 모델, 출처 참조와 해시, 보고된 사용량 |
| 웹 조사 | 사이트에 URL 또는 검색어. 모델 사용 시 질문, 공통 지침과 웹 근거 | 질문과 출처 등 작업 이력. 원문과 모델 답변은 저장하지 않음 |
| 직접 저장 | URL을 새로 요청할 때만 사이트에 접속 | 보관함에 Markdown과 원문 스냅샷 |
| `/aside 요청` | 로컬 Aside가 사용자 계정과 브라우저 설정에 따라 처리 | Ataraxia는 작업 기록에서 제외. Aside 자체 기록은 별도 |
| 업데이트 | GitHub와 npm 레지스트리 | 업데이트 설정과 확인 시각, 설치된 프로그램 |

`state`의 `sessions`에 작업 기록이 남습니다. 검색어나 URL 자체에 민감한 값이 있을 수 있습니다. 키나 비공개 링크를 입력하지 마세요. 이력은 자동 만료되지 않습니다. 개인 메모를 공개 저장소와 분리하고 보관함과 프로필의 백업·동기화 범위를 따로 확인하세요. 터미널 기록, 운영체제, 제공자와 외부 클라이언트의 보존 정책은 각각 적용됩니다.

색상은 지원하는 터미널의 배경을 따릅니다. `ATA_THEME=light` 또는 `ATA_THEME=dark`로 직접 고를 수 있습니다. `NO_COLOR=1`, `ATA_REDUCED_MOTION=1`, `ATA_LANG=ko`를 지원합니다. `ata --lang ko`로 이번 실행에만 한국어를 선택할 수 있습니다. 글꼴이 한글과 유니코드 점자를 지원하면 홈 화면의 파도가 선명합니다.

## 설치 검증과 이전 버전

```sh
ata --version
ata update --status
ata update --check
ata update --enable
ata update --disable
```

`ata update`는 즉시 최신 안정판을 확인하고 새 버전이 있으면 설치합니다. 자동 업데이트는 기본으로 꺼져 있습니다. 동의한 프로필에서 일반 터미널 시작 시 하루 최대 한 번 실행됩니다. `--local`, CI, `ATA_NO_UPDATE=1`에서는 자동 확인을 건너뜁니다. 업데이트가 설치되면 `ata`를 다시 실행하세요.

macOS와 Linux의 전역 npm 설치를 지원합니다. 소스 체크아웃, 개발용 링크, 다른 프로젝트의 의존성은 바꾸지 않습니다. GitHub가 제공한 경로, 크기와 SHA-256을 확인한 뒤 같은 npm 설치 위치를 사용합니다. 설치 스크립트와 권한 상승은 사용하지 않습니다. 별도 데몬이 없습니다.

[GitHub CLI](https://cli.github.com/)가 있다면 새 폴더에서 배포 파일의 체크섬과 빌드 증명을 따로 검증할 수 있습니다. 아래는 0.2.0을 검증하고 설치하는 예입니다. 신뢰할 버전의 태그를 선택하세요. 이전 버전으로 돌아가려면 자동 업데이트를 먼저 끄세요.

```sh
gh release download v0.2.0 --repo GoBeromsu/ata --pattern ata.tgz --pattern SHA256SUMS
shasum -a 256 -c SHA256SUMS
gh attestation verify ata.tgz --repo GoBeromsu/ata
npm install --global --ignore-scripts ./ata.tgz
ata --version
```

`npm uninstall --global @goberomsu/ata`는 프로그램을 제거합니다. 보관함, 프로필과 Senpi의 인증 정보는 유지됩니다.
