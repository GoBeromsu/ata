# Ata

내 Markdown 노트에 질문하고, 답을 뒷받침하는 문장으로 바로 돌아갑니다. 웹에서 읽은 자료는 직접 저장할 때만 보관함에 들어갑니다.

[English](docs/english.md) · [사용법](docs/guide.md) · [최신 릴리즈](https://github.com/GoBeromsu/ata/releases/latest) · [검증 기록](docs/evaluation.md)

<picture>
  <source media="(prefers-color-scheme: light)" srcset="docs/images/day-ko.png">
  <img src="docs/images/ata.png" alt="어두운 바다 위에 붉은 돛 하나와 가늘게 비친 돛의 그림자. 화면 아래에 질문 입력창이 있다." width="100%">
</picture>

## 첫 질문까지

macOS 또는 Linux에서 [Node.js](https://nodejs.org/) 24.15 이상과 npm을 사용합니다. 아래 명령은 GitHub Releases의 최신 안정판을 설치합니다.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
ata demo
```

**Tab → Enter**를 누르면 예시 노트에서 일주일 뒤 정답률을 찾습니다. **1 → Enter**로 원문을 열고 **Esc**로 돌아오세요. **Ctrl+O**를 누르면 다른 발췌와 파일명, 줄 번호까지 볼 수 있습니다. 예시 노트와 변경 사항은 종료 시 사라집니다. 종료는 **Ctrl+D**입니다.

![계정 없이 예시 노트에서 원문을 찾은 화면. 첫 번째 인용에 가상 실험의 정답률이 보인다.](docs/images/retrieval.png)

## 내 노트 연결하기

```sh
ata init "$HOME/Notes"
ata doctor
ata
```

`$HOME/Notes`를 내 Markdown 폴더나 Obsidian 보관함 경로로 바꾸세요. 없는 폴더는 새로 만듭니다. 처음에는 **계정 없이 내 기기에서만 검색**합니다. 질문을 한국어로 바로 입력하면 가장 관련 있는 문장과 출처를 보여줍니다.

| 하고 싶은 일 | 입력 |
| --- | --- |
| 인출 연습에 대해 쓴 기록 찾기 | `인출 연습은 일주일 뒤 기억에 어떤 영향을 줬지?` |
| 모델을 쓰지 않고 원문 검색 | `/search 인출 연습` |
| 공개 자료 검색 또는 글 한 편 읽기 | `/research retrieval practice` 또는 `/research https://example.org/` |
| 열린 웹 원문을 보관함에 저장 | `/capture` |
| Aside에 직접 요청 | `/aside`로 연결 상태를 확인한 뒤 `/aside 현재 페이지를 요약해 줘` |
| 답변 취향 정하기 | `/interview` |
| 진행 중인 작업 중단과 재시도 | **Esc**, 이후 `/resume` |
| 더 보기 | `/`로 명령 선택, `/help`로 단축키 확인 |

**모델을 연결하면** 질문과 근거를 바탕으로 인용이 있는 답변, `/compose` 초안, `/verify` 검토를 받을 수 있습니다. `ata login`으로 로그인하고 `ata models` 목록에서 고른 ID를 `ata model 제공자/모델`에 지정하세요. 선택한 제공자에게 관련 내용이 전송되며 비용이 생길 수 있습니다. `ata model off`로 끕니다.

**웹 조사와 저장은 별개입니다.** 일반 조사는 공개 사이트만 조회합니다. 브라우저 계정이나 탭을 쓰려면 직접 `/aside`로 요청해야 합니다. 작업 이력에는 질문과 출처 참조가 로컬에 남습니다. [어디에 무엇이 남는지](docs/guide.md#데이터와-권한) 확인하세요.

## 업데이트

```sh
ata update --check
ata update --enable
```

자동 업데이트는 기본으로 꺼져 있습니다. 켜면 일반 터미널에서 `ata`를 시작할 때 하루에 최대 한 번 새 안정판을 확인하고 설치합니다. `ata update`는 즉시 업데이트하고 `ata update --disable`은 자동 업데이트를 끕니다. [서명 검증과 이전 버전 설치](docs/guide.md#설치-검증과-이전-버전)

## 더 알아보기

- [모델, 템플릿, 원문 보존, MCP, 취향과 기억](docs/guide.md)
- [GJC와 OmO를 같은 조건에서 실행한 터미널 비교](docs/research/terminal-study.md)
- [선행 프로젝트 조사](docs/research/prior-art.md) · [왜 Senpi를 선택했나](docs/adr/0003-runtime-ownership.md)
- [목표](docs/vision.md) · [구조](docs/architecture.md) · [진행 기록](docs/progress.md)
- [기여 방법](CONTRIBUTING.md) · [보안](SECURITY.md) · [MIT 라이선스](LICENSE)
