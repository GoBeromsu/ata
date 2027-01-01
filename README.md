# Ataraxia

Chat in your terminal. Ask ordinary questions directly, or ask about your Markdown notes when you need them. Citations are optional in chat.

![A Korean conversation with a local model about a sample study. Both answers cite the original note.](docs/images/chat.png)

## Start

Install with Node.js 24.15+ and npm on macOS or Linux. Run `ata` or `ataraxia` in a folder of Markdown files.

```sh
npm install --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz
ata
```

Use `/login` to connect a provider through Senpi, then choose a model. **Enter** selects it and remembers it for every folder and restart. **Ctrl+S** also saves the current folder as your default. `--model` and `/model off` apply to one session; `ata model off` clears the remembered model. `ata .` explicitly opens the current folder.

The reasoning effort you choose with **Shift+Tab** or `/thinking` is remembered the same way, also for `ata -p`, `ask`, `compose`, `verify` and `research`. The status line shows the level that will be sent. If a model does not support your level, ata uses that model's default and keeps your choice for the others. A reopened chat keeps the effort of its last turn. A question that failed keeps its level until you choose another one. The latest choice then applies to every unanswered question of the chat, whichever model it failed on. An effort chosen while `--model` is in use lasts for that session.

A question asked in any folder, in the terminal or with `ata -p`, can send relevant excerpts to the remembered model's provider. Opening ata sends it nothing. To keep a folder local, start with `ata --local`. `/search` needs no account.

Alternatively, install with `bun add --global --ignore-scripts https://github.com/GoBeromsu/ata/releases/latest/download/ata.tgz`. Node is still required to run the CLI. Updates require both commands on PATH pointing to the same global npm installation or standard `~/.bun` installation. Remove competing installations before updating.

If access expires, choose **Sign in** or **Not now**. For browser sign-in, ata opens the page only after you choose to sign in. On SSH, use the manual link. Your question stays in the editor. Signing in sends nothing: press **Enter** to send it. Your first question stays in the same conversation even if you sign in with a different account. If the conversation already has history, you can keep it or send just the question in a new chat. If ata cannot verify the account, **Keep the draft** is selected by default. **Continue this chat** shares the history for that message only.

### Saved accounts

`/accounts` shows the current provider's accounts. **✓** marks the one ata uses. **Enter** selects, **Ctrl+R** saves a name in your private ata profile until sign-out, and **Esc** cancels. Choose **Add an account** to sign in. Use `/accounts <provider>` for another provider. Your choice does not move Senpi's pin, send your draft or resume a queue.

If the account changed elsewhere, ata holds the request and shows the new account. Check it before pressing **Enter** again. A missing choice opens the account list instead of silently switching. A conversation with history still requires the usual confirmation. **Sign in again** means a renewal was refused, not just that a short-lived token reached its renewal time.

On your own screen, ata shows the account number, then the plan and email when available. The email may be shortened. Otherwise look for the sign-in date or the date first seen. Token claims are display hints only. ata does not save those hints. It keeps your names, numbers and first-seen dates in `accounts.json`, tied to the account identity or login ID. Signing out a different account does not renumber yours. If another sign-in replaces your choice, choose again with `/accounts`.

If you press **Enter** before the account appears, ata shows **Checking the account**. **Esc** cancels and keeps the question. Once the account is on screen, ata sends immediately if it matches the last account used with this provider, or if there is no previous use and only one account. A different account, or several accounts without a previous use, requires another **Enter**. If there is no clear choice, pick one first.

Some providers change a shared login ID when you add another account. While running, ata can keep names and choices for unchanged keys or token pairs by comparing them in memory. If ata was closed during the change, or the tokens changed too, a provider without an independent identity or slot login ID may require you to choose and name the account again. ata does not save keys, tokens or their fingerprints in its profile.

If `accounts.json` is damaged, `/accounts`, `/login` and `ata login` move it to `accounts.json.broken-…` and start a fresh file. A damaged name alone is ignored. A permissions error does not trigger a reset.

A misspelt provider stays editable with a suggestion. After a provider name only `--api-key` belongs on the `/login` line. Other arguments, including short keys, are discarded, not saved as drafts. Enter keys only at the masked prompt.

`/login <provider>` offers to keep the current account, add another or sign out. While waiting for browser sign-in, **Ctrl+U** reveals the full link (**PgUp/PgDn** for long links), **Ctrl+B** opens it and **Ctrl+Y** copies it. Treat the link as private.

Enter API keys only at the masked prompt. Where supported, ata requests the model list once, without notes or messages. Retrieving the list does not verify chat access. A 401 rejects the key before storage. **Key saved (not checked)** means the result was inconclusive, including a 403 or redirect.

`/logout [provider]` signs out the active account. To remove another, press **Delete** on its row in `/accounts`. **Keep** is the default. Confirming removes the sign-in for other Senpi programs too and clears a pin on that account. Keys from the environment or `models.json` must be removed at their source.

Outside chat, use `ata account [provider]`, `ata account --json` (numbers instead of private labels), or `ata logout [provider]` in an interactive terminal. `ata login` offers to keep an existing account first. Shell requests to a model, including `ata -p` and `ata ask`, report a changed destination on stderr using the provider and account number, not private labels. First use is silent. A read-only profile can still send but may not remember the last destination.

## In a conversation

| Action                                    | Keys                                                                                                           |
| ----------------------------------------- | -------------------------------------------------------------------------------------------------------------- |
| Switch model or reasoning effort          | **Ctrl+L** or `/model` · **Shift+Tab** or `/thinking`                                                          |
| Start a side conversation, even mid-reply | `/btw …` · **Ctrl+T** switches either way · **Esc** returns from an empty side editor                          |
| Clear and recall text                     | **Esc** twice within 800 ms or **Ctrl+C** · **↑** brings it back                                               |
| Find an earlier prompt                    | **Ctrl+P** or `/prompts` · type to filter · **Enter** recalls without sending                                  |
| Find text in the conversation             | `/find words` or **Ctrl+F** on empty input · **Enter** older · **↑** or **Shift+Enter** newer · **Esc** bottom |
| Read earlier messages                     | **PgUp/PgDn**, wheel (three rows), **Ctrl+Home/End** · drag to copy selected text                              |
| Undo an edit                              | **Ctrl+-** or **Ctrl+_**                                                                                       |
| Start a new line                          | **Shift+Enter**, **Option+Enter** or **Ctrl+J** (use Ctrl+J if Shift+Enter sends)                              |
| Cut to the end of the line and restore it | **Ctrl+K** · **Ctrl+Y**                                                                                        |
| Move to line start or end                 | **Home/End** · with **Ctrl** or empty input, scroll the conversation                                           |
| Suspend and return in a job-control shell | **Ctrl+Z** · `fg`                                                                                              |
| Copy an answer, code or the conversation  | `/copy` · `/copy 2` the one before · `/copy code` the last code block · `/copy all` the conversation           |
| Inspect citations and usage               | **Ctrl+O** · `/read 1` previews · `/open 1` opens in the system editor                                         |
| Start fresh or return to a chat           | `/new` · **Ctrl+R** or `/sessions`                                                                             |
| Stop a reply or retry it                  | **Esc** · `/resume`                                                                                            |
| Edit waiting messages                     | **↑** with empty input takes back the newest. **Alt+↑/↓** opens the queue.                                     |
| Stop and send the next waiting message    | **Ctrl+N**                                                                                                     |
| See commands or exit                      | `/` · **Ctrl+D** or `/quit` · **Ctrl+C** twice within two seconds on empty input                               |

`/copy` copies the Markdown as it was written: a chat reply, or the `/ask` or `/compose` result on screen, without the question and the source list. Answers and code blocks are counted from the end, so `/copy 2` is the answer before the last and `/copy code 2` the code block before the last. Copied code is what its frame shows, as it was written, with its tabs and indentation. Code in an answer you stopped counts too. `/copy all` quotes each question and adds each answer. Every copy reports its number of characters. Over SSH or without a desktop clipboard, ata can only ask your terminal to copy, so paste to check. If no clipboard works, or the text is too long for the terminal, ata saves it to `copied/last.md` in its private folder (readable only by you, replaced by the next copy) and shows the path.

`/copy`는 답변을 원문 그대로 복사합니다. 답변과 코드 블록은 끝에서부터 셉니다. `/copy 2`는 마지막 앞의 답변, `/copy code`는 마지막 코드 블록, `/copy code 2`는 그 앞 블록, `/copy all`은 대화 전체입니다. 복사할 때마다 글자 수를 알려 줍니다. 클립보드를 쓸 수 없거나 터미널로 보내기에 너무 길면 비공개 폴더의 `copied/last.md`에 저장하고 경로를 보여 줍니다.

### Reading answers

Code blocks have a frame, a language label and syntax colors for dark and light terminals. Indentation is kept, a tab is three columns wide, and a line too long for the screen continues under its own indentation after a `┆` mark, inside lists and quotes too. Links are terminal hyperlinks that carry the full address however the text wraps. Only `http` and `https` addresses open, and a user and password in an address are never written to the terminal. When a label contains an address or domain name and leads to another site, the label opens nothing and the real address follows it. Terminals without hyperlink support show the address as text. Lines break at spaces, in Korean too, and a table that cannot fit without cutting words is shown as one record per row.

코드 블록은 테두리와 언어 이름, 구문 색으로 표시하고 들여쓰기를 그대로 둡니다. 화면보다 긴 줄은 `┆` 표시 뒤에 같은 들여쓰기로 이어집니다. 링크는 줄이 바뀌어도 전체 주소로 열리는 터미널 하이퍼링크이며 `http`와 `https`만 엽니다. 이름이 가리키는 사이트와 실제 주소가 다르면 실제 주소를 함께 보여 줍니다. 하이퍼링크를 지원하지 않는 터미널에서는 주소를 글로 보여 줍니다. 줄은 띄어쓰기에서만 바뀌고, 너무 넓은 표는 행마다 항목: 값 형태로 보여 줍니다.

### Long conversations

Chat remembers what you and the assistant said, not the notes a tool returned. Editing, moving, renaming or deleting a note does not change that conversation. Side chats receive the conversation without tool results. While a path is excluded, ata leaves out answers that read it directly. Later answers can still mention the same information.

일반 대화에서는 인용이 필수가 아닙니다. 노트가 필요할 때만 검색하며, 이전 검색 결과를 다음 질문에 붙이지 않습니다. 노트를 수정·이동·삭제하거나 이름을 바꿔도 대화와 요약은 그대로입니다. 별도 대화에도 노트에 관한 답변을 공유합니다. 경로를 제외한 동안에는 해당 노트를 직접 읽은 답변만 빼고 이후 답변은 유지합니다.

Drag across more than one cell to copy the original text, including code indentation. A click or double-click does not copy. A confirmed copy shows the character count. / 한 칸을 넘어 드래그하면 코드 들여쓰기를 포함한 원문을 복사합니다. 클릭이나 더블클릭으로는 복사하지 않으며, 복사가 확인되면 글자 수를 표시합니다.

**Ctrl+O** expands messages over 12 lines and shows usage and context details. Folding does not shorten what you send. While reading earlier turns, **New output** means a reply has arrived below. Type to follow it. **Ctrl+F** still moves right when there is text in the editor.

Drag to copy part of the conversation through the same clipboard path as `/copy`. For the terminal's own selection, drag with **Fn** in Terminal.app, **Option** in iTerm2, **Option** in VS Code after enabling `terminal.integrated.macOptionClickForcesSelection`, or usually **Shift** elsewhere.

When the next main-chat request is estimated to exceed 80% of the model window, ata asks the same model and account to summarize older eligible turns. `/compact` asks now. Both keep a recent tail of up to 40% of the window, subject to space for the question. If nothing is older, `/compact` makes no summary request. **Esc** cancels. Summary calls use tokens. `/summary` opens the saved summary without sending anything. The divider identifies the covered turns. A summary is background, not a source or a quotation. Side chats never compact the main chat.

If an update fails, ata explains why, keeps the last valid summary and shortens only later turns as needed. Automatic updates wait five more turns; `/compact` retries immediately. A completed summary survives a failed answer. A summary covering an excluded answer is not reused. Originals stay on disk; ata 0.5.0 ignores the extra summary entries and uses its own history limit.

**긴 대화** · 빈 입력란에서 **Ctrl+F** 또는 `/find 검색어`로 대화를 찾습니다. **Enter**는 이전 결과, **↑**나 **Shift+Enter**는 다음 결과, **Esc**는 맨 아래로 이동합니다. 휠은 세 줄씩 이동합니다. 드래그하면 `/copy`와 같은 방식으로 선택한 글을 복사합니다. 터미널 자체 선택은 Terminal.app에서 **Fn**, iTerm2에서 **Option**, VS Code에서 `terminal.integrated.macOptionClickForcesSelection`을 켠 뒤 **Option**, 그 외에는 보통 **Shift**를 누르고 드래그하세요. **Ctrl+O**로 12줄을 넘는 메시지를 펼칩니다.

다음 요청이 문맥의 80%를 넘을 것으로 예상되면 같은 계정과 모델로 이전 대화를 요약합니다. `/compact`도 문맥의 최대 40%에 해당하는 최근 대화를 그대로 두고, 더 오래된 대화가 없으면 요청하지 않습니다. **Esc**로 중단하고 `/summary`로 저장된 요약을 확인하세요. 요약에도 토큰이 듭니다. 실패하면 원인을 알리고 유효한 기존 요약을 유지하며, 다섯 차례 대화 후 또는 `/compact`로 다시 시도합니다.

### Editing and recovery

**Ctrl+C** stops a running reply first. **Esc** closes a command list or stops a reply without clearing your text. To type `/new`, `/project`, `/init` or `/quit` over a draft, clear it first with **Ctrl+C**. The next chat keeps your draft. If it has a pending sign-in question or a saved draft, that takes priority; find the other text in **↑** history. Changing models moves a closing side chat's draft to main history.

Use **Tab** to complete a command. Only unique prefixes run automatically. After a typo, move the cursor to edit or type to replace it. You can filter a picker immediately, but press **Enter** after the choice appears. Enter pressed during the switch is never saved for later.

When ata fills the box or opens a list or question, wait half a second from when it appears before pressing **Enter**. Each early press restarts the pause, even if you add text. You can keep typing while a draft loads or a model choice saves. Press **Enter** again when ready; ata never saves a send for later. Your own new message, **↑** recall, sign-in recovery and retrying a failed question need no pause.

**입력과 단축키** · 줄바꿈은 **Shift+Enter**, **Option+Enter** 또는 **Ctrl+J**입니다. Shift+Enter로 전송되는 터미널에서는 Ctrl+J를 쓰세요. **Home/End**는 줄 처음과 끝으로 이동하고, 입력이 비었거나 Ctrl을 함께 누르면 대화를 스크롤합니다. **Ctrl+K**로 줄 끝까지 잘라내고 **Ctrl+Y**로 복원하세요.

`/`로 명령 목록을 열고 **Tab**으로 완성하세요. 후보가 하나일 때만 줄여 쓸 수 있습니다. 오타는 방향키로 고치거나 새로 입력해 바꾸세요. 목록이 열리는 동안 검색어를 입력해도 됩니다. 선택할 항목이 보이면 **Enter**를 누르세요. 전환 중에 누른 Enter로는 전송되지 않습니다.

ata가 입력란에 글을 채우거나 목록이나 질문을 열면 화면에 나타난 뒤 0.5초 기다렸다가 **Enter**를 누르세요. 글을 덧붙여도 마찬가지입니다. 그 전에 Enter를 누르면 그때부터 0.5초를 다시 셉니다. 초안을 불러오거나 모델을 저장하는 동안에도 입력할 수 있습니다. 전송은 준비가 끝난 뒤 **Enter**를 다시 눌러야 합니다. 직접 쓴 새 메시지, **↑**로 불러온 글, 로그인 후 다시 보내는 질문과 실패한 질문은 바로 보낼 수 있습니다.

**Ctrl+C**는 응답 중이면 응답을 멈추고, 그 외에는 입력을 지웁니다. **↑**로 복원할 수 있습니다. 빈 입력란에서 2초 안에 두 번 누르면 종료합니다. **Ctrl+D** 또는 `/quit`은 본 대화 초안을 저장하고 종료합니다. 민감한 입력은 저장되지 않으며 경고 후 한 번 더 확인해야 합니다. 작업 제어가 가능한 셸에서는 **Ctrl+Z**로 일시 중단하고 `fg`로 돌아오세요.

**↑** at the start of the first line recalls the newest prompt. In a recalled prompt, **↑** and **↓** move between screen rows first, including wrapped lines. At the first or last row they browse history. Main and side chats share the current folder and project's questions, cleared text and displaced drafts, including side drafts on exit. Recalling a prompt keeps the displaced draft in history. Press **Enter** again to send.

History is local plain text under the private state directory (`prompts/`, directory 0700, files 0600), never in your notes. It keeps up to 1,000 entries or 8 MiB, whichever fills first. ata sets aside oversized or improperly permissioned files and shows the new filename. `/prompts clear` asks before removing this scope's history, including temporary and quarantined copies, not conversations or saved drafts.

During a reply, **Enter** queues up to 20 messages, oldest first. In the queue, **↑/↓** selects, **Enter** edits, **Delete** removes and **Ctrl+↑/↓** reorders. **Ctrl+Shift+↑/↓** jumps between prompts. Stopping the reply puts waiting messages back before your draft, separated by blank lines. A refused command clears the input; **↑** recalls it.

After a failure or restart the queue pauses. **Enter** on the unchanged failed question retries that turn, even after reopening the chat. A successful retry continues the queue. With empty input, **Enter** sends the next message and continues in order. Editing a note does not stop the queue; a change to the project, access rules or account does.

**Esc** stops a reply except while searching notes, when it cancels only the search. **Ctrl+C** stops the reply. **Ctrl+D** keeps the stopped part when quitting a main chat. The question and visible text stay in order, marked as stopped, in later conversation, side chats and summaries, including after reopening. `/resume` retries the original question instead (`/resume turn <id>` selects a specific one). Its answer replaces the stopped part. Fragments are not saved to notes, and `/copy` still uses the last completed answer.

노트 검색 중 **Esc**는 검색만 멈춥니다. **Ctrl+C**는 답변을 중단하고, **Ctrl+D**로 종료해도 본 대화의 중단된 부분은 남습니다. `/resume`으로 다시 시도하면 새 답변이 중단된 부분을 대신합니다.

The first note lookup in chat builds a local index. Later lookups check for new, changed, removed and excluded notes. Indexes with at least 20,000 notes are released after five idle minutes. There is no separate search deadline; the answer's own time limit still applies. If a lookup fails or you stop it, the model can still answer.

Chat keeps paragraphs around each lookup. A number in prose can link only to a result already returned in that answer. Unknown numbers and brackets in code, links and footnotes are not sources. `/ask`, `/compose`, `/verify` and `/research` still check sources. `/save` labels answers without checked sources. Existing `SOUL.md` and `USER.md` files are not rewritten; older profiles may still request sources or links.

Before showing reply text, chat and `ata -p` retry temporary network errors, timeouts, rate limits and server errors up to three times. Each attempt has its own time limit and account check. **Continue this chat** covers automatic retries of this question only, with the same credential. The waits are 2, 4 and 8 seconds unless the server specifies a delay (minimum one second). Above 60 seconds, ata shows the local retry time instead of retrying. During the countdown **Esc** cancels and **Enter** with empty input retries now. `ata -p` prints one stderr line per retry. Sign-in refusals, rejected models and malformed requests are not retried automatically.

Masked sign-in input never enters history. If a message looks like a secret, ata refuses to send it and returns it to an empty editor. If you are typing when a queued message is refused, your draft stays in place. Use **↑** or **Ctrl+P** to recall the original during this session. The list masks the suspected value. Counts of up to seven digits such as `Budget token: 500.` or `token: 500개` are allowed, but credential labels such as `OTP token: 500` and grouped codes such as `token: 482 913 222` are not. Detection is not foolproof: use only the masked sign-in prompt for credentials.

**Ctrl+D**, `/quit`, `/exit`, SIGTERM and SIGHUP save the main draft and queue separately from transcripts. Reopen that chat with `/sessions` (`ata -c` for the latest), or launch in the same folder and project if there was no chat. Each launch restores the oldest matching draft once, without sending. If sensitive text cannot be saved, repeat **Ctrl+D**, `/quit` or `/exit` to leave anyway. Signals skip confirmation. On exit ata retries a failed history write once without waiting again for a lock. It reports history and draft failures separately. A crash or forced kill can lose unsaved text.

**Ctrl+R** shows titles first. Type immediately to filter this project's titles and messages as they load. **Ctrl+R** in the list edits a title; **Delete** asks before permanent removal, with **Keep** selected. **Ctrl+D** or **Esc** closes one layer. `/rename <title>` and `/delete` act on the open conversation. Deletion includes saved drafts, waiting messages and summaries. Prompt history and saved notes stay. Close other terminals using that chat first. Listing creates no full-text cache; deletion also clears the chat from older `.session-summaries.index` files, which can contain complete messages.

The open list updates as other terminals save conversations. ata skips unreadable lines and preserves the original bytes when you continue. Empty files and newer formats open read-only. Deletion removes the transcript first. If that fails, your saved draft and queue stay. If cleanup fails afterwards, unlock the remaining files and use `/delete retry` in the same project. After provider errors, `isolated/logs/session.log` can retain the conversation ID, model, time and error. An unreadable draft already moved to `.broken-…` has no conversation ID and is not deleted.

**Ctrl+R**로 제목을 먼저 보고 본문을 불러오는 중에도 현재 프로젝트의 대화를 검색할 수 있습니다. 목록에서 **Ctrl+R**은 이름 변경, **Delete**는 영구 삭제 확인입니다. 기본 선택은 **유지**이며 **Ctrl+D** 또는 **Esc**로 한 단계 닫습니다. `/rename 제목`과 `/delete`는 열린 대화에 적용됩니다. 다른 터미널에서 해당 대화를 먼저 닫으세요. 저장된 초안·대기 메시지·요약도 삭제되지만 입력 기록과 저장한 노트는 남습니다. 목록은 본문 색인을 만들지 않으며, 삭제할 때는 전문이 남을 수 있는 구형 `.session-summaries.index`에서도 해당 대화를 지웁니다.

다른 터미널에서 대화를 저장하면 열린 목록도 갱신됩니다. 읽을 수 없는 줄은 건너뛰고 계속 쓸 때도 원본은 보존합니다. 빈 파일과 새 버전 형식은 읽기 전용입니다. 대화 파일을 먼저 삭제하며, 이 단계가 실패하면 저장된 초안과 대기열은 그대로 남습니다. 이후 정리에 실패하면 남은 파일의 잠금을 풀고 같은 프로젝트에서 `/delete retry`를 실행하세요. 제공자 오류 후 `isolated/logs/session.log`에 대화 ID·모델·시각·오류가 남을 수 있습니다. 이미 `.broken-…`으로 분리된 초안은 대화 ID를 알 수 없어 삭제하지 않습니다.

Use `/settings` to choose a model, reasoning effort, account, language, theme or automatic updates. System theme follows the terminal background (dark if unknown). `/status` and `/version` show the same settings and storage paths without contacting an update server. `/language ko` or `/language en` changes the interface immediately. Launch priority: `--lang`, `ATA_LANG`, the saved choice, then the system locale. Language and theme use `appearance.json` in the profile, not new `config.yaml` keys. Version 0.5.0 ignores this file; remove the newer `effort` field before downgrading. Locale values such as `ko_KR.UTF-8` work. Empty values are ignored; an unknown `ATA_LANG` warns and falls back. `-C` is an alias for `--vault`. On exit, paste the printed `ata -r <id> …` command to reopen the same chat, folder and project. No command is printed without a chat or if an argument contains control or formatting characters.

`/settings`에서 모델, 추론 강도, 계정, 언어, 테마와 자동 업데이트를 설정합니다. 시스템 테마는 터미널 배경을 따르며 감지할 수 없으면 어둡게 표시합니다. `/status`와 `/version`으로 서버 연결 없이 설정과 저장 경로를 봅니다. `/language 한국어` 또는 `/language en`은 즉시 적용됩니다. 시작할 때는 `--lang`, `ATA_LANG`, 저장한 언어, 시스템 언어 순입니다. 언어와 테마는 프로필의 `appearance.json`에 저장합니다. 0.5.0은 이 파일을 무시하며, 이전 버전으로 돌아가기 전 `config.yaml`의 `effort`는 제거해야 합니다. `ko_KR.UTF-8` 같은 로케일도 인식합니다. 빈 값은 무시하며 잘못된 `ATA_LANG`은 안내 후 다음 설정을 따릅니다. `-C`는 `--vault`와 같습니다. 종료할 때 표시되는 `ata -r <ID> …` 명령으로 같은 폴더·프로젝트의 해당 대화를 다시 엽니다. 대화가 없거나 인수에 제어·서식 문자가 있으면 명령을 표시하지 않습니다.

## From a conversation to a note

Type `/save` or `적어` as a standalone message to preview the latest completed answer or the current `/compose` draft. For an earlier turn, use **Ctrl+O** to find its ID and type `/save <turn-id>`. Check your words, the quoted passages and the agent's interpretation before choosing **Save**. Cancel is the default. A preview is not a fact check: matching a quote does not verify the model's conclusions.

| In the terminal | What it does |
| --- | --- |
| `/project create paper \| Research` | Limit a project to the `Research` folder |
| `/project paper` · `/project off` | Switch scope and start a new conversation |
| `/search --mode hybrid retrieval` | Combine keyword and link results; inspect the methods with **Ctrl+O** |
| `/pin 1` · `/exclude 2` · `/style 3` | Curate results by number in the selected project. Style examples are not evidence. |
| `/audit` · `/drafts` | Inspect note issues or private drafts |
| `/drafts show 1` · `/drafts recover 1 --fields {"description":"Research note"}` | Review a draft and supply missing facts |
| `/versions` · `/restore 1` | Preview a previous version; `/undo` is for memory, not notes |

Use `ata project pair paper ~/code/paper` to associate a project with a code folder. Use `ata --project paper search "retrieval"` to select it explicitly. Pass the project by name on commands that write. `ata prefer nature.com --project paper` adds a preference for local ranking of public results. `--mode semantic` or `--embedding` opts in to the local server described below; `--local` disallows embedding requests.

`ata edit Note.md --file replacement.md` previews a complete replacement. Body edits also need `--allow-body`. To apply, repeat the command with `--confirm --expect <digest-from-preview>`. To record a single authorized change in Git, add `--git <allowed-path> --git-push-risk` to capture, edit, restore, or draft recovery. For example, `/save --git Sources --git-push-risk` previews a conversation before saving it and committing the new note. On `/note`, put flags before the `|`; everything after it is ordinary text. Review any hooks before allowing them with `--git-hooks`. A partial result means the note and its commit may differ: check `ata versions` before taking another action.

## Connect another agent

By default `ata mcp` serves search and read. For a narrower connection, first review `ata host grant code --allow Research --exclude Research/Private`, repeat with `--confirm`, then configure the host to start `ata mcp --host code`. `ata host revoke code` withdraws the grant. Public research, embeddings and a specific pre-approved capture require separate launch options; consult `ata mcp --help`.

`ata skill show outline` displays a local profile skill. After review, use `ata skill approve outline --expect <digest> --confirm` and select it with `ata --skill outline ask "..."`. Editing the skill requires fresh approval. For an external tool server, see `ata client grant --help`. A local server is an executable program, not a sandbox; only register programs and arguments you trust.

`ata -c` continues the latest conversation. `ata -r` opens the picker. `ata -p "Why was the launch postponed?"` asks once. With a model, `ata -c` can continue that answer. Add `--json` for scripts.

## Your data

- Chat and citations stay in `~/.ata` by folder. The selected provider receives messages, profile instructions and relevant excerpts, and may charge for use. Side conversations use a snapshot of the chat and are never saved to it. `/interview` updates preferences after review.
- Search reads allowed `.md` and `.markdown` files. The disk cache keeps hashes, section positions and optional vectors, not note text. `/research` uses public sources. `/capture` saves an open article with its original bytes and URL. `/aside` invokes the optional local Aside CLI, which can use signed-in browser accounts.
- `ata update` installs a verified GitHub release. `ata update --enable` opts into daily checks on launch. Use `--disable` to stop them.

## Per-folder settings

`ata --json doctor` reports the folder's `state` directory outside the vault. Keep this directory private (0700) and its files owner-only (0600). It holds the local index, project preferences, drafts and recovery records. Do not add it to your vault or publish it. Keep existing `config.yaml` files at version 1.

**Markdown templates.** After `ata init`, set `knowledge: {directory: Forms, rules: rules.yaml}` in the profile's `config.yaml`. These paths are relative to the saved vault. Switching the default vault clears this setting. Do not combine it with a private `capture` policy. Make both inputs visible to the active scope. For example, in `rules.yaml`:

```yaml
types: {status: Text, rating: Number}
templates:
  book:
    folder: Books
    properties:
      status: {required: true, allowed: [reading, finished]}
      rating: {required: true, min: 1, max: 5}
```

Create `Forms/book.md` with YAML frontmatter `status: reading` and a `{{content}}` body. Defaults apply only to new notes. Supply missing values such as `rating` with `--fields '{"rating":4}'`. Other types are `List`, `Checkbox`, `Date`, `DateTime`, and `Tags`; `aliases` and `cssclasses` are lists and `tags` is a tag list. Use `ata --json lint` or `/audit` to inspect issues and template changes without editing notes. A link with no visible target may be outside the active scope. Edits of existing notes under these rules stay in private drafts for manual application because external editors need not respect the lock. Use `/save` on a `/verify` result to review the original evidence before saving.

**Optional metadata policy.** In `state/policy.json`, merge a `capture` section with your existing grants rather than replacing them. For example, for a vault with an `Inbox` folder:

```json
{
  "version": 1,
  "capture": {
    "mode": "ataraxia",
    "templates": {
      "idea": { "folder": "Inbox", "type": "note", "tags": ["idea"] }
    }
  }
}
```

One matching template can be selected automatically. Template layout is advisory. An unresolved required fact, missing mapping or conflicting change can leave a private draft instead of a published note. A held draft is **not** a successful save. Editing dates and authorship are checked separately from the meaning of the text. An audit reports outside changes; it does not rewrite them.

**Optional embeddings.** Set `state/embedding.json` only if you trust a running local server. Replace the example model and dimension with the server's actual values:

```json
{"version":1,"endpoint":"http://127.0.0.1:11434/v1/embeddings","model":"local-name","dimensions":768}
```

Embedding requests send eligible text and the query to that server. A loopback address does not guarantee the server itself stays offline. ata does not download a model. Keyword and link search do not require one.

**History and access.** Restoring an edit requires the stored version to match the current note. Git history is opt-in; a different program can push local commits later. Host grants narrow an MCP connection, not the authority of another process running as your operating-system user. Approve local programs and skills only after reviewing them.

[Releases](https://github.com/GoBeromsu/ata/releases) · [Report a security issue privately](https://github.com/GoBeromsu/ata/security/advisories/new) · [MIT](LICENSE)
