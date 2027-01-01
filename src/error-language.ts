// allow: SIZE_OK — Bilingual table of terminal and CLI diagnostics, keyed by the exact public error.
// Keep provider text, user input and the machine-readable error unchanged.
const messages = new Map<string, string>([
  ["Crossref could not be reached.", "Crossref에 연결할 수 없습니다."],
  ["Wikipedia could not be reached.", "Wikipedia에 연결할 수 없습니다."],
  [
    "Partial topic matches omitted. Try a shorter topic.",
    "일부만 일치하는 결과는 제외했습니다. 주제를 더 짧게 입력해 보세요.",
  ],
  ["Unsupported placeholder left literal.", "지원하지 않는 자리표시자는 그대로 두었습니다."],
  ["Source appended.", "원문을 덧붙였습니다."],
  ["Reflection appended.", "해석을 덧붙였습니다."],
  ["Rules changed during audit.", "점검 중 규칙이 변경됐습니다."],
  ["Access or note changed during audit.", "점검 중 접근 권한이나 노트가 변경됐습니다."],
  ["Access changed during audit.", "점검 중 접근 권한이 변경됐습니다."],
  ["Invalid mapping.", "매핑이 올바르지 않습니다."],
  ["Invalid tags.", "태그가 올바르지 않습니다."],
  ["Unsupported template field.", "지원하지 않는 템플릿 필드입니다."],
  ["Choose an approved template.", "승인된 템플릿을 선택하세요."],
  ["Review the proposed addition.", "추가할 내용을 확인하세요."],
  ["Conflicting source or type.", "출처 또는 유형이 충돌합니다."],
  ["Invalid rendered note.", "생성한 노트가 올바르지 않습니다."],
  ["Capture policy changed.", "수집 정책이 변경됐습니다."],
  ["Name occupied.", "이미 사용 중인 이름입니다."],
  ["Rules or template changed.", "규칙이나 템플릿이 변경됐습니다."],
  ["Rules or template changed. Review again.", "규칙이나 템플릿이 변경됐습니다. 다시 검토하세요."],
  ["Git operation refused or failed.", "Git 작업이 거절되었거나 실패했습니다."],
  [
    "Check Git approval, staging, HEAD and working copy.",
    "Git 승인, 스테이징, HEAD와 작업 사본을 확인하세요.",
  ],
  ["Note changed before publication.", "게시 전에 노트가 변경됐습니다."],
  ["Recovery requires the same filesystem.", "같은 파일 시스템에서만 복구할 수 있습니다."],
  ["Note changed.", "노트가 변경됐습니다."],
  ["Unverified attribution.", "출처를 확인하지 못했습니다."],
  [
    "Change held. Check recovery storage, policy and Git approval.",
    "변경을 보류했습니다. 복구 저장소와 정책, Git 승인을 확인하세요.",
  ],
  ["Recovery policy changed.", "복구 정책이 변경됐습니다."],
  ["Git HEAD changed.", "Git HEAD가 변경됐습니다."],
  ["Policy changed before publication.", "게시 전 정책이 변경됐습니다."],
  ["Policy changed.", "정책이 변경됐습니다."],
  ["Conflicting policy.", "정책이 충돌합니다."],
  ["Unverified author attribution.", "작성자를 확인하지 못했습니다."],
  ["Source or template changed.", "원문이나 템플릿이 변경됐습니다."],
  ["Invalid execution evidence.", "실행 증거가 올바르지 않습니다."],
  ["Expected a verified internal source.", "검증된 내부 출처가 필요합니다."],
  ["Unconfirmed template or required metadata.", "템플릿이나 필수 속성을 확인하지 못했습니다."],
  ["Unconfirmed metadata or execution evidence.", "속성이나 실행 증거를 확인하지 못했습니다."],
  ["Invalid frontmatter or note size.", "노트 속성 또는 크기가 올바르지 않습니다."],
  [
    "Project access changed. Reopen the original project.",
    "프로젝트 권한이 바뀌었습니다. 원래 프로젝트를 다시 여세요.",
  ],
  ["Note access changed. Review the question.", "노트 권한이 바뀌었습니다. 질문을 검토하세요."],
  ["Cannot confirm capture policy.", "수집 정책을 확인할 수 없습니다."],
  [
    "Use /aside <prompt> or /aside exec --session <id> <prompt>. Manage accounts and permissions in Aside.",
    "/aside <요청> 또는 /aside exec --session <ID> <요청>을 사용하세요. 계정과 권한은 Aside에서 관리합니다.",
  ],
  ["Aside status check stopped.", "Aside 상태 확인을 중단했습니다."],
  ["A regular accounts.json file is required.", "accounts.json은 일반 파일이어야 합니다."],
  ["Sign in again before sending this question.", "이 질문을 보내기 전에 다시 로그인하세요."],
  [
    "The credential store is busy. Retry after the other sign-in finishes.",
    "인증 저장소가 사용 중입니다. 다른 로그인이 끝난 뒤 다시 시도하세요.",
  ],
  [
    "The credential store could not be verified. Check Senpi sign-in and retry.",
    "인증 저장소를 확인하지 못했습니다. Senpi 로그인 상태를 확인하세요.",
  ],
  [
    "Open ata and use /accounts to choose a saved account.",
    "ata에서 /accounts로 저장된 계정을 선택하세요.",
  ],
  [
    "Account changed. Check the account and press Enter again.",
    "계정이 변경됐습니다. 확인 후 Enter를 다시 누르세요.",
  ],
  [
    "The pinned account is missing. Sign in again to choose an account.",
    "고정 계정이 없습니다. 다시 로그인해 계정을 선택하세요.",
  ],
  [
    "The selected account is unavailable. Sign in again before sending.",
    "선택한 계정을 사용할 수 없습니다. 다시 로그인한 뒤 보내세요.",
  ],
  ["Cannot confirm the account for this conversation.", "이 대화의 계정을 확인할 수 없습니다."],
  [
    "The selected account changed before refresh. This chat was not sent.",
    "인증 갱신 전 계정이 변경되어 대화를 보내지 않았습니다.",
  ],
  [
    "The selected account changed during refresh. This chat was not sent.",
    "인증 갱신 중 계정이 변경되어 대화를 보내지 않았습니다.",
  ],
  [
    "This session changed in another terminal. Reopen it with /sessions.",
    "다른 터미널에서 대화가 변경됐습니다. /sessions로 다시 여세요.",
  ],
  ["Keep the source under 2 MiB.", "원문은 2 MiB 미만으로 줄이세요."],
  ["Keep the question under 4000 characters.", "질문을 4000자 미만으로 줄이세요."],
  [
    'Use ata -p "your question" or pipe a question to ata -p.',
    'ata -p "질문"을 사용하거나 ata -p에 표준 입력으로 질문을 보내세요.',
  ],
  ["Unsafe conversation path.", "안전한 대화 경로인지 확인할 수 없습니다."],
  ["Conversation open in another terminal.", "다른 터미널에서 대화를 닫고 다시 시도하세요."],
  ["Enter a title without credentials.", "인증 정보를 뺀 제목을 입력하세요."],
  ["Conversation changed. Reopen /sessions.", "대화가 변경됐습니다. /sessions로 다시 여세요."],
  [
    "Repeated or invalid search. Answer with what you already know.",
    "반복되거나 잘못된 검색입니다. 이미 확인한 내용으로 답하세요.",
  ],
  [
    "Search unavailable. Answer without the notes and explain the limitation.",
    "검색할 수 없습니다. 노트 없이 답하고 한계를 설명하세요.",
  ],
  [
    "Unknown result. Search first with search_notes in this turn.",
    "결과를 찾지 못했습니다. 먼저 search_notes로 검색하세요.",
  ],
  [
    "Source unavailable or already read. Answer without further lookups.",
    "원문을 사용할 수 없거나 이미 읽었습니다. 더 찾지 말고 답하세요.",
  ],
  ["Result unavailable. Search again.", "결과를 불러올 수 없습니다. 다시 검색하세요."],
  [
    "Note unavailable. Search again or answer without it.",
    "노트를 사용할 수 없습니다. 다시 검색하거나 노트 없이 답하세요.",
  ],
  [
    "Search limit reached. Answer without further lookups.",
    "검색 한도에 도달했습니다. 추가 검색 없이 답하세요.",
  ],
  ["Stopped a repeated or invalid search.", "반복되거나 잘못된 검색을 중단했습니다."],
  [
    "Stopped a repeated, out-of-range or over-budget reading request.",
    "중복되거나 범위 또는 한도를 벗어난 읽기 요청을 중단했습니다.",
  ],
  [
    "A cited note changed during the answer. Retry with fresh evidence.",
    "답변 중 인용한 노트가 변경됐습니다. 최신 근거로 다시 시도하세요.",
  ],
  ["Invalid appearance.json.", "appearance.json이 올바르지 않습니다."],
  [
    "The model returned missing or unknown citations. Use ata search to inspect the original evidence.",
    "모델의 인용이 없거나 확인되지 않습니다. ata search로 원문을 확인하세요.",
  ],
  ["Model turn budget reached.", "모델 호출 횟수 한도에 도달했습니다."],
  ["Reading budget reached.", "읽기 한도에 도달했습니다."],
  ["The model reached its time limit.", "모델의 제한 시간에 도달했습니다."],
  ["Time limit reached.", "제한 시간에 도달했습니다."],
  ["Original source unavailable.", "원문을 찾을 수 없습니다."],
  [
    "Original source unavailable: source bytes or passage changed.",
    "원문 파일이나 인용 구절이 변경되어 저장할 수 없습니다.",
  ],
  ["Access changed.", "접근 권한이 변경됐습니다."],
  [
    "Automatic installation requires an unambiguous global npm or Bun install of Ataraxia on macOS or Linux. No checkout, linked, or local installation will be changed.",
    "자동 설치에는 macOS 또는 Linux에서 npm이나 Bun으로 전역 설치한 ata가 필요합니다. 개발 폴더와 링크·로컬 설치는 변경하지 않습니다.",
  ],
  [
    "No Markdown editor opened. Use /read to inspect the source here.",
    "Markdown 편집기를 열지 못했습니다. /read로 원문을 확인하세요.",
  ],
  [
    "Unable to open a browser. Use Ctrl+Y to copy the link.",
    "브라우저를 열 수 없습니다. Ctrl+Y로 링크를 복사하세요.",
  ],
  [
    "Read-only conversation. Start /new to send a question.",
    "읽기 전용 대화입니다. 질문을 보내려면 /new로 새 대화를 시작하세요.",
  ],
  [
    "Stopped waiting. The Aside task may still be running. Check Aside before retrying.",
    "대기를 중단했습니다. 작업이 진행 중일 수 있으니 재시도 전에 Aside를 확인하세요.",
  ],
  ["This account will be used. Press Enter to send.", "이 계정을 사용합니다. Enter로 보내세요."],
  [
    "Cannot verify the same account. Check the selected account in Senpi before sending.",
    "같은 계정인지 확인할 수 없습니다. 보내기 전에 Senpi의 선택 계정을 확인하세요.",
  ],
  [
    "Model unavailable. Choose /model or sign in with /login.",
    "모델을 사용할 수 없습니다. /model로 선택하거나 /login으로 로그인하세요.",
  ],
  ["Sign-in is disabled under --local.", "--local에서는 로그인할 수 없습니다."],
  ["/prompts [clear]", "/prompts 또는 /prompts clear를 사용하세요."],
  ["Choose an available level with /thinking.", "/thinking에서 지원하는 추론 강도를 선택하세요."],
  ["Use /resume turn <id>.", "/resume turn <id>를 사용하세요."],
  [
    "Select the original model with /model before retrying.",
    "/model로 원래 모델을 선택한 뒤 다시 시도하세요.",
  ],
  ["/search query", "/search 검색어"],
  ["Use /open with a cited note number.", "/open 뒤에 인용된 노트 번호를 입력하세요."],
  ["Expected a private draft directory.", "비공개 초안 폴더가 필요합니다."],
  ["Invalid login URL.", "로그인 URL이 올바르지 않습니다."],
  ["Unexpected sign-in address.", "예상하지 못한 로그인 주소입니다."],
  [
    "Use /login or /login provider. Enter secrets only in the masked prompt.",
    "/login 또는 /login 서비스 이름을 사용하세요. 키는 가려진 입력란에만 입력하세요.",
  ],
  ["Unknown provider. Use /login to choose one.", "알 수 없는 서비스입니다. /login에서 선택하세요."],
  ["Choose a provider.", "서비스를 선택하세요."],
  ["Use a line number from 1.", "줄 번호는 1부터 입력하세요."],
  ["Add --expect with the digest from the preview.", "--expect에 미리보기의 다이제스트를 입력하세요."],
  ["Use the full digest from the preview.", "미리보기의 전체 다이제스트를 입력하세요."],
  ["Name the approved paths with --git.", "--git으로 승인한 경로를 지정하세요."],
  ["Name a project with --project <name>.", "--project <이름>으로 프로젝트를 지정하세요."],
  ["Choose --folder or --all.", "--folder 또는 --all을 선택하세요."],
  [
    "Provide the complete new note with --file, --stdin or --text.",
    "--file, --stdin 또는 --text로 새 노트 전문을 입력하세요.",
  ],
  ["Provide a UTF-8 text source.", "UTF-8 원문을 입력하세요."],
  [
    "Name what this host may read with --allow or --project.",
    "--allow 또는 --project로 호스트가 읽을 범위를 지정하세요.",
  ],
  ["--local does not start external programs.", "--local에서는 외부 프로그램을 실행하지 않습니다."],
  ["The skill changed. Review it again.", "스킬이 바뀌었습니다. 다시 검토하세요."],
  [
    "Use -p, -c or -r on its own, without a subcommand.",
    "하위 명령 없이 -p, -c, -r 중 하나만 사용하세요.",
  ],
  ["--project does not apply to this command.", "이 명령에는 --project를 사용할 수 없습니다."],
  [
    "--skill applies to -p, ask, compose, verify and research.",
    "--skill은 -p, ask, compose, verify, research에만 적용됩니다.",
  ],
  [
    "Skills guide a model. Choose one with --model and omit --local.",
    "스킬은 모델에 지침을 제공합니다. --local을 빼고 --model을 지정하세요.",
  ],
  ["This command needs an interactive terminal.", "이 명령은 대화형 터미널에서 실행하세요."],
  ["Choose one of --stdin, --file and --text.", "--stdin, --file, --text 중 하나만 선택하세요."],
  [
    "Choose an article URL, or a title and one of --stdin, --file and --text.",
    "문서 URL을 입력하거나 제목과 함께 --stdin, --file, --text 중 하나를 선택하세요.",
  ],
  ["Use ata memory --help to see available actions.", "ata memory --help에서 가능한 작업을 확인하세요."],
  ["Choose --local or --allow-embedding.", "--local 또는 --allow-embedding을 선택하세요."],
  ["Choose one update option.", "업데이트 옵션을 하나만 선택하세요."],
  ["Pipe a UTF-8 question to ata -p.", "UTF-8 질문을 ata -p의 표준 입력으로 보내세요."],
  [
    "Choose a folder or use --model for a conversation.",
    "폴더를 선택하거나 --model로 대화를 시작하세요.",
  ],
  [
    "Choose one folder. Use ata -p to ask from the shell.",
    "폴더 하나를 선택하세요. 셸에서 질문하려면 ata -p를 사용하세요.",
  ],
  ["Provide an ID or use ata -r to pick a session.", "ID를 입력하거나 ata -r로 대화를 선택하세요."],
  ["Run Ataraxia with Node.js 24.15+.", "Node.js 24.15 이상에서 Ataraxia를 실행하세요."],
  [
    "accounts.json is invalid. Sign in again with /login.",
    "accounts.json이 올바르지 않습니다. /login으로 다시 로그인하세요.",
  ],
  ["Choose an unanswered turn in this conversation.", "이 대화에서 답을 받지 못한 질문을 선택하세요."],
  [
    "Start /new before sending a conversation to another provider.",
    "다른 서비스에 보내려면 /new로 새 대화를 시작하세요.",
  ],
  [
    "Choose a physical model with /model before sending.",
    "전송 전에 /model에서 실제 모델을 선택하세요.",
  ],
  ["Choose one conversation in this folder.", "이 폴더의 대화 하나를 선택하세요."],
  ["Different project. Start /new.", "다른 프로젝트의 대화입니다. /new로 시작하세요."],
  [
    "Choose a model with /model or sign in with /login.",
    "/model로 모델을 선택하거나 /login으로 로그인하세요.",
  ],
  [
    "Permissions changed. Review the question in /new.",
    "권한이 변경되었습니다. /new에서 질문을 검토하세요.",
  ],
  [
    "Select the original conversation and model with /model before retrying.",
    "원래 대화와 모델을 /model로 선택하고 다시 시도하세요.",
  ],
  [
    "This turn already resumed. Reopen it with /sessions.",
    "이미 재개한 질문입니다. /sessions에서 다시 여세요.",
  ],
  ["Unable to create a conversation.", "대화를 만들 수 없습니다."],
  ["Source changed.", "원문이 변경되었습니다."],
  ["Summary request refused.", "요약 요청이 거절되었습니다."],
  [
    "Unknown provider. Use ata account to list saved providers.",
    "알 수 없는 서비스입니다. ata account로 저장한 서비스를 확인하세요.",
  ],
  ["Could not verify the local Aside CLI version.", "로컬 Aside CLI 버전을 확인하지 못했습니다."],
  [
    "No verified response from Aside. Check the local app before retrying.",
    "Aside 응답을 확인하지 못했습니다. 로컬 앱을 확인하고 다시 시도하세요.",
  ],
  [
    "Aside returned a different session. Check the local app.",
    "Aside가 다른 세션을 반환했습니다. 로컬 앱을 확인하세요.",
  ],
  [
    "Aside could not complete this request. Check the local app and its permissions.",
    "Aside가 요청을 완료하지 못했습니다. 로컬 앱과 권한을 확인하세요.",
  ],
  [
    "Source snapshot failed its SHA-256 check. Preserve the file and inspect it before retrying.",
    "원문 스냅샷의 SHA-256 검증에 실패했습니다. 파일을 보존하고 검사한 뒤 다시 시도하세요.",
  ],
  ["Existing snapshot is damaged.", "기존 스냅샷이 손상되었습니다."],
  ["Existing receipt is damaged.", "기존 저장 기록이 손상되었습니다."],
  ["Sensitive input rejected.", "민감한 입력을 거절했습니다."],
  ["Unsafe capture workspace.", "안전하지 않은 원문 저장 공간입니다."],
  ["Expected private workspace directories without links.", "링크 없는 비공개 작업 폴더가 필요합니다."],
  ["Workspace directory changed.", "작업 폴더가 바뀌었습니다."],
  ["Expected private workspace file without links.", "링크 없는 비공개 작업 파일이 필요합니다."],
  ["Unsafe template name.", "안전하지 않은 템플릿 이름입니다."],
  [
    "Unknown template. See templates in config.yaml.",
    "알 수 없는 템플릿입니다. config.yaml의 templates를 확인하세요.",
  ],
  [
    "A title and non-empty source up to 2 MiB are required.",
    "제목과 비어 있지 않은 2 MiB 이하의 원문이 필요합니다.",
  ],
  ["Unsupported or reserved frontmatter field.", "지원하지 않거나 예약된 속성입니다."],
  ["Verification source changed. Verify again.", "검증 원문이 바뀌었습니다. 다시 검증하세요."],
  ["Existing snapshot is missing or damaged.", "기존 스냅샷이 없거나 손상되었습니다."],
  [
    "Semantic search sends note text to your embedding server. Omit --local.",
    "의미 검색은 노트 내용을 임베딩 서버에 전송합니다. --local을 빼세요.",
  ],
  [
    "Replacing project folders needs the revision you reviewed.",
    "프로젝트 폴더 교체에는 검토한 버전이 필요합니다.",
  ],
  ["Choose an existing folder or note to exclude.", "제외할 기존 폴더나 노트를 선택하세요."],
  [
    "This is not the version you reviewed. Preview the change again.",
    "검토한 버전이 아닙니다. 변경을 다시 미리 보세요.",
  ],
  [
    "This restore removes the note. Confirm the deletion separately.",
    "복원하면 노트가 삭제됩니다. 삭제를 별도로 확인하세요.",
  ],
  [
    "The note changed during the preview. Try again.",
    "미리보기 도중 노트가 바뀌었습니다. 다시 시도하세요.",
  ],
  ["This draft changed. Review it again.", "초안이 바뀌었습니다. 다시 검토하세요."],
  [
    "This source is already saved. Read the proposal, then edit the existing note yourself.",
    "이미 저장한 원문입니다. 제안을 검토하고 기존 노트를 직접 편집하세요.",
  ],
  [
    "A held edit takes no template, reflection or fields.",
    "보류한 편집에는 템플릿·해석·속성을 추가할 수 없습니다.",
  ],
  [
    "The note changed after this edit was held. Compare them and edit again.",
    "편집 보류 이후 노트가 바뀌었습니다. 비교한 뒤 다시 편집하세요.",
  ],
  [
    "config.yaml is invalid YAML. Check indentation and duplicate keys.",
    "config.yaml의 들여쓰기와 중복 키를 확인하세요.",
  ],
  ["Use provider/model for --model.", "--model은 제공자/모델 형식으로 입력하세요."],
  [
    "Folder not found. Check --vault or use ata init <folder>.",
    "폴더가 없습니다. --vault를 확인하거나 ata init <폴더>를 사용하세요.",
  ],
  ["Keep your Ataraxia profile outside your vault.", "Ataraxia 프로필은 보관함 밖에 두세요."],
  [
    "Choose a folder with --vault <folder> or ata init <folder>.",
    "--vault <폴더> 또는 ata init <폴더>로 폴더를 선택하세요.",
  ],
  [
    "Use ata model provider/id or ata model off.",
    "ata model 제공자/모델 또는 ata model off를 사용하세요.",
  ],
  ["Keep your Ataraxia profile separate from your vault.", "Ataraxia 프로필과 보관함을 분리하세요."],
  ["Evidence access changed. Start /new.", "근거 접근 권한이 바뀌었습니다. /new로 시작하세요."],
  [
    "Model context too small. Shorten SOUL, USER, MEMORY or project rules, reduce tools or choose a larger model.",
    "모델 문맥이 작습니다. SOUL·USER·MEMORY·프로젝트 규칙을 줄이거나 도구 수를 줄이거나 더 큰 모델을 선택하세요.",
  ],
  ["Draft source digest mismatch.", "초안 원문의 다이제스트가 다릅니다."],
  ["Draft exceeds the storage limit.", "초안이 저장 한도를 넘었습니다."],
  ["Invalid draft identifier.", "초안 ID가 올바르지 않습니다."],
  ["Draft already exists.", "이미 초안이 있습니다."],
  ["Git publication interrupted.", "Git 게시가 중단되었습니다."],
  ["Unsafe recovery directory.", "안전하지 않은 복구 폴더입니다."],
  ["Note changed while reading.", "읽는 도중 노트가 바뀌었습니다."],
  ["Expected a UTF-8 Markdown note.", "UTF-8 Markdown 노트가 필요합니다."],
  ["History conflict.", "이력이 충돌합니다."],
  ["Recovery outcome conflict.", "복구 결과가 충돌합니다."],
  ["Invalid operation identifier.", "작업 ID가 올바르지 않습니다."],
  ["Damaged recovery bytes.", "복구 데이터가 손상되었습니다."],
  ["Displaced file changed; preserved for recovery.", "옮긴 파일이 변경되어 복구용으로 보존했습니다."],
  ["Target occupied.", "대상 경로가 이미 사용 중입니다."],
  [
    "Body change not authorized or protected text changed.",
    "본문 변경이 승인되지 않았거나 보호된 문장이 바뀌었습니다.",
  ],
  ["Protected metadata changed.", "보호된 속성이 변경되었습니다."],
  ["Protected authorship changed.", "보호된 작성자 정보가 변경되었습니다."],
  ["Invalid note size or encoding.", "노트 크기나 인코딩이 올바르지 않습니다."],
  ["No change requested.", "요청한 변경이 없습니다."],
  ["Expected an existing note.", "기존 노트를 선택하세요."],
  ["No completed operation.", "완료된 작업이 없습니다."],
  ["Later edit; restore refused.", "이후 편집이 있어 복원을 거절했습니다."],
  ["Stale preview; note changed.", "미리보기 이후 노트가 바뀌었습니다."],
  ["Concurrent note change.", "다른 작업이 동시에 노트를 변경했습니다."],
  [
    "Matching preview, digest and deletion confirmation required.",
    "일치하는 미리보기와 다이제스트, 삭제 확인이 필요합니다.",
  ],
  ["Invalid search storage.", "검색 저장소가 올바르지 않습니다."],
  ["Search storage must be outside the vault.", "검색 저장소를 보관함 밖에 두세요."],
  ["Unsafe search storage.", "안전하지 않은 검색 저장소입니다."],
  ["Unsafe search cache entry.", "안전하지 않은 검색 캐시 항목입니다."],
  ["Search input changed.", "검색 입력이 변경되었습니다."],
  [
    "Sign out of the saved OAuth accounts before switching to an API key.",
    "API 키로 전환하려면 저장한 OAuth 계정에서 먼저 로그아웃하세요.",
  ],
  ["Search unavailable.", "검색할 수 없습니다."],
  ["Source unavailable.", "원문을 사용할 수 없습니다."],
  ["Evidence changed.", "근거가 바뀌었습니다."],
  [
    "Use the absolute path of a program that others cannot edit.",
    "다른 사람이 편집할 수 없는 프로그램의 절대 경로를 사용하세요.",
  ],
  ["This program is not executable.", "실행할 수 없는 프로그램입니다."],
  ["Name the program itself, not a shell.", "셸 대신 프로그램 자체를 지정하세요."],
  [
    "Programs and arguments cannot come from the vault.",
    "보관함의 프로그램과 인수는 사용할 수 없습니다.",
  ],
  ["Unknown MCP client. Register it first.", "알 수 없는 MCP 클라이언트입니다. 먼저 등록하세요."],
  ["This MCP client is limited to another project.", "다른 프로젝트 전용 MCP 클라이언트입니다."],
  [
    "The registered program changed. Register it again.",
    "등록한 프로그램이 바뀌었습니다. 다시 등록하세요.",
  ],
  ["The MCP client did not complete this request.", "MCP 클라이언트가 요청을 완료하지 못했습니다."],
  ["This MCP client was revoked and disconnected.", "승인이 취소되어 MCP 클라이언트 연결을 끊었습니다."],
  ["Shorten the tool input.", "도구 입력을 줄이세요."],
  ["This tool is not an approved read-only tool.", "승인한 읽기 전용 도구가 아닙니다."],
  ["This tool was revoked.", "도구 승인이 취소되었습니다."],
  [
    "Provide a local approved JSON draft with title, text and optional source, template or reflection.",
    "title과 text가 포함된 승인된 로컬 JSON 초안을 제공하세요. source, template, reflection은 선택 사항입니다.",
  ],
  [
    "Note access changed during this call. Retry it.",
    "호출 중 노트 접근 권한이 바뀌었습니다. 다시 시도하세요.",
  ],
  [
    "Set SENPI_CODING_AGENT_DIR to a trusted absolute path.",
    "SENPI_CODING_AGENT_DIR에 신뢰할 수 있는 절대 경로를 지정하세요.",
  ],
  ["Choose a Senpi provider ID.", "Senpi 서비스 ID를 선택하세요."],
  [
    "Run ata login in an interactive terminal. Never pass credentials as arguments.",
    "대화형 터미널에서 ata login을 실행하세요. 인증 정보를 인수로 넘기지 마세요.",
  ],
  [
    "Sign-in callback port is busy. Close the other sign-in and retry.",
    "로그인 콜백 포트가 사용 중입니다. 다른 로그인을 종료하고 다시 시도하세요.",
  ],
  [
    "Senpi sign-in was cancelled or rejected. Check the provider and sign-in method.",
    "Senpi 로그인이 취소되거나 거절되었습니다. 서비스와 로그인 방식을 확인하세요.",
  ],
  ["Choose a model with /model.", "/model로 모델을 선택하세요."],
  [
    "Unknown model. Check ata models or your Senpi models.json.",
    "알 수 없는 모델입니다. ata models 또는 Senpi의 models.json을 확인하세요.",
  ],
  [
    "Tool registration failed. No model request was sent.",
    "도구 등록에 실패했습니다. 모델에 요청을 보내지 않았습니다.",
  ],
  [
    "Model context too small. Shorten the question or profile, or choose a larger model.",
    "문맥이 너무 작습니다. 질문이나 프로필을 줄이거나 더 큰 모델을 선택하세요.",
  ],
  [
    "Unexpected tools loaded. Stopped before sending the request.",
    "예상하지 못한 도구가 로드되어 전송 전에 중단했습니다.",
  ],
  [
    "The answer was truncated. Reduce the context or request a shorter answer.",
    "답변이 잘렸습니다. 문맥을 줄이거나 더 짧은 답변을 요청하세요.",
  ],
  [
    "The model returned an empty answer. Try a shorter request.",
    "모델이 빈 답을 반환했습니다. 더 짧은 요청으로 시도하세요.",
  ],
  [
    "The model context is too small for Senpi's token reserve. Choose a larger context or shorten the profile and lower the model's output limit.",
    "Senpi의 예약 토큰에 비해 문맥이 작습니다. 문맥이 큰 모델을 선택하거나 프로필과 출력 한도를 줄이세요.",
  ],
  [
    "Permissions are unreadable. Check policy.json.",
    "권한을 읽을 수 없습니다. policy.json을 확인하세요.",
  ],
  ["Expected a private policy.json without links.", "링크 없는 비공개 policy.json이 필요합니다."],
  ["Permissions are too large.", "권한 파일이 너무 큽니다."],
  ["No such grant.", "해당 권한이 없습니다."],
  ["Choose folders or notes that exist in the vault.", "보관함에 있는 폴더나 노트를 선택하세요."],
  ["Unknown host. Grant it access first.", "알 수 없는 호스트입니다. 먼저 권한을 부여하세요."],
  ["This host is limited to another project.", "다른 프로젝트 전용 호스트입니다."],
  [
    "Access for this host was revoked. Grant it again before retrying.",
    "호스트 권한이 회수되었습니다. 다시 권한을 부여하고 시도하세요.",
  ],
  ["Unauthorized path or execution evidence.", "경로나 실행 근거에 대한 권한이 없습니다."],
  ["Destination contains a link or file.", "대상 경로에 링크나 파일이 있습니다."],
  ["Invalid destination or link.", "대상이나 링크가 올바르지 않습니다."],
  ["Stale edit.", "오래된 편집입니다."],
  ["Note changed during validation.", "검증 중 노트가 바뀌었습니다."],
  ["Keep preferences short and free of secrets.", "선호 사항은 민감한 정보 없이 짧게 작성하세요."],
  ["No changes requested.", "요청한 변경이 없습니다."],
  ["No saved change to undo.", "되돌릴 변경 사항이 없습니다."],
  [
    "The file has changed since approval. Review the history folder before editing.",
    "승인 후 파일이 바뀌었습니다. 편집 전에 이력 폴더를 확인하세요.",
  ],
  [
    "Edit the profile first. Keep each file under 16 KiB.",
    "먼저 프로필을 편집하세요. 파일당 16 KiB 미만으로 유지하세요.",
  ],
  ["Unknown memory proposal.", "알 수 없는 기억 제안입니다."],
  ["Proposal changed or already reviewed.", "제안이 변경되었거나 이미 검토한 제안입니다."],
  ["Choose a folder before selecting a project.", "프로젝트 선택 전에 폴더를 선택하세요."],
  ["Project storage must be outside the vault.", "프로젝트 저장소를 보관함 밖에 두세요."],
  ["Unsafe project storage permissions.", "프로젝트 저장소 권한이 안전하지 않습니다."],
  [
    "Project settings are unreadable. Work with this project is on hold.",
    "설정을 읽을 수 없어 프로젝트 작업을 보류합니다.",
  ],
  ["Unknown project. Create it first.", "없는 프로젝트입니다. 먼저 생성하세요."],
  ["Unsafe project settings file.", "안전하지 않은 프로젝트 설정 파일입니다."],
  ["Project settings are too large.", "프로젝트 설정이 너무 큽니다."],
  [
    "This project changed since you opened it. Reload it before editing.",
    "프로젝트를 연 뒤 변경되었습니다. 편집 전에 다시 여세요.",
  ],
  ["Choose a visible folder inside the vault.", "보관함 안에서 숨겨지지 않은 폴더를 선택하세요."],
  ["Project storage is unavailable.", "프로젝트 저장소를 사용할 수 없습니다."],
  ["A project with this name already exists.", "같은 이름의 프로젝트가 이미 있습니다."],
  [
    "This note is excluded from the project. Include it first.",
    "프로젝트에서 제외된 노트입니다. 먼저 포함하세요.",
  ],
  ["Choose an example you wrote yourself.", "직접 작성한 예시를 선택하세요."],
  [
    "Choose one code folder, not a home, profile or system root.",
    "홈·프로필·시스템 루트가 아닌 코드 폴더 하나를 선택하세요.",
  ],
  [
    "Several projects use this code folder. Choose one by name.",
    "여러 프로젝트가 이 코드 폴더를 사용합니다. 이름으로 선택하세요.",
  ],
  ["Unsafe project settings.", "프로젝트 설정이 안전하지 않습니다."],
  ["Use Node 24 for public URL filtering.", "공개 URL 필터에는 Node 24를 사용하세요."],
  ["HTTPS downgrade declined.", "HTTPS에서 보안 수준이 낮은 연결로 전환하지 않았습니다."],
  [
    "Expected a public text document no larger than 2 MiB.",
    "2 MiB 이하의 공개 텍스트 문서가 필요합니다.",
  ],
  ["Too many redirects while following this source.", "이 출처의 리디렉션이 너무 많습니다."],
  [
    "Unable to read this source. Check connectivity, encoding and size. Private addresses are blocked.",
    "원문을 읽지 못했습니다. 연결·인코딩·크기를 확인하세요. 비공개 주소는 차단됩니다.",
  ],
  [
    "Could not extract this page. Try the original text instead.",
    "페이지를 추출하지 못했습니다. 원문 텍스트를 입력하세요.",
  ],
  [
    "No readable article found. This page may require JavaScript or a login.",
    "읽을 수 있는 문서가 없습니다. JavaScript 또는 로그인이 필요할 수 있습니다.",
  ],
  [
    "Use a short public topic or one HTTP(S) URL without credentials.",
    "짧은 공개 주제 또는 인증 정보 없는 HTTP(S) URL 하나를 입력하세요.",
  ],
  [
    "Both topic searches failed. Check your connection or enter a public URL.",
    "두 주제 검색 모두 실패했습니다. 연결을 확인하거나 공개 URL을 입력하세요.",
  ],
  ["Knowledge configuration changed.", "지식 설정이 변경되었습니다."],
  ["Rule or template changed.", "규칙 또는 템플릿이 바뀌었습니다."],
  ["Enter a complete HTTP(S) source URL.", "완전한 HTTP(S) 원문 URL을 입력하세요."],
  [
    "Use a public HTTP(S) URL without credentials, signed parameters or custom ports.",
    "인증 정보·서명된 매개변수·사용자 지정 포트가 없는 공개 HTTP(S) URL을 사용하세요.",
  ],
  [
    "A folder was expected. Symbolic links are not accepted.",
    "폴더가 필요합니다. 심볼릭 링크는 허용되지 않습니다.",
  ],
  ["Invalid directory.", "폴더가 올바르지 않습니다."],
  ["The destination contains a link or a file.", "대상에 링크나 파일이 있습니다."],
  ["Destination outside the vault.", "대상이 보관함 밖에 있습니다."],
  ["Expected a regular file within the size limit.", "크기 제한 이내의 일반 파일이 필요합니다."],
  ["The file changed while reading. Retry.", "읽는 도중 파일이 바뀌었습니다. 다시 시도하세요."],
  ["Refusing to replace a link or a directory.", "링크나 폴더는 교체하지 않습니다."],
  ["Choose a completed turn with its original ID.", "원래 ID로 완료한 질문을 선택하세요."],
  [
    "Select the original local project. Hosts require fixed approval.",
    "원래 로컬 프로젝트를 선택하세요. 호스트는 고정 승인이 필요합니다.",
  ],
  ["Original conversation or project unavailable.", "원래 대화나 프로젝트를 사용할 수 없습니다."],
  ["Original turn changed or missing.", "원래 질문과 답변이 바뀌었거나 없습니다."],
  ["Select the original completed composition and project.", "원래 완성된 글과 프로젝트를 선택하세요."],
  ["Style access or original changed.", "문체 접근 권한이나 원문이 바뀌었습니다."],
  ["Source bytes or passage changed.", "원문 데이터나 구절이 바뀌었습니다."],
  ["Source passage unavailable.", "원문 구절을 사용할 수 없습니다."],
  ["Incomplete or redacted original.", "원문이 불완전하거나 일부가 가려졌습니다."],
  [
    "Review the original preview and confirm interactively.",
    "원래 미리보기를 검토하고 직접 확인하세요.",
  ],
  ["Save preview changed. Review again.", "저장 미리보기가 변경되었습니다. 다시 검토하세요."],
  [
    "Note not found or outside the authorized vault.",
    "노트를 찾을 수 없거나 허용된 보관함 밖에 있습니다.",
  ],
  ["Vault directory changed while scanning.", "검사 중 보관함 폴더가 변경되었습니다."],
  ["Invalid local embedding.", "로컬 임베딩이 올바르지 않습니다."],
  [
    "Specify a local embedding provider, model and dimension.",
    "로컬 임베딩 제공자·모델·차원을 지정하세요.",
  ],
  ["Invalid section size.", "구역 크기가 올바르지 않습니다."],
  ["Embedding input changed.", "임베딩 입력이 변경되었습니다."],
  ["Invalid search mode or limit.", "검색 방식 또는 제한이 올바르지 않습니다."],
  ["Use retrieveAsync for loopback embeddings.", "루프백 임베딩에는 retrieveAsync를 사용하세요."],
  ["No local embedding adapter configured.", "로컬 임베딩 어댑터를 설정하지 않았습니다."],
  [
    "Expected a private workspace embedding.json outside the vault.",
    "보관함 밖의 비공개 작업 공간에 embedding.json이 필요합니다.",
  ],
  ["Invalid loopback embedding configuration.", "루프백 임베딩 설정이 올바르지 않습니다."],
  [
    "Embedding configuration changed. Rebuild the index.",
    "임베딩 설정이 바뀌었습니다. 색인을 다시 만드세요.",
  ],
  [
    "Unexpected local embedding model or batch length.",
    "로컬 임베딩 모델이나 묶음 크기가 예상과 다릅니다.",
  ],
  ["Invalid local embedding batch index.", "로컬 임베딩 묶음 번호가 올바르지 않습니다."],
  ["Local embedding request or response failed.", "로컬 임베딩 요청 또는 응답에 실패했습니다."],
  ["Original composition unavailable or changed.", "원래 글을 사용할 수 없거나 변경되었습니다."],
  ["Use more characters of the run ID.", "실행 ID를 더 길게 입력하세요."],
  [
    "Verification evidence changed during this request. Retry it.",
    "요청 중 검증 근거가 바뀌었습니다. 다시 시도하세요.",
  ],
  [
    "Access to a selected note changed during this request. Retry it.",
    "요청 중 선택한 노트의 접근 권한이 바뀌었습니다. 다시 시도하세요.",
  ],
  ["No persistent work session available.", "저장된 작업 세션이 없습니다."],
  [
    "No interrupted work found. See ata history for run IDs.",
    "중단된 작업이 없습니다. ata history에서 실행 ID를 확인하세요.",
  ],
  [
    "Only interrupted or failed work can be retried.",
    "중단되거나 실패한 작업만 다시 시도할 수 있습니다.",
  ],
  [
    "Resume requires the original project. Start a new question instead.",
    "재개하려면 원래 프로젝트가 필요합니다. 새 질문을 시작하세요.",
  ],
  [
    "The GitHub release is missing stable release metadata.",
    "GitHub 릴리스에 안정 버전 정보가 없습니다.",
  ],
  [
    "No verifiable ata.tgz is available for this release. Nothing was installed.",
    "검증 가능한 ata.tgz가 없어 설치하지 않았습니다.",
  ],
  [
    "Release size or SHA-256 mismatch. Nothing was installed.",
    "릴리스 크기 또는 SHA-256이 달라 설치하지 않았습니다.",
  ],
  ["Ambiguous global installation ownership.", "전역 설치의 소유자를 확인할 수 없습니다."],
  [
    "Cannot update with ambiguous PATH: ata or ataraxia resolves to another installation. Remove competing global commands from PATH before updating.",
    "PATH에서 ata 또는 ataraxia가 다른 설치를 가리킵니다. 중복 명령을 제거하고 업데이트하세요.",
  ],
  [
    "Unable to check GitHub Releases. Try again later.",
    "GitHub 릴리스를 확인하지 못했습니다. 나중에 다시 시도하세요.",
  ],
  [
    "GitHub could not deliver the stable artifact. Nothing was installed.",
    "GitHub에서 안정 버전 파일을 받지 못해 설치하지 않았습니다.",
  ],
  [
    "The installed version, manager, or prefix changed. Restart Ataraxia before trying again.",
    "설치 버전·관리 도구·경로가 바뀌었습니다. Ataraxia를 다시 시작하세요.",
  ],
  [
    "Check updates.json or reset automatic updates with ata update --disable.",
    "updates.json을 확인하거나 ata update --disable로 자동 업데이트를 초기화하세요.",
  ],
  [
    "Choose an existing line and a count between 1 and 200.",
    "기존 줄과 1~200 사이의 개수를 선택하세요.",
  ],
  [
    "Stopped. Use ata resume to retry interrupted work.",
    "중단했습니다. ata resume으로 작업을 재시도하세요.",
  ],
  [
    "Permission denied. Check the vault and Ataraxia home permissions.",
    "권한이 없습니다. 보관함과 Ataraxia 프로필의 권한을 확인하세요.",
  ],
  [
    "Path not found. Check your vault and file name.",
    "경로가 없습니다. 보관함과 파일 이름을 확인하세요.",
  ],
  [
    "This item is busy. Try again after the current operation finishes.",
    "사용 중입니다. 진행 중인 작업이 끝난 뒤 다시 시도하세요.",
  ],
  ["There is no space left on the device.", "기기에 저장 공간이 부족합니다."],
  [
    "Operation failed. Run ata doctor to check configuration and permissions.",
    "작업이 실패했습니다. ata doctor로 설정과 권한을 확인하세요.",
  ],
  [
    "Invalid arguments. Run ata --help for usage.",
    "인수가 올바르지 않습니다. ata --help로 사용법을 확인하세요.",
  ],
  [
    "Enter an Aside request without credentials (up to 4000 characters).",
    "인증 정보를 빼고 4000자 이내로 Aside에 요청하세요.",
  ],
  [
    "Use a message without credentials, up to 16,000 characters.",
    "인증 정보 없이 16,000자 이내로 입력하세요.",
  ],
  ["Use a short preference without credentials.", "인증 정보 없이 선호 사항을 짧게 입력하세요."],
  [
    "Enter a question without credentials (up to 4000 characters).",
    "인증 정보를 빼고 4000자 이내의 질문을 입력하세요.",
  ],
  [
    "Choose another model with /model before sending the draft.",
    "초안을 보내기 전에 /model에서 다른 모델을 선택하세요.",
  ],
  [
    "Automatic updates enabled for normal terminal launches.",
    "터미널 시작 시 자동 업데이트를 켰습니다.",
  ],
  ["Automatic updates disabled.", "자동 업데이트를 껐습니다."],
  [
    "Source excerpts only. Choose a model with ata model for synthesis.",
    "원문 발췌만 표시합니다. 답변을 종합하려면 ata model로 모델을 선택하세요.",
  ],
  [
    "No matching evidence. Try a shorter query or another source.",
    "일치하는 근거가 없습니다. 검색어를 줄이거나 다른 출처를 사용하세요.",
  ],
  [
    "Index limit reached. Narrow the vault to search the remaining files.",
    "색인 한도에 도달했습니다. 나머지 파일을 검색하려면 보관함 범위를 줄이세요.",
  ],
  [
    "Access still denied. Sign in with another account.",
    "접근이 계속 거절됩니다. 다른 계정으로 로그인하세요.",
  ],
]);
const patterns: readonly [RegExp, string][] = [
  // Reasons Senpi gives when it cannot copy.
  [
    /^Clipboard unavailable: text exceeds the OSC 52 size limit$/,
    "터미널로 보내기에는 글이 너무 깁니다.",
  ],
  [/^Clipboard unavailable: install (.+)$/, "클립보드를 사용할 수 없습니다. 필요한 프로그램: $1"],
  [/^Clipboard unavailable$/, "클립보드를 사용할 수 없습니다."],
  [/^(.*)Unclosed template frontmatter\.$/, "$1템플릿 속성 영역이 닫히지 않았습니다."],
  [/^(.*)Malformed template frontmatter\.$/, "$1템플릿 속성 형식이 올바르지 않습니다."],
  [/^(.+): Template default conflict: (.+)$/, "$1: 템플릿 기본값 충돌: $2"],
  [
    /^Publication interrupted\. Inspect recovery operation (.+) before retrying\.$/,
    "게시가 중단됐습니다. 다시 시도하기 전에 복구 작업 $1을 확인하세요.",
  ],
  [/^Draft held: (.+)$/, "보류된 초안: $1"],
  [/^Provide (.+) before saving\.$/, "저장 전에 $1을 입력하세요."],
  [
    /^Check (.+): inaccessible or unsafe file\.$/,
    "$1 확인 필요: 접근할 수 없거나 안전하지 않은 파일입니다.",
  ],
  [/^Check (.+): invalid YAML\.$/, "$1 확인 필요: YAML 형식 오류입니다."],
  [/^Check (.+): invalid rule document\.$/, "$1 확인 필요: 올바른 규칙 문서가 아닙니다."],
  [/^Check (.+): types\.(.+) must be (.+)\.$/, "$1 확인 필요: types.$2의 유형은 $3이어야 합니다."],
  [/^Check (.+) \(ambiguous mapping\)\.$/, "$1 확인 필요: 매핑이 모호합니다."],
  [/^Check (.+) \(invalid constraint\)\.$/, "$1 확인 필요: 제약 조건이 올바르지 않습니다."],
  [/^Check (.+): (\S+)\.$/, "$1의 $2 항목을 확인하세요."],
  [/^Check config\.yaml: knowledge(.*)\.$/, "config.yaml의 knowledge$1 항목을 확인하세요."],
  [/^Choose a search mode: (.+)\.$/, "검색 방식을 선택하세요: $1."],
  [
    /^Sign in first with ata login (.+) or configure this Senpi provider\.$/,
    "먼저 ata login $1로 로그인하거나 Senpi 제공자를 설정하세요.",
  ],
  [/^Use a JSON object for (.+)\.$/, "$1에 JSON 객체를 지정하세요."],
  [/^Choose a number from 1 to (\d+)\.$/, "1에서 $1 사이의 숫자를 선택하세요."],
  [/^Invalid grant(.*)\.$/, "올바르지 않은 권한 설정입니다$1."],
  [
    /^Invalid project (.+?)\. Use short visible values without credentials\.$/,
    "프로젝트 $1 설정 오류입니다. 인증 정보 없이 짧고 읽을 수 있는 값을 입력하세요.",
  ],
  [/^Choose a passage of up to (\d+) characters\.$/, "$1자 이하의 구절을 선택하세요."],
  [
    /^Source returned HTTP (\d+).*$/,
    "출처에서 HTTP $1을 반환했습니다. 공개 URL을 확인하거나 나중에 다시 시도하세요.",
  ],
  [/^Local embedding request failed (\(HTTP \d+\))\.$/, "로컬 임베딩 요청에 실패했습니다 $1."],
  [/^Skill not found: (.+)$/, "스킬을 찾을 수 없습니다: $1"],
  [
    /^Skill (.+) must be your own regular file.*$/,
    "스킬 $1은 본인 소유이며 다른 사람이 수정할 수 없는 일반 파일이어야 합니다.",
  ],
  [/^Skill (.+) is empty\.$/, "스킬 $1이 비어 있습니다."],
  [/^Choose up to (\d+) skills\.$/, "스킬을 최대 $1개 선택하세요."],
  [
    /^Skill (.+) is not approved in its current form.*$/,
    "스킬 $1의 현재 내용은 승인되지 않았습니다. 먼저 검토하세요.",
  ],
  [
    /^Cancelled\. Retry explicitly with ata resume (.+)\.$/,
    "중단했습니다. ata resume $1 명령으로 다시 시도하세요.",
  ],
  [
    /^Time limit reached\. Retry explicitly with ata resume (.+)\.$/,
    "시간이 초과됐습니다. ata resume $1 명령으로 다시 시도하세요.",
  ],
  [
    /^Resume requires the original model (.+?)\. Select it.*$/,
    "원래 모델 $1을 직접 선택하거나 로컬에서 새 질문을 시작하세요.",
  ],
  [/^Unable to check GitHub Releases (\(HTTP \d+\))\.$/, "GitHub 릴리스를 확인할 수 없습니다 $1."],
  [/^Unexpected (.+) version\.$/, "예상하지 못한 $1 버전입니다."],
  [
    /^Could not verify an updated (.+?) installation\..*then run `(.+)`\..*$/,
    "$1 설치를 확인하지 못했습니다. ata --version과 ataraxia --version을 확인하고 설치 경로 권한을 수정한 뒤 `$2`를 실행하세요. 권한 상승을 시도하지 않았습니다.",
  ],
  [/^Automatic updates on · (.+)$/, "자동 업데이트 켜짐 · $1"],
  [/^Automatic updates off · (.+)$/, "자동 업데이트 꺼짐 · $1"],
  [/^Ataraxia (.+) available\. Run ata update\.$/, "Ataraxia $1 사용 가능 · ata update로 설치하세요."],
  [/^Ataraxia (.+) is current\.$/, "Ataraxia $1은 최신 버전입니다."],
  [
    /^Updated Ataraxia (.+)\. Run ata to open the new version\.$/,
    "Ataraxia $1 업데이트 완료. ata로 새 버전을 여세요.",
  ],
  [
    /^(\d+) unreadable or oversized notes skipped\.$/,
    "읽을 수 없거나 너무 큰 노트 $1개를 건너뛰었습니다.",
  ],
  [
    /^(\d+) style examples changed since approval and were not used\.$/,
    "승인 후 변경된 문체 예문 $1개를 제외했습니다.",
  ],
  [/^(\d+) pinned notes could not be read\.$/, "고정 노트 $1개를 읽지 못했습니다."],
  [
    /^(\d+) quotations or links do not match the evidence exactly\.$/,
    "인용 또는 링크 $1개가 근거와 일치하지 않습니다.",
  ],
  [
    /^ata would commit this note and never push\. This repository has remotes (.+), and another tool.*$/,
    "ata는 커밋만 하고 푸시하지 않습니다. 원격 저장소 $1에 다른 도구가 나중에 푸시할 수 있습니다. Git 사용 전 이 위험에 명시적으로 동의하세요.",
  ],
  [
    /^ata would commit this note and never push\. No remote was found, and another tool.*$/,
    "ata는 커밋만 하고 푸시하지 않습니다. 현재 원격 저장소가 없어도 나중에 다른 도구가 푸시할 수 있습니다. Git 사용 전 이 위험에 명시적으로 동의하세요.",
  ],
];
function providerReason(message: string) {
  const match = /^No complete response from (\S+)\. (.+)$/.exec(message);
  if (!match) return;
  const [, provider, detail = ""] = match;
  const retry = detail.match(/Try again in (\d+)s \(([^)]+)\)\.$/);
  const suffix = retry ? ` ${retry[1]}초 후 (${retry[2]}) 다시 시도하세요.` : "";
  const reasons: readonly [RegExp, string][] = [
    [
      /^This model is unavailable/,
      "이 계정에서는 이 모델을 쓸 수 없습니다. /model에서 다른 모델을 선택하고 초안을 다시 보내세요.",
    ],
    [/^Rate limit/, "요청 한도 초과(429). 기다리거나 사용 한도를 확인하세요."],
    [/^Time limit/, "시간을 초과했습니다. 요청을 줄여 다시 시도하세요."],
    [
      /^Service unavailable/,
      `서비스 오류 ${detail.match(/\(\d+\)/)?.[0] ?? ""}. 나중에 다시 시도하세요.`,
    ],
    [/^Network error/, "네트워크 오류입니다. 연결을 확인하고 다시 시도하세요."],
    [
      /^(Refresh refused|Access denied)/,
      `인증 거절(401). ata login ${provider} 또는 /login으로 다시 로그인하세요.`,
    ],
    [/^Check provider/, "서비스 상태와 모델 설정을 확인하세요."],
  ];
  return `${provider}에서 응답을 완료하지 못했습니다. ${reasons.find(([pattern]) => pattern.test(detail))?.[1] ?? "다시 시도하세요."}${suffix}`;
}
export function koreanError(message: string) {
  if (message.startsWith("Conversation deleted. Remaining:")) {
    const items = [
      message.includes("draft and queue") ? "초안과 대기열" : "",
      message.includes("index") ? "색인" : "",
      message.includes("open marker") ? "열림 표시" : "",
      message.includes("cleanup marker") ? "정리 표시" : "",
    ].filter(Boolean);
    return `대화를 삭제했습니다. 남은 항목: ${items.join(", ")}. /delete retry로 정리를 마치세요.`;
  }
  const fixed = messages.get(message);
  if (fixed) return fixed;
  if (message.startsWith("Invalid config.yaml •"))
    return `${message.split(" (v1)")[0]?.replace("Invalid config.yaml", "config.yaml 설정 오류")} (v1). defaults/config.yaml 예시를 확인하세요.`;
  const reason = providerReason(message);
  if (reason) return reason;
  for (const [pattern, ko] of patterns) if (pattern.test(message)) return message.replace(pattern, ko);
  return message;
}
