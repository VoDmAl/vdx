# Архитектура CLI

Карта `cli/` — что где лежит и как идёт вызов. Решения и их причины — в
[decisions.md](decisions.md), форматы — в [specs/](specs/), состояние — в
[HANDOFF.md](../HANDOFF.md).

## Вход

`bin/vdx.cjs` и `bin/vdx-mcp.cjs` — запускалки на CommonJS: регистрируют `tsx`
и импортируют `src/index.ts` или `src/mcp-server.ts`. Сборки нет, пакет везёт
исходники TypeScript (`files` в `package.json`: `src`, `rubric`, `bin`), поэтому
`tsx` — зависимость пакета, а не разработки.

Обе начинаются с `bin/node-guard.cjs`: запускалки зовут `env node`, и в проекте,
который закрепил старый node (`.nvmrc` под fnm с `--use-on-cd`, nvm, mise), это
node проекта. Ниже 22 vdx запускается снова на `node` рядом со ссылкой на bin —
том, чей npm её туда положил; node проекта остаётся в PATH для команд, которые
vdx запускает. Такого `node` нет — ошибка называет версию и где её могли
закрепить. Ctrl-C доходит до второго процесса из терминала, SIGTERM и SIGHUP
первый передаёт сам.

`src/index.ts` разбирает аргументы и раздаёт команды:

| Команда | Куда |
|---|---|
| `vdx up\|down\|build\|test\|check\|fix` | `run.ts` проверяет, что задача есть в `mise.toml`, затем `mise run <verb>` |
| `vdx audit` | конвейер аудита (ниже) |
| `vdx init` | `init.ts` |
| `vdx doctor` | `doctor.ts` |
| `vdx publish` | `publish.ts` |
| `vdx push` | `gate.ts` |
| `vdx ai[@host]` | `ai.ts` |
| `vdx move` | `move.ts` (план) → `move-run.ts` (ход, в своём процессе) |
| `vdx clone` | `clone.ts`; `--hook` — `clone-guard.ts`, `worktree-guard.ts` |
| `vdx plugins` | `plugins.ts` → `plugins-scan.ts` |
| `vdx take`, `vdx shelve` | `shelf.ts` → `carryOut` в `move.ts`; своё рядом с клоном — `own.ts` |
| `vdx take --resume` (и `move`, `shelve`) | `move-resume.ts` → `move-run.ts` |

Свой раннер vdx не держит: глаголы исполняет mise (D3).

## Конвейер аудита

```
rubric.ts      сет: YAML → оси, уровни, предикаты (schema 0.3)
manifest.ts    манифест проекта ([_.vdx] в mise.toml, старый [vdx]) и .vdx-overrides.yml
audit.ts       контекст каждой оси: корень или подпакет мета-репо (applies_to)
evaluator.ts   дерево предиката: any_of / all_of / at_least_n_of / not, сахар { has_task: "up" }
predicates.ts  реестр предикатов: факт → true | false | { no } | unknown
facts.ts       чтение проекта: файлы, JSON / YAML / TOML, задачи, стек; кеш на контекст
scoring.ts     уровень оси и общий уровень (критичные + 80 % вспомогательных)
report.ts      markdown, ansi, json; шапка — каким сетом оценено (`scored_with`)
next-step.ts   «What next»: следующий уровень оси ниже цели — недостающее словами и `hint`
```

Аудит читает сет из пакета (`rubric/vdx-rubric.yaml`), или из `--rubric`, или из
`VDX_RUBRIC` (`defaults.ts`). Строка `baseline` манифеста — это подпись в отчёте:
по ней сет не скачивается.

У мета-репо половины видят файлы друг друга: в `facts.ts` `locate` ищет
недостающий файл в другой половине (`fallbackRoot`), а задачи берутся только
свои (`ownCtx`) — `manifest-format.md`, DL #5 кристалла `vdx-dogfooding`.

Предикат, который vdx проверить не может (хостинг не GitHub, нет сети, CI не
на GitHub Actions), отвечает `unknown`. Уровень на нём останавливается, и отчёт
называет причину (`rubric-format.md`). Предикат, который знает, почему «нет»,
отвечает `{ no: "<почему>" }` — везде это «нет», а отчёт называет причину в
«Not met» (`not_met` в JSON).

Распознаватели, на которые опираются предикаты:

- `gha.ts` — workflows GitHub Actions для оси `ci`: что идёт на push в `main`,
  какие шаги тестовые, где сбой замаскирован;
- `hooks.ts` — фреймворки git-хуков (husky, lefthook, simple-git-hooks,
  cghooks, `.githooks/`): кто их ставит и что они зовут, для `git-hygiene`;
- `vocabulary.ts` — какие задачи проекта зовёт командная строка через его
  раннер (mise, npm, composer, make…);
- `hosting.ts` — защита ветки по умолчанию у `origin` на GitHub, GitLab и
  Bitbucket Server для оси `branch-protection`, обязательные проверки ветки и проверки коммита для
  `vdx push`. Единственный, кто ходит в сеть: запрос делает дочерний
  `node`, аудит остаётся синхронным; `VDX_OFFLINE=1` — не спрашивать (тесты
  так и запускаются) — кристалл `hosting-extension`.

## Остальные команды

- `init.ts` — сопоставляет глаголы словаря задачам проекта (точное имя, алиас,
  группа) и пишет `mise.toml` с блоком `[_.vdx]`. Каким файлом задача определена
  и чем её звать, говорит `taskSources` из `facts.ts`.
- `doctor.ts` — отчёт о машине и клоне. `clone-checks.ts` — проверки клона,
  общие для `doctor` и пометки ⚑ в `audit` (`clone_check` оси).
  `personal-hooks.ts` — личные хуки владельца в `~/.gitconfig`
  (`hook.<имя>.*`, Git 2.54+). `author.ts` — автор коммитов в `.git/config`.
  `memory.ts` — где Claude Code держит память проекта (`autoMemoryDirectory`),
  её перенос в `.claude/memory/` — для `doctor` и вопроса в `vdx ai` — и кто читает
  места, куда уходят коммиты (`memoryReaders`: `origin`, зеркала, GitHub через
  `hosting.ts`) — для сторожа `vdx doctor --staged`.
- `publish.ts` — выпуск одной командой: pre-flight, bump, `npm publish`, тег,
  push, ожидание реестра.
- `gate.ts` — `vdx push`: ветка, которая требует проверок, получает коммит
  через `vdx-gate/<ветка>`, когда проверки прошли; список проверок и их
  состояние — у GitHub через `hosting.ts`. Тем же путём `vdx publish` пушит
  коммит выпуска (кристалл `hosting-extension`, DL #8–#10).
- `ai.ts` — запуск агента в tmux по личному профилю (`vdx-environment.yaml`),
  с машиной и разговором, сессия intercom проекта (`--intercom`, `--close`), HQ-сессия (`--hq`; `hq.ts` — чей штаб
  проект: держатель роли `access-layer` в каталоге intercom и его `hq <корень>`, кристалл `hq-session-mode` DL #10) и
  тема focused-сессии — опция tmux `@vdx_topic` (`--focused <тема>`, кристалл
  `focused-topic`); `cmux.ts` — тема описанием workspace cmux, пока `vdx ai` держит `tmux attach`
  (наблюдатель — `bin/vdx-cmux-topic.cjs`, DL #6); `conversations.ts` — разговоры Claude Code проекта, машина,
  на которой каждый запускали, был ли запуск сессией intercom или HQ-сессией, последняя тема, доверяет ли Claude Code папке
  (`claudeTrusts`: отказ `--detach`, строка после переноса папки), рождён ли разговор `/clear`, сколько в нём
  набрано и закончен ли он wrap-скиллом профиля; `transcript-cache.ts` — чтение транскрипта с места, где кончилось
  прошлое (`~/.cache/vdx/transcripts/`, `vdx-ai-predictable` DL #41); `board.ts` — один список голого `vdx ai` (кристалл
  `vdx-ai-predictable`): состояние агента, черновик в строке ввода, какая строка Enter, группы и столбцы строк —
  и те же строки для выбора курсором; `picker.ts` — этот выбор: fzf с `PATH` рисует список и панель строки под
  курсором, vdx читает взятую строку (Sidetrack #15; без fzf и без терминала — простой список); `settledState` — и
  значение опции tmux `@vdx_state` для сайдбара cmux (`vdx ai --state` из хука `Stop` плагина, `--check`); факты собирает
  `ai.ts` — здесь из tmux и файлов сессий, у другой машины — её `vdx ai --report` по ssh; `restore.ts` — записи о том,
  что шло в tmux, для подъёма после его падения (`vdx ai --restore`, `r` в списке): `vdx ai --check` из хука плагина
  пишет запись панели агента под сервером tmux (pid и время старта), записи ушедших серверов — потерянные агенты;
  поднимает их `ai.ts`; `tabs.ts` — вкладки cmux, потерявшие сессии (кристалл `restore-after-any-crash`): записи
  вкладок (`vdx ai` держит подключение — запись есть; `--tab` по ней возвращается), снимки cmux — сейчас и до его
  последнего старта, что идёт во вкладке на переднем плане, план и `cmux send` / `new-workspace` для `--restore`;
  `session-versions.ts` — от чего отстала
  живая сессия: Claude Code и плагины, обновлённые после её старта или
  `/reload-plugins` (`vdx ai --check`).
- `move.ts` — `vdx move`: перенос проектов в папку на каждой машине профиля
  (`session.machines`). Одна проверка на каждой — `sh` здесь, ssh там: живые сессии
  Claude Code (`LIVE_SESSIONS_SCRIPT`), id устройства Syncthing, есть ли папка и занято ли
  новое место, `syncthing-caught-up --json` по обоим путям (папка, вердикт, пиры), сетевой
  диск, другой том, git копии, контейнеры, процессы в папке. Из ответов — копии
  (`copiesOf`), какая уходит и что на паузе (`planProject`, `planChosen`), на чём встал бы `mv`
  (`stuckRefusals`: ACL, флаги, папка без права записи), потом вопросы. Дальше — не код, а данные:
  `carryOut` пишет план в `MoveState` и отдаёт его `start`; `runMove` только разбирает аргументы.
  Сход Syncthing (`settle.ts`) — до вопросов и после подготовки по старому месту, после паузы
  по новому — до шагов этой машины там (DL #31). Что эта машина записала одна, — тоже: рядом со
  старым местом (`prepareWrites`) — со сходом до паузы, после своих шагов (новое место,
  `finishWrites`) — `carried` до конца команды и до перезапуска сессий (DL #35). Папка второго checkout (`drop`) не переезжает:
  `rm -rf` на каждой машине в паузе, после проверки, что везде это репо.
- `move-run.ts` — ход по плану (`Carry`, стадии `prepare` → `move` → `after`; кристалл
  `move-finishes-or-rolls-back` DL #2): закрытие простаивающих сессий, пауза папок Syncthing, `mv` на каждой
  машине копии, снятие паузы, разговоры (`moveConversations`), доверие (`trust.ts`), путь памяти
  (`fixProjectMemory`), `move.after` профиля, сессии — снова, в том же разговоре (`runAi`,
  `runAiRemote`). Не прошёл `mv` — проект назад на всех машинах, где он начинался, до снятия
  паузы; назад не вышло — папки той машины остаются на паузе, состояние — на диске. Идёт в своём
  процессе (`vdx carry-move <id>`, `detachMove` в `index.ts`): vdx синхронный, обработчик сигнала в
  нём не сработал бы, поэтому сигнал до хода не доходит, а команда только показывает его лог (`follow`).
- `move-steps.ts` — `sh`-скрипты шагов, одни здесь и по ssh. Каждый пишет на своей машине, до чего
  дошёл (`<id>.steps`), и запущенный снова продолжает. На другой том — своя копия под именем
  `.<имя>.vdx-moving`, переименование, удаление; написанное в старом месте после копии не
  удаляется (`late`).
- `move-state.ts` — перенос на диске: состояние у машины, что его ведёт, записка — у остальных,
  `~/.local/state/vdx/moves/`; идёт ли процесс — по pid и времени старта.
- `move-resume.ts` — `--resume`: доводит или возвращает начатое, неначатые проекты — той же
  командой заново, со всеми проверками; `unfinishedMoves` — строка `⏸` у `vdx doctor`.
- `trust.ts` — доверие Claude Code (`.claude.json`, файл у каждой машины свой): ответ человека о
  старом месте — под новым, `node`-скриптом на каждой машине; `vdx doctor --fix` — то же на этой.
- `settle.ts` — сошёлся ли Syncthing машин, что пишут путь: каждая сканирует его
  (`/rest/db/scan`), потом дважды подряд каждая знает индекс другой до её `sequence` и ничего под
  путём не ждёт (`/rest/db/need`). API — `syncthing cli config gui dump-json`, ключ в curl через
  stdin; папки машины читаются раз за команду (`known`). Проверено на двух Syncthing 2.1.6
  (`docs/tasks/claude-memory-in-project/references/syncthing-settle-test.py`).
- `shelf.ts` — `vdx take` и `vdx shelve`: стол и полка из профиля (`move.desk`, `move.shelf`),
  обход полки без захода в клоны (`scanShelf`), клон по remote (`<хост>/<путь>` без учёта
  регистра; хост без точки — через `ssh -G`), место ссылки; у worktree ссылки нет — она основного
  проекта (`worktreeMain` из `move.ts`), `shelve` worktree — отказ (DL #34). Ссылки второго клона,
  которых нет в проекте (`missingRefs`, все пространства, кроме `refs/stash` и
  `refs/remotes/*/HEAD` — DL #32), до паузы уходят в проект, `refs/vdx-second-clone/<дата>/`
  (`keepRefs`, DL #30). `shelve` второго checkout, чьё место держит
  клон того же репо (`secondCheckout`, DL #33): его ссылки — в клон, `refs/vdx-second-clone/<дата>/<имя>/`,
  своё — рядом, папка — `drop`. Шаги на полке (`ShelfSteps`:
  ссылка, второй клон, снятие ссылки) `carryOut` делает на каждой машине с полкой, пока папки
  Syncthing на паузе: ссылка одной машины теряется, папка, удалённая на одной, остаётся у
  других с игнорируемым (DL #28 кристалла `claude-memory-in-project`).
- Итог `take` и `shelve` — последняя строка о проекте: `verdict` в `own.ts` по `Ending` (`but`, `note`, `gone`). `but`
  копится в `MoveItem` там же, где печатается `✗` или `⚠` (`Carry.but` в `move-run.ts`), и едет в состоянии переноса:
  `--resume` называет и то, что не вышло до обрыва. Новый шаг, который может не пройти, пишет обе строки.
- `clone.ts` — `vdx clone`: место и поиск по remote — из `shelf.ts` (`remotes`, `scanShelf`, `placeFor`), клон —
  в `.vdx-clone-<машина>-<pid>` рядом с полкой или столом, вне папки Syncthing, потом переименование на место.
- `clone-guard.ts` — ответ хука плагина `clone-place.sh`: `git clone` и `gh repo clone` в команде Bash (`clonesIn`)
  и отказ, когда папка мимо стола и полки. Здесь же разбор строки оболочки `commandsIn` (слова, кавычки, `cd`,
  переменные, `bash -c`; чего не понял, то пропускает) и вызова git `gitCall`.
- `worktree-guard.ts` — тот же хук о `git worktree prune` и `remove`: записи деревьев агентов (`agentTrees`) и отказ,
  когда файлы дерева на другой машине (`vdx-ai-predictable` DL #39).
- `plugins-scan.ts` — журнал сессии Claude Code потоком: цена старта по записям до первого ответа (`skill_listing`,
  `deferred_tools_delta`, `mcp_instructions_delta`, схемы первого `api-request-shape`, тексты хуков), вызовы по id.
- `plugins.ts` — `vdx plugins`: какие сессии чьи (все пути одной папки), строки, причина, по которой ноль не предлагается
  выключить (`Kept`), ход выключения; чем плагин работает без вызовов — по его папке и манифестам (`installedPlugins`).
- `own.ts` — своё проекта, не его репо: `ownOf` (коммиты не в ветках remote, правки, stash,
  игнорируемое git — возит ли его Syncthing, `syncthing cli debug file`; запись внутри
  папки из того же списка уходит с папкой — `outermost`); `keepOwn` после `shelve` — или
  вместо него, когда клон уже на полке, — кладёт его в `<место>.own/<дата> shelve/`
  (`work.bundle`, `files/`, `state.json`, `README`) и только после проверки ставит клон на
  ветку сервера; `restoreOwn` после `take`
  возвращает и удаляет набор, когда вернулось всё; `keepSecondClone` — игнорируемое второго
  клона и верх его `.git`, кроме имён git (`unknownGitEntries`), перед тем, как его место займёт
  ссылка; оборванный `keepOwn` откатывается, пока набор не цел, и доводится после (`Kept`, `clearOwn`;
  `move-finishes-or-rolls-back` DL #6); `stashAside` и `keepSecondCheckout` — второй checkout: незакоммиченное и stash — в
  ссылки, остальное — в `<клон>.own/<дата> second checkout <имя>/`.
- `mcp-server.ts` — MCP по stdio: `list_capabilities`, `vdx_audit`, глаголы,
  `vdx_record_success_path` (`specs/mcp-api.md`).

`narrow.ts` — сужение `unknown`: всё разобранное из чужих файлов и пойманные
ошибки проверяются на входе (DL #8 `vdx-dogfooding`).

## Тесты

- `tests/unit/` — vitest (`npm test`): по модулю (`audit.test.ts`) и по темам
  (`schema-03.test.ts`, `ci-signal.test.ts`); `cli.test.ts` запускает сам
  `bin/vdx.cjs`. Фикстуры — `tests/fixtures/`.
- `tests/e2e/` — пакет, каким его отдаёт npm: `npm pack`, установка во
  временный префикс, оба бинарника (`npm run test:e2e`, свой
  `vitest.e2e.config.ts`).
- `smoke.sh` — аудит трёх калибровочных проектов по локальным путям
  (`mise run test:smoke`, не в CI).

`mise run check` — `tsc` (с тестами), Prettier, ESLint, knip. CI и хук
`pre-push` зовут `check`, `test` и `test:e2e`; push от `vdx push` через
проверки хук пропускает (`VDX_GATE_PUSH=1`): их делает CI на `vdx-gate/**`.

## Где менять

| Что | Где |
|---|---|
| Новая проверка в рубрике | предикат в `predicates.ts` + тест; ось — в репо сета `vdx-rubric-vodmal`, потом копия в `cli/rubric/` и зеркало `docs/specs/` (CLAUDE.md) |
| Новое поле манифеста | `manifest.ts`, `specs/manifest-format.md` |
| Формат отчёта | `report.ts` |
| Флаг команды | `index.ts` (разбор и `--help`), затем модуль команды; примеры в `.md` — в том же коммите |
