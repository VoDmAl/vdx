# vdx — Handoff (2026-11-27, @vodmal/vdx-cli@0.70.0)

Карта для новой сессии: что есть, где лежит, что ждёт, на чём спотыкаются.
Читать первой. Правила работы — [CLAUDE.md](CLAUDE.md), замысел —
[README.md](README.md), история — [PROJECT_CHANGELOG.md](PROJECT_CHANGELOG.md).

---

## Где мы (2027-01-02)

- **CLI** `@vodmal/vdx-cli@0.89.0` — в npm с 2026-12-29 (`d5e4ea1`), Node 22 и
  новее; на станциях — 0.89.0 с 2026-12-30 (не проверены вживую `--done` и сверка флагов 0.87, темы до старта и `--leave-link` 0.89 — штаб на ближайших шагах и на переносе 04.01); в 0.89.0: `--focused` до старта называет идущие focused-сессии и без человека ждёт `--beside`, `--list` дочитывает транскрипты вместо чтения целиком, `--leave-link` у `vdx take` и `vdx move`; плагин 0.16.8 (2026-12-29: хук на `git worktree`, молчит при vdx до 0.88; 0.16.9 — в `main`, скилл `vdx-ai`: код 4 и `--beside`; 0.16.7, 2026-12-24: хук `clone-place.sh` — `git clone` мимо стола и полки, молчит, пока vdx не знает `clone`; 0.16.6, 2026-12-24: `session-state.sh` не трогает `@vdx_state` из вложенного `claude`; 0.16.5, 2026-12-24: хук `agent-binary.sh` — агент на стёртом файле claude; скилл `vdx-ai` — шаг штаба себя не закрывает, тема владельца — его первая реплика; 0.16.4, 2026-12-24: скилл `vdx-ai` — строку `--conversation` законченного разговора владельцу не отдавать; 0.16.3, 2026-12-07: скилл `new-project` — класс `content`, для vdx 0.84+; 0.16.2, 2026-12-03: скилл `vdx-ai` — `--new` без вопроса о другой машине; 0.16.1 — без HQ и intercom; 0.16.0, 2026-11-29: SessionStart зовёт `vdx audit --check` при vdx 0.76+, скилл `new-project` — стандарт нового проекта; 0.15.16, 2026-11-27: хук темы focused-сессии
  вставляет тему один раз — в бюджете превью Claude Code, `focused-topic-hook-budget`; 0.15.15, 2026-11-21: скилл `vdx-ai` — правило `when[]` с `session: hq`; 0.15.14, 2026-11-20: скилл `vdx-ai` — `--hq` в проекте-руках спрашивает про штаб; 0.15.13, 2026-11-19: скилл `vdx-ai` — строка `⏸ … queued` предела сессий intercom не отказ; 0.15.12, 2026-11-17: тема focused — заголовок, не реплика, `--prompt` в скилле; 0.15.11 — `--restart --focused` — разговор остаётся; 0.15.10 — скилл `vdx-ai`: `--restore`
  возвращает вкладки cmux и другие машины; 0.15.9 — тема — опция панели tmux; 0.15.8, 2026-11-15: скилл `vdx-ai` — `--no-input`, `--yes`, тема-поиск; 0.15.7, 2026-11-13, — когда шагу закрываться; 0.15.6 — текст хука темы по первому разбору, `focused-topic` DL #8).
- **Сет** `vdx-rubric-vodmal@v1.29.0` (schema 0.3; v1.29.0, 2027-01-02, `28a18a7`, — проверки класса `site` меряют вещь, а не файл чужого стека: предикаты `deploy_calls_task`, `deploy_smokes_url`, `live_share_card: tags`, нужен vdx 0.90; `DEFAULT_BASELINE`, копия рубрики в CLI, манифест vdx и зеркала `docs/specs/` — `@v1.29.0` в `main` с `00042aa`, в CLI — с 0.90.0 (`new-project-standard` DL #14, #15); v1.25.0–v1.28.0, 2026-12-27, — только профиль: `--effort xhigh`, intercom — `high`, контенту — без Chrome владельца; v1.24.0, 2026-12-17, `66d4db6`, — окно автосжатия 600K для Opus 5.5 в правиле профиля `hq-idle-compaction`, рубрика та же; `DEFAULT_BASELINE`, копия рубрики в CLI, манифест vdx и зеркала `docs/specs/` — `@v1.24.0` в `main` с `22489b1`, в CLI — с 0.86.0 (`hq-session-mode` Sidetrack #9); v1.23.0, 2026-11-30, `fd473f8`, — класс `kinds.content` и правило профиля `content-without-code-plugins`, `wp-sentry-integration` в `observability` L2–L3; `DEFAULT_BASELINE`, копия рубрики в CLI и зеркала `docs/specs/` — `@v1.23.0` в CLI с 0.84.0 (2026-12-07); тест `bundled-set` держит их вместе (`plugins-by-project-class`); v1.22.0, 2026-11-29, `0de4883`, — хук `nas-info-bats-scan` в `git.hooks`, рубрика как в v1.21.0; v1.21.0, 2026-11-28, `9fca9ee`, — классы `kinds.site` / `kinds.sandbox` (манифест `kind`), оси `site-deploy` и `site-share-card`, `branch-protection` L3 — каждый путь к пользователям ждёт проверки, `hint` на уровнях; нужен vdx 0.75 (новые предикаты); `DEFAULT_BASELINE` и копия рубрики в CLI — `@v1.21.0` с 0.75 (`new-project-standard`, выпуск 3); v1.20.1, 2026-11-28, — patch предикатов: `composer -d <dir> test` в шаблоне `ci`, mago в флаге `phpstan_present`, `package_present` с `anywhere: true` у Sentry в `observability` L3 (читает vdx 0.73); `DEFAULT_BASELINE` и копия рубрики в CLI — `@v1.20.1` со следующего выпуска (`new-project-standard`, выпуск 1); v1.20.0, 2026-11-27, — правило `vercel-only-in-vercel-projects`: плагин vercel только в проектах с `vercel.json`, `.vercel` или `apps/web/vercel.json`, нужен vdx 0.69 (один `--settings` из правил); `DEFAULT_BASELINE` и копия рубрики в CLI — `@v1.20.0` со следующего выпуска; v1.19.0, 2026-11-22, `296997a`, — `move.desk` и `move.shelf`: стол и полка `vdx take`/`vdx shelve`, читает vdx 0.68, старый vdx ключи пропускает; `DEFAULT_BASELINE` и копия рубрики в CLI — `@v1.19.0` со следующего выпуска; v1.18.0, 2026-11-21, `7a65b97`, — хук `echelon-commit-wait` на `pre-commit-line`: строка git-guard ждёт ветку другой машины, обёртка echelon `commit-wait-guard.sh`, в `~/.gitconfig` m3 и lft; `DEFAULT_BASELINE` и копия рубрики в CLI — `@v1.18.0` со следующего выпуска; v1.17.0, 2026-11-21, `9ea3e16`, — правило `hq-idle-compaction`: HQ-сессии сжимаются в простое от 350k, читает vdx 0.67; `DEFAULT_BASELINE` — `@v1.17.0` со следующего выпуска, копия рубрики в CLI (`cli/rubric/`) — тоже, стояла на 1.12.0; v1.16.1, 2026-11-19, — описание `session.restore_all` по 0.59 и версия `vdx-environment.yaml` снова по тегу; v1.16.0, 2026-11-15, — `obsidian-vault-chrome` в `agent.when[]`, тег и push — 2026-11-19 вместе с v1.16.1; `DEFAULT_BASELINE` — `@v1.16.1` с vdx 0.62; v1.15.2, 2026-11-14, — `session.always_list` снят; v1.15.1, 2026-11-13, — `echelon-ref-race` через обёртку echelon; v1.15.0, 2026-11-13, — хук `echelon-ref-race` в `git.hooks`; v1.14.0, 2026-11-11, — `*.zt.vorobyev.name` в `git.personal_hosts`, читает vdx 0.54; v1.13.0, 2026-11-05, — `session.machine_icons`, `session.always_list`; v1.12.0, 2026-11-03, — `agent.hq_args`; v1.11.0, 2026-11-01, — `session.restore_all`; v1.10.0, 2026-10-30, — `session.wrap_skills`; v1.9.0, 2026-10-27, — `move.after`): рубрика и личный профиль
  `vdx-environment.yaml`, один тег на оба; v1.6.0 (2026-10-22) — ключ
  `agent.intercom_args`, рубрика как в v1.5.0; v1.6.1 — только комментарий оси
  `branch-protection`; v1.7.0 (2026-10-22) — ключ `git.personal_hosts`; v1.8.0
  (2026-10-23) — зеркала gitolite в нём и личный хук `vdx-memory`, нужен vdx 0.38+.
  `DEFAULT_BASELINE` в `cli/src/init.ts` и сет внутри CLI — `@v1.7.0` в 0.37–0.38,
  `@v1.8.0` с 0.39, `@v1.10.0` с 0.44, `@v1.11.0` с 0.46, `@v1.12.0` с 0.49.
- **Манифест** — `[_.vdx]` в `mise.toml` (с 0.26), у vdx тоже. Старый `[vdx]`
  читается; echelon перенёс (`fb4f525`, 2026-10-14), у mediko перенёс vdx
  (2026-10-15, по просьбе владельца; `mise.toml` mediko не в git).
- **Плагин** vdx — версия и прежние выше, в строке **CLI** (`plugin/`; 0.14.0, 2026-11-03: готовая строка в подсказке «вне темы», `--hq` в скилле; 0.13.1: «сессия intercom» в скилле и хуке; 0.13.0, 2026-11-01: хук передаёт
  `session_id` в `vdx ai --check` при vdx 0.46+, строка `--restore` в скилле), едет через маркетплейс vodmal.
- **CI** — GitHub Actions, Node 22 и 24, шаги `mise run check`,
  `mise run test` и `mise run test:e2e`; по понедельникам — `check:code:security`.
- **vdx по своей рубрике — L4** (аудит 2026-10-21, CLI 0.34.0, сет v1.5.0):
  `main` под защитой — `cli (node 22)` и `cli (node 24)` обязательны для всех,
  `branch-protection` L3; остальные оси — L4 (кристалл `vdx-dogfooding`).
  Push в `main` — только `vdx push` (CLAUDE.md, «Push в `main`»).

### Что умеет CLI

| Команда | Что делает |
|---|---|
| `vdx up\|down\|build\|test\|check\|fix` | `mise run <verb>`; нет задачи — exit 2 с подсказкой |
| `vdx audit [path]` | уровень проекта по рубрике сета, «What next» по осям ниже цели, цели класса из `kind`; `--format=ansi\|markdown\|json`; `--check` — строка для хука плагина (ниже стандарта класса, новый репо без манифеста; с 0.76) |
| `vdx init [path]` | блок `[_.vdx]` и задачи словаря в `mise.toml` из того, что уже есть в проекте; `--kind site\|sandbox`, `--url` (в готовый `mise.toml` — только эти ключи), в конце — «What next» (с 0.76) |
| `vdx publish <patch\|minor\|major>` | выпуск одной командой: вход в npm, bump, publish, тег, push, ожидание registry |
| `vdx push [path]` | push ветки; ветка на GitHub с обязательными проверками получает коммит через `vdx-gate/<ветка>`, когда CI его проверил (с 0.31) |
| `vdx doctor [path]` | окружение и хуки, токен GitHub у репо на GitHub, где память Claude Code; `--check` для хука плагина, `--fix` пишет личные хуки в `~/.gitconfig` и переносит память в `.claude/memory/` (с 0.37) |
| `vdx ai[@host] [path]` | агент в tmux по личному профилю; `--new`, `--conversation`, `--focused`, `--intercom`, `--hq` (с 0.49), `--restart`, `--detach`, `--dry-run`, `--list`, `--find`, `--check`; `vdx ai --restore` — агенты, которых унёс упавший tmux (с 0.46); `vdx ai --tab` — вкладка cmux обратно в свою сессию после перезапуска cmux (с 0.53) |
| `vdx clone <url>` | новый клон сразу на полку, `<полка>/<хост>/<группа>/<репо>`, или тот, что уже есть; `--in` — на стол, `--link` — ссылкой в группу (с 0.87) |
| `vdx plugins [path]…` | цена каждого плагина, MCP-сервера и навыка на старте сессии и вызовы за последние сессии; ноль — «switch off?» с готовым ходом; `--all` — все проекты станции и сводка «не вызвано нигде»; `--sessions`, `--json`; только читает (с 0.87) |
| `vdx-mcp` | MCP-сервер для агента (`vdx_audit`, `vdx_build`, …) |

У каждой команды есть `--help`; чужой аргумент — отказ, exit 2.

---

## Активная работа — кристаллы `docs/tasks/`

Кристалл — `workitem.md`: Decision Log, Sidetracks, Next actions. Источник
правды по задаче; чат под компакцией теряется.

| Кристалл | Статус | Что открыто |
|---|---|---|
| [move-finishes-or-rolls-back](docs/tasks/move-finishes-or-rolls-back/workitem.md) | dormant с 2026-12-21 | сделано, открыты три побега; было: `vdx move`/`take`/`shelve` после сбоя `mv`, сигнала или Ctrl-C оставляет машины в разном состоянии, а доверие Claude Code переносит только на своей; три письма infra-hq, их остаток переносов ждёт выпуска |
| [clone-onto-shelf](docs/tasks/clone-onto-shelf/workitem.md) | in-progress с 2026-12-24 | `vdx clone` — новый клон сразу на полку или стол, строка на старте, хук на `git clone` мимо них — в 0.87.0, письма закрыты; открыто: слово владельца о `vdx rename` (рекомендация — не нужен) |
| [cmux-sidebar-all-tmux-sessions](docs/tasks/cmux-sidebar-all-tmux-sessions/workitem.md) | in-progress с 2026-11-26 | наблюдатель `vdx ai --watch`: зеркало сессий tmux во вкладках cmux; занятый pid (#6), `--restore` по `watch.json` (#4), описания и группы вкладок (#5), дом вместо каталога проекта — в `main`, выйдут в 0.86.0 (DL #8); открыто: проверка на настоящем cmux после выпуска, письма nas-info с версией, группа вкладок `vdx ai` (#8) |
| [agent-binary-replaced](docs/tasks/agent-binary-replaced/workitem.md) | done 2026-12-28 | хук: агент на файле, который стёрло обновление claude-code, называет причину и предлагает `vdx ai --restart` — плагин 0.16.5 (DL #3, #4); на настоящем обновлении проверено 28.12 на lft |
| [new-project-standard](docs/tasks/new-project-standard/workitem.md) | in-progress с 2026-11-28 | стандарт проекта (просьба владельца через og-image-generator): стандарт — рубрика и `vdx audit`, audit обязателен в новом проекте (DL #2); ТЗ — [docs/new-project-standard.md](docs/new-project-standard.md), D15 (DL #4); все пять выпусков вышли: сет v1.20.1–v1.21.0, CLI 0.73–0.76, плагин 0.16.0 — «What next», класс `site`/`sandbox`, `branch-protection` — путь к пользователям (DL #7–#9), `vdx audit --check` в хуке, скилл `new-project`; сайты переводятся письмами штабам (DL #12); сет v1.29.0 — проверки `site` по письмам сайтов и `vdx init` по файлу задачи, CLI 0.90.0 (DL #14–#16); открыто: цель `dependency-hygiene` у `site` (слово владельца, 05.01), строки сайтам после 0.90.0, итоги infra-hq (разворот зеркала и перевод четырёх сайтов), t23b-program, mediko; плагин 0.16.0 на станциях вживую |
| [intercom-session-mode](docs/tasks/intercom-session-mode/workitem.md) | in-progress с 2026-11-04 | два старта разом — один агент (DL #11) — в 0.49.2, ответ echelon отправлен; имя «сессия intercom», `-intercom`, панели без вопроса oh-my-zsh, поднятая человеком остаётся (DL #9, #10) — в 0.48.0; сессия intercom `vdx ai --intercom` и `vdx ai --close` — в 0.36.0, проверено на выпущенном (DL #8); ответы ai-dev-plugins, nas-info, echelon — есть; запуск из `send` — у ai-dev-plugins, только с `intercom.mail-session: true`; поднятая руками — живьём 2026-11-06 (lime-hq); `--restore` поднимает её (DL #12) — 0.52.0, записи до 0.52 — 0.52.1 (2026-11-10), на m3 и lft; ответ ai-dev-plugins на `vdx-stays-option` — vdm 2.78.0 и 2.78.1 (2026-11-08); открыто: окно закрытия (#2), живая проверка поднятой руками на выпущенном |
| [hq-session-mode](docs/tasks/hq-session-mode/workitem.md) | in-progress с 2026-11-03 | HQ-сессия `vdx ai --hq`, тема `--focused` как первый промпт, готовая строка в подсказке «вне темы» (письмо echelon): CLI 0.49.1, плагин 0.14.0, сет v1.12.0 — выпущены 2026-11-03, на lft и m3, проверено живьём (DL #6, #7); итог echelon отправлен, первый настоящий запуск на global-auth-gap сошёлся (DL #8); знак 👑 в 0.49.1 и в заголовке (DL #9); `--hq` в проекте-руках — вопрос про штаб по `echelon hq` через каталог intercom, без терминала отказ (DL #10, Sidetrack #4) — 0.66.0, итог www.t23b.org отправлен; сжатие в простое только в HQ — правило `when[]` с `session: hq` (DL #11) — 0.67.0, сет v1.17.0; открыто: перезапуск идущих HQ владельцем и живая проверка сжатия, итоги echelon (замер «после») и ai-dev-plugins (wrap перед сжатием, Sidetrack #5; хук Stop git-guard и соседний репо), правки по живому от владельца |
| [focused-topic](docs/tasks/focused-topic/workitem.md) | done 2026-11-13 | тема focused-сессии: `vdx ai --focused "<тема>"`, опция tmux `@vdx_topic`, хук темы плагина, описание workspace cmux, письма по теме у intercom; первый разбор ложных срабатываний — DL #8 (23 из 847 помечены, 14 верно), текст хука — плагин 0.15.6; способ разбора — `environment-format.md`, «Тема focused-сессии» |
| [restore-after-any-crash](docs/tasks/restore-after-any-crash/workitem.md) | in-progress с 2026-11-17 | один возврат после любого падения (cmux, tmux, машина; просьба владельца 2026-11-17): почему вкладки не вернулись — `</dev/tty` в строке zsh nas-info и стирание записи при отказе tmux (DL #1); `vdx ai --restore` и `r` в голом `vdx ai` — агенты, другие машины, вкладки cmux (DL #4, #5) — CLI 0.59.0; ложные «потерянные» вкладки по привязкам cmux (m3) — 0.59.1 (DL #6), на m3 и lft; открыто: живая проверка перезапуском cmux на lft и m3, итог nas-info, `session.restore_all` (Sidetrack #2) |
| [vdx-ai-predictable](docs/tasks/vdx-ai-predictable/workitem.md) | in-progress с 2026-10-30 | предсказуемый `vdx ai` (просьба владельца 2026-10-30): молча — три случая, иначе один список агентов всех машин и разговоров с состоянием (черновик, пустая после `/clear`, закончена wrap) и чей терминал их показывает; Enter не берёт открытую с этого места; `--list`, `--report` другой машины, пустая сессия под `--new`/`--focused` — выпуск 1: CLI 0.44.0, плагин 0.12.0, сет v1.10.0 (`session.wrap_skills`), исправления живой проверки — 0.44.1 (DL #7); поиск по фразе с экрана (`/фраза`, `--find`) — выпуск 2, CLI 0.45.0 (DL #8), владелец пробует `/фраза` в терминале; восстановление после падения tmux (запись хуком, `r` в списке, `--restore`) — выпуск 3, CLI 0.46.0, плагин 0.13.0, сет v1.11.0 (`session.restore_all`), DL #9, #10 — 2026-11-01; письмо nas-info `restore-after-tmux-falls`: `--restore` из их `tmux-server.sh` берут (срока нет), tmux 3.8 — позже; вкладки возвращает `vdx ai` — выпуск 4, часть 1, CLI 0.47.0 (DL #11); запись и агентам, запущенным до 0.46, — CLI 0.49.3 (DL #12); значки сайдбара: `@vdx_state` (`empty`/`finished`) — CLI 0.50.0, плагин 0.15.0 (DL #13), приняты владельцем на m3 и lft 2026-11-10 (Sidetrack #4); список со значками сайдбара и машин, `--focused "<тема>"` берёт свою сессию, `session.always_list` (временно всегда список), команды в `--list` — CLI 0.51.0, набор v1.13.0 (Sidetrack #7, DL #14); дальше P2+ (выпуск 4) |
| [claude-memory-in-project](docs/tasks/claude-memory-in-project/workitem.md) | in-progress с 2026-10-29 (`vdx move` — любой перенос и пауза Syncthing, DL #19–#22, в 0.42.0) | память агента в `.claude/memory/` проекта (письмо nas-info): `memory.ts`, `vdx doctor --fix`, вопрос в `vdx ai`, перенос папки — в 0.37.0; сет v1.7.0 (`git.personal_hosts`); 0.37.1; память 34 проектов перенесена (2026-10-23); сторож коммита памяти (DL #11, #12) — в 0.38.0, хук `vdx-memory` на lft и m3 (сет v1.8.0); в 0.39.0: заметки старых сессий после переноса, второй клон, доверие к папке (DL #13, Sidetracks #2, #4, #5); идущие сессии перезапущены (2026-10-24); в 0.39.1: общая память клонов одного репо — не предупреждение (DL #14); в 0.39.2: старый путь по ссылке — тоже перенос (DL #15); коммиты памяти в личных репо — 8 из 8 (2026-10-25); nas-info: ссылки на старых корнях останутся, даты смены корня нет — к ней скрипт `--fix` (Sidetrack #6), профиль не меняется; перенос папки — `vdx move` в 0.40.0 (DL #17, #18), живьём на двух станциях; смены корня не будет (DL #26, письмо nas-info `desk-and-shelf-take-shelve`): стол `/Volumes/Working/desk` и полка `/Volumes/Working/repos` — `vdx take [--in <группа>]` оставляет на полке относительную ссылку, `vdx shelve` кладёт обратно, своё — рядом с клоном в `<место>.own/` (DL #27 — ответы владельца 2026-11-22, DL #28 — тест Syncthing: ссылку ставит каждая машина в паузе); выпущено в 0.68.0 (`7d6e261`), сет v1.19.0, на m3 и lft; стол готов на m3, lft, nyc (nas-info, 2026-11-23); открыто: первые `take` вживую — по слову владельца о моменте (DL #16: кристалл открыт до переноса), `git.author_pool` для стола |
| [vdx-push-waits](docs/tasks/vdx-push-waits/workitem.md) | in-progress с 2026-11-13 | коммит из папки Syncthing не ложится на старую вершину: хук `echelon-ref-race` через обёртку echelon — сет v1.15.1; хук на m3 и lft — в форме v1.15.1 (2026-11-14); ожидание — шаг строки git-guard `pre-commit-line` (владелец 2026-11-14, DL #2): событие в vdx 0.58, шаг в vdm-git 2.27, хук `echelon-commit-wait` — сет v1.18.0, на m3 и lft (2026-11-21), первая строка с шагом прошла, живой прогон ai-dev-plugins — 0; правки git-guard — vdm-git 2.31.0 (строка, ушедшая в чужой коммит) и 2.32.0 (строка из соседнего репо), 2026-11-28; открыто: Sidetrack #1 (`push-target` у `vdx publish`) |
| [hosting-extension](docs/tasks/hosting-extension/workitem.md) | done 2026-10-22 | `branch-protection` L3 — GitHub (0.29.0), GitLab (0.33.0), Bitbucket Server (0.34.0); vdx под гейтом, общий L4; отвергнутый вход Bitbucket — причина с командой (0.36.0); отложен gitolite (Sidetrack #1) |
| [vdx-dogfooding](docs/tasks/vdx-dogfooding/workitem.md) | dormant с 2026-10-14 | цель достигнута (общий L2, оси, кроме `branch-protection`, — L4, CLI 0.28.0); побеги #7 и #8 ждут повода; что будит — «Текущая модель» |
| [vdx-ai](docs/tasks/vdx-ai/workitem.md) | dormant | отставшая сессия — `✗` в `vdx ai --check` (DL #37, Sidetrack #24) — в 0.35.0 с 2026-10-22; Sidetrack #23 (сервер tmux после прерванных тестов) закрыт 2026-10-24 — открытых пунктов нет |
| [vdm-gates-wiring-axis](docs/tasks/vdm-gates-wiring-axis/workitem.md) | done 2026-10-13 | — |

**vdx-dogfooding** — vdx по своей рубрике (DL #2–#4). До 0.29 общий выше L2
не получал никто: `branch-protection` L3 был «неизвестно» у всех. Поэтому
цель — L2 и каждая ось, кроме этой, на L4. С 0.29 у репо на GitHub L3
известен, у vdx — «не выполнено» (`hosting-extension`).
`observability` и `mock-infra` у библиотеки сет v1.5.0 исключает (DL #15).
`up`/`down` рубрика не требует от библиотек (сет v1.4.0).

**vdm-gates-wiring-axis** (закрыт) — гейт vdm и страж echelon как личные хуки
профиля (`git.hooks`), не ось рубрики. 0.22.0, сет v1.0.0–v1.1.0: schema 0.3,
распознаватель хуков, `vdx doctor --check/--fix`. Оба хука — в `~/.gitconfig`
обеих станций.

**vdx-ai** — команда `vdx ai` ([D14](docs/decisions.md)): разговор Claude Code
продолжается на машине, где он идёт (DL #27); машины проекта —
`session.machines` профиля (DL #29); `vdx ai@<host>` говорит с места человека
(DL #30); `--focused` (DL #32); строка о папках, которых не видит сессия
(DL #33); дрейф флагов в терминале — вопрос, а не отказ (DL #34).

### Ждём извне

- **echelon** — снимает старые строки стража в репо по своему правилу; ответа
  vdx не нужно (`echelon-guard-ready-outcome`).
- **limeflow** — !750 (SPACEFINAM-717, husky из `postinstall`) влит 2026-11-09
  (письмо `husky-hooks-yarn4-merged`); `git-hygiene` limeflow после этого не перемерен.
- **nas-info** — `$TTY` вместо `/dev/tty` в строке zsh `vdx-tab` на обеих станциях (письмо `vdx-tab-devtty-breaks-attach`,
  2026-11-17; их побег #16, `restore-after-any-crash`). fzf в наборе станций (`vdx-ai-predictable`, DL #23). Хук `echelon-ref-race` на m3 и lft — уже в
  форме сета v1.15.1 (проверено 2026-11-14).
- **ai-dev-plugins**, **echelon** — дождались: шаг `pre-commit-line` в строке git-guard (vdm-git 2.27.0, 16.11) и
  обёртка `plugin/scripts/commit-wait-guard.sh` (echelon `74f5cb1`, письмо `commit-wait-guard-ready`, 2026-11-21).
  Запись сета `echelon-commit-wait` (v1.18.0) и `vdx doctor --fix` на m3 и lft — 2026-11-21, итоги обоим отправлены;
  первая строка с шагом прошла (коммит сета), живой прогон ai-dev-plugins на их репо — 0 (2026-11-21). Правки git-guard
  по ходу — vdm-git 2.31.0 и 2.32.0 (2026-11-28); строка «Syncthing не сказал…» на lft снята у echelon (`e6b1a58`,
  PATH ssh). Ждать от них по этой теме нечего.

### Следующий выпуск CLI

В `main` после 0.89.0 — 0.90.0 (minor; выпускает владелец, строку даёт штаб), ❗ не раньше переноса 04.01 (штаб: версии на
станциях до него не меняются). В ней (`claude-memory-in-project` DL #37–#40): последняя строка `vdx take` и `vdx shelve` —
итог, причина git в `✗`; `take` возвращает незакоммиченное рядом с файлами, что уже лежат; вердикты Syncthing `unscanned` и
`outgoing`; `shelve` со стола ставит на паузу и полку (Sidetrack #21 — до 0.90.0 `vdx shelve` проекта со стола не
запускать). После выпуска — живая проверка на первом `shelve`, пункт кристалла.
Там же (`new-project-standard` DL #14–#16): сет v1.29.0 — сайту без Traefik, на Laravel, Symfony или WordPress audit не
предлагает лишних файлов; `vdx init` пишет команду по файлу, где задача определена, без `[tools] php`. После выпуска —
строки сайтам, пункт кристалла.

Дальше — P2+ (переход на открытую вкладку cmux); nas-info ставит `--restore` в свой `tmux-server.sh` (срока нет).
Проверка зоны ZeroTier, которую профиль называет личной, — у nas-info на nyc с 2026-11-27 (`cloudflare.zt_zone`,
их `3f33956`).
Перенос в `GA/` и `SPACE/` — уже на стол, `vdx take … --in GA` (0.68; стол готов, nas-info 2026-11-23), после правки
`echelon moved` и слова владельца о моменте (`claude-memory-in-project` Sidetrack #7); `git.author_pool` для стола —
там же, Next actions.

Прежние: 0.88.0 (2026-12-29, `7c3abe0`) — `--list` говорит, чего не прочёл, и видит сессию intercom этой машины, хук на `git worktree prune`/`remove`, строка `⚠` для HQ без окна автокомпакта, `@vdx_opening` нового разговора в своей панели, `--check` чужой папки не портит запись панели (`vdx-ai-predictable` DL #38, #39); 0.87.0 (2026-12-28, `e5c3b00`) — тема у 🎯 в `--list`, вложенный `claude`, `'~/…'`, `--done`, `vdx clone`, `vdx plugins`, `PATH` агента без `bin` плагинов запускающего, сверка флагов без слов промпта и причина в «Syncthing cannot tell» (`clone-onto-shelf`); 0.86.0 (2026-12-24, `bf01645`) — законченный разговор в `vdx ai --list` и `--find` без терминала продолжить не предлагается: под строкой — старт новой сессии, в `--list --json` — `command` новой сессии, `resume_command` и `finishedAt`, строка у `--conversation <id законченного>` (`vdx-ai-predictable` DL #35, `2ee8de1`); отметки старта `@vdx_by`, `@vdx_by_session`, `@vdx_opening` доезжают до другой машины, реплика человека ставит `@vdx_stays` (`hq-session-mode` Sidetracks #7–#9, `22489b1`); `vdx ai --watch` — занятый pid, темы и группы вкладок, дом вместо каталога проекта, `--restore` поднимает умершего наблюдателя (`cmux-sidebar-all-tmux-sessions` DL #8, `fc8386e`); 0.85.0 (2026-12-21, `8d89521`) — перенос кончается одинаково на каждой машине: предпроверка ACL и флагов, откат всюду, `vdx take --resume`, строка `⏸` у `vdx doctor`, доверие Claude Code на каждой машине, 15 минут ожидания Syncthing — после его скана (`move-finishes-or-rolls-back` DL #2–#6, `0e20d6c`); `vdx ai --watch` переживает проход с исключением — строка `✗`, следующий через 5 с; три `ps -A` читают до 64 МиБ (на m3 наблюдатель упал на `spawnSync ps ENOBUFS`, `cmux-sidebar-all-tmux-sessions` Sidetrack #7, `0920aa9`). На выпущенном, m3 и lft: `vdx ai --sessions` — 8 сессий на каждой, `vdx take --help` — `--resume`, у `vdx doctor` нет `⏸`; наблюдатели на 0.85.0 перезапускает владелец. 0.84.0 (2026-12-07, `e5487d4`) — сет `@v1.23.0` в CLI (`plugins-by-project-class`, `ddaf345`): `vdx init --kind content`, у WordPress с `wp-sentry-integration` `observability` L2–L3, `DEFAULT_BASELINE` — `@v1.23.0`; строка хука нового проекта называет классы сета; тест `bundled-set` держит baseline, копию сета и зеркала на одном теге. На выпущенном, m3 и lft: `init --kind content --dry-run` пустого репо — `kind = "content"`, baseline `@v1.23.0`; клон t23b-content — `mise.toml` без изменений. 0.83.1 (2026-12-07, `e35f8d2`) — `vdx take`: ссылку полки ставит только основной проект, worktree — без ссылки, в той же команде или позже; `shelve` worktree — отказ, код 2; `missingRefs` пропускает только `refs/remotes/*/HEAD` и `refs/stash` — `refs/shelf/was/<дата>/HEAD` второго клона уходит в проект; что машина записала одна (`<место>.own/`, сброс клона, путь памяти, набор рядом со вторым клоном, клон второго checkout) — скан и сход Syncthing до паузы или до конца команды и перезапуска сессий, не сошлось — `⚠`, код 4 (письма infra-hq `take-worktrees-one-shelf-link`, `take-skips-any-head-ref`, `settle-after-own-unscanned`; `claude-memory-in-project` DL #34, #35, `cf78b19`). На выпущенном, m3 и lft: справка `take`/`shelve` — строки worktree. 0.83.0 (2026-12-04, `dca3176`) — шаг одной машины в папке, которую переносят и другие, — только после схода Syncthing на пути (`cli/src/settle.ts`: скан на каждой, обмен индексами по `sequence`, ничего не ждёт): до вопросов и после подготовки — старое место, после паузы — новое, до `keepOwn`, возврата своего и пути памяти; не сошлось — отказ до паузы, после неё шаги названы командами на потом (`vdx shelve '<место>'`, `vdx take '<место на столе>'` — новое: возврат своего проекту на месте, `vdx doctor --fix`); второй клон `take` — все пространства ссылок и верх `.git`, кроме имён git, в `git/` набора; `shelve` второго checkout при месте, занятом клоном того же репо, — ссылки в клон, своё рядом, checkout уходит на каждой машине (письма infra-hq `move-syncthing-divergence`, `shelve-second-clone-place-taken`: 8 138 копий конфликтов после волн 04.12; `claude-memory-in-project` DL #31–#33, `f09df58`, `8ea3f58`). Модель на двух Syncthing: без схода 6 копий, со сходом ноль; живой `vdx move` пробы на столе m3 и lft — сход после паузы 2 мин 28 с, копий нет. На выпущенном, m3 и lft: `shelve finra-compliance-lifesaver --dry-run` — одна строка второго checkout. 0.82.1 (2026-12-04, `1ad0634`) — своё при `shelve`/`take` сверяется `diff -rq --no-dereference`: ссылка — как ссылка, битая не ошибка; возврат видит битую ссылку на месте — другая остаётся, названа (письмо infra-hq `shelve-own-broken-link`: `node_modules` bookmap с битой ссылкой — `✗ did not copy`, код 4; `claude-memory-in-project` Sidetrack #13, `f8ea483`). На настоящем `node_modules` bookmap (m3): `diff -rq` — 2, `--no-dereference` — 0. 0.82.0 (2026-12-04, `7aa34c5`) — `vdx take`: ветки второго клона (локальные и удалённые), чьей вершины не достигает ни одна ссылка проекта, и теги, которых у проекта нет, до паузы уходят в проект под `refs/vdx-second-clone/<дата>/`, план их называет (письмо infra-hq `take-second-clone-refs`: `take` 0.80 заменил ссылкой клон `finamtrade-modules` с 14 ветками сервера, тегом и `master`; `claude-memory-in-project` DL #30, `a6a0ede`). Холостой `take` по 121 проекту `~/AI Projects`: 13 вторых клонов без своего, у шести есть что переносить. На выпущенном, m3 и lft: `take kratos-admin --dry-run` — ветки и тег в строке второго клона. 0.81.0 (2026-12-04, `5a3948b`) — `vdx shelve`: запись внутри папки игнорируемого из того же списка уходит с папкой (git отдаёт `.claude/`, `.claude/memory/`, `.claude/settings.local.json` — был `✗ .claude/memory did not copy`, код 4, письмо infra-hq `shelve-own-nested-entries`); `vdx shelve` клона, который уже на полке, кладёт своё рядом и ставит клон на ветку сервера без переноса (было: отказ, код 2), строка `✗` называет эту команду повтора (`claude-memory-in-project` DL #29, `2967908`). На выпущенном, m3 и lft: `shelve --dry-run` клона directus на полке — `.claude` один раз, код 0. 0.80.0 (2026-12-03, `d3676cb`; на m3 и lft его ставил владелец: сервер tmux lft остался без резолвера, Sidetrack #6 `restore-after-any-crash`) — `vdx ai --new` (и профиль без `resume_args`) при агенте проекта на другой машине стартует без вопроса: здесь он и так шёл рядом с любым агентом, сессии другой машины видны в боковой панели cmux; вопрос остался у `--focused "<тема>"` при похожей работе там и у нового разговора, который vdx выбрал сам без терминала (`vdx-ai-predictable` DL #34, `3605d66`). Сухой прогон `mediko --new` из дерева при `mediko@m3` — без строки «an agent of this project» (0.79.0 её давал). 0.79.0 (2026-12-03, `01ee87f`) — новый разговор при агенте проекта на другой машине: HQ-сессия и сессия intercom там вопроса не дают, `--focused "<тема>"` спрашивает только о сессии там с общим словом темы или заголовка разговора и называет слова, `--focused` без темы — без вопроса; `--new` при обычной сессии там спрашивает, как раньше (`vdx-ai-predictable` DL #33, `hq-session-mode` Sidetrack #2, `37e4289`; строка штаба ObsidianVault спросила о самой HQ-сессии m3). На выпущенном, lft: сухой прогон `mediko-hq` при `mediko-hq@m3-hq` — `--focused "<тема>"` и `--new` без строки «an agent of this project» (0.78.0 её давал). 0.78.0 (2026-12-02, `f132993`) — `vdx ai --hq --conversation <id>` ведёт в названный разговор: HQ-сессия здесь в другом — разговор идёт рядом обычной сессией, без метки HQ, она остаётся как была, `note:` называет `--hq --restart --conversation <id>` (до того — подключение к ней; лист global-auth-gap 02.12 дал такие строки входа, `hq-session-mode` DL #12, `5e018e4`); так же Enter на 👑-строке списка (был отказ); голый `--conversation` разговора, где идёт HQ-сессия, — подключение к ней; разговор HQ-сессии — не строка «продолжить» ни в списке, ни в `--list --json`. И `vdx ai`, набранный в shell после выхода агента, закрывает оставленную сессию из одного shell (`cmux-sidebar-all-tmux-sessions` DL #7, `6ccfb74`). На выпущенном, lft: сухой прогон строки листа `--hq --conversation 87e502f5…` — `note:` и новая сессия `global-auth-gap@lft`, HQ-сессия в `aside`. 0.77.0 (2026-12-02, `1979400`) — `vdx ai --watch` — зеркало (`cmux-sidebar-all-tmux-sessions` DL #5, #6, `6550211`; письма infra-hq `cmux-watch-tabs-race-forgotten`, `cmux-watch-mirror-no-closed`): памяти «закрыта руками» нет — пропавшая вкладка живой сессии возвращается, своя при втором терминале места закрывается, ушедшая в другую сессию забывается; интерактивный `vdx ai` метит сессию `@vdx_attaching <место> <мс>` до attach — `--sessions` считает её показанной 3 мин; счёт проходов — только по свежему чтению машины; вкладка, которой cmux не дал в список сразу, — по `ref`. На выпущенном, m3 и lft: `vdx ai --sessions`; метка — на отдельном сервере tmux m3; наблюдатели на 0.77.0 ещё не перезапущены. 0.76.0 (2026-11-29, `a505411`) — выпуск 4 ТЗ стандарта проекта (`new-project-standard` DL #11, `587b0e9`): `vdx init --kind site|sandbox --url` — класс в манифест (в готовый `mise.toml` только эти ключи блока `[_.vdx]`, `applyManifestKeys`), в конце — «What next»; без `--kind` — строка, как его задать; `vdx audit --check` — строка для хука плагина 0.16.0 (`cli/src/audit-check.ts`): проект с классом ниже стандарта (офлайн, `unknown` не считается) или вершина git младше 14 дней без манифеста, иначе тишина. На выпущенном, m3 и lft 0.76.0: пустой репо — строка «a new project without a vdx manifest», хук из репо с npm-vdx — та же строка в `additionalContext`. 0.75.0 (2026-11-29, `a343f81`) — выпуск 3 ТЗ стандарта проекта (`new-project-standard` DL #10, `499113e`): `[_.vdx] kind` и `url` в манифесте; цели класса — `kinds.<класс>.targets` сета (override проекта сильнее), `kind` в отчёте и JSON; предикаты `manifest_kind`, `deploy_not_by_hand`, `vercel_after_ci`, `tracked_file_contains`, `live_share_card` (`cli/src/site.ts`: живая главная по `url` — og:image на хосте сайта, 200 `image/png` 1200×630; дочерний node, как `hosting.ts`); сет `@v1.21.0`. На выпущенном, m3 и lft: клон сайта на Grav с `kind = "site"` — `site-deploy` L4, `site-share-card` L3, `branch-protection` L4; vorobyev.org (lft) — `branch-protection` L4. 0.74.0 (2026-11-28, `e422403`) — выпуск 2 ТЗ стандарта проекта (`new-project-standard` DL #6, `2d8c288`): `vdx audit` — раздел «What next» (JSON и MCP — `per_axis[].next`): следующий уровень каждой оси ниже цели, недостающее словами (`cli/src/next-step.ts`) и `hint` уровня или реализации стека из сета; шапка — `scored_with`, каким сетом оценено, и строка `baseline` для `mise.toml`, когда манифест называет другую версию; ось для стеков при стеке `unknown` — «not checked» с `vdx init --stack`, не `excluded` (ось с ложным `applies_when` — по-прежнему `excluded`); манифест vdx — `@v1.20.1`. На выпущенном, m3: пустой репо — «What next» и «no manifest names a baseline: `vdx init`». 0.73.0 (2026-11-28, `b7b74fa`) — выпуск 1 ТЗ стандарта проекта (`new-project-standard` DL #5, `7a35815`): `package_present` с `anywhere: true` — SDK в любом отслеживаемом `composer.json` / `package.json` вне `vendor/` и `node_modules/` (`git ls-files`; вне git — корень); `composer -d <dir>` / `--working-dir` — в шаблоне тестов `ci` и в разборе задач; `DEFAULT_BASELINE` и копия рубрики — сет `@v1.20.1`. На выпущенном, m3 и lft: сайт на Grav — `ci` L4, `observability` L3; vorobyev.org — `static-analysis` L1. 0.72.0 (2026-11-28, `eeffb9f`) — `vdx ai --list --json`: строки списка для программы, у каждой `lastPersonTurnAt` и `lastTurnBy` (`person` | `session` | `working`), правило — как `chat_turns` echelon (`vdx-ai-predictable` Sidetrack #26, `1bb30c1`); вывод `vdx ai` больше 64 КБ через трубу выходит целым (`exitFlushed`); `vdx ai --watch` — своя вкладка cmux, группа «tmux»: сессии tmux машин без терминала этого места — вкладками с голым `tmux attach`, кончившаяся — вкладка закрыта, закрытая руками — до нового старта сессии; `--watch --detach` — строка для `~/.zshrc`; `vdx ai --sessions` — отчёт для наблюдателя другой машины (`cmux-sidebar-all-tmux-sessions` DL #2–#4, `f8536f9`, `12201ff`, `9787619`). На выпущенном: m3 — `--list --json`, lft — `--sessions` (10 сессий); наблюдатель из исходников у владельца на m3 — 5 вкладок, все подключены. 0.71.0 (2026-11-27, `0f1f69e`) — список `vdx ai`: `ctrl-o` (в простом списке `<n>@<машина>`) — разговор, который никто не ведёт, на другой машине профиля, только где его копия самая свежая (список машин с копией у каждой); явный `--conversation` спрашивает другие машины — идёт там или их копия впереди: «Continue it on <машина> instead? [Y/n]», без терминала — ничего, код 4; правило «впереди» — длиннее, при равной длине новее на 2 с (`vdx-ai-list-owner-findings` п. 5, DL #8, `e11825d`, `3f08b8f`); `vdx ai@<машина>` после обрыва ssh во вкладке cmux ждёт ответа машины и возвращается в ту же сессию по метке, новую не создаёт, свой keepalive 10 × 3, «связь была» — по `LocalCommand` (`restore-after-any-crash` Sidetrack #5, DL #10, `0b99bd2`). На выпущенном, m3: `--conversation --dry-run` — строка о молчащей lft; из исходников m3 ↔ lft — «runs on m3 right now», `ctrl-o` с копиями обеих, обрыв подставной сессии — снова в ней. 0.70.0 (2026-11-27, `70581f0`) — список `vdx ai` по вопросам владельца (`vdx-ai-list-owner-findings` пп. 1–4): 🎯-строка продолжается как `--focused --conversation <id>` (Enter, без вопроса, другая машина, команда под строкой), голый `--conversation` focused-разговора — строкой, как вернуть focused; разговор, закрытый самим агентом (`vdx ai --close`, `intercom.sh close`), — ✅, та же строка в тексте задачи — нет; в «all conversations» — HQ-разговоры с 👑, продолжаются как `--hq --conversation`; опция панели `@vdx_by` (`hq` | `letter` | `agent`) — кто запустил, 🤖 в списке, строка в `--check` (`404c7a8`, `73b712d`). На выпущенном, m3: `--list` t23b-program — 🎯-строки с `--focused --conversation`. 0.69.0 (2026-11-27, `d58a3aa`) — `vdx ai` ждёт агента, пока идёт логин-шелл старта: до 90 с вместо 10, к сроку шелл жив — «not up yet», код 4, без нового старта; второй старт той же сессии ждёт первый столько же, не 15 с (`intercom-session-mode` Sidetrack #11, письмо global-auth-gap `intercom-detach-false-not-running`, `11db125`); несколько `--settings` из `args` и правил — один флаг на месте первого, JSON по ключам, повтор ключа — из позднего правила (`hq-session-mode` Sidetrack #6, `ceaf216`). На выпущенном, m3 и lft: `--dry-run --hq` в проекте echelon — один `--settings` с `idleCompaction` и `enabledPlugins`. 0.68.0 (2026-11-22, `7d6e261`) — `vdx take <проект> [--in <группа>]` на стол (`move.desk`) с относительной ссылкой на полке (`move.shelf`): прежнее место, место чистого второго клона его remote, иначе `<хост>/<путь из remote>`; `vdx shelve` — на место ссылки, своё (ветки не на сервере, stash, правки, игнорируемое, что Syncthing возит) — в `<место>.own/<дата> shelve/`, клон на ветку сервера, следующий `take` возвращает; шаги на полке — каждая машина в паузе Syncthing (`claude-memory-in-project` DL #26–#28, `6fa308d`, `32775c7`); `DEFAULT_BASELINE` — сет `@v1.19.0`. На выпущенном, m3 и lft: `vdx take … --in GA --dry-run` — ссылка на обеих. 0.67.0 (2026-11-21, `c8256e0`) — правило `agent.when[]` с `session: hq | intercom | focused` действует только в такой сессии: профиль даёт HQ `--settings` со сжатием в простое (порог 350k через `env`), остальным нет; в другой сессии правило не в `matched` и не недостающее для `--check` (`hq-session-mode` DL #11); плагин 0.15.15. На выпущенном, m3 и lft: `--dry-run --hq` — правило первым, обычный старт без него. 0.66.0 (2026-11-20, `995f458`) — `vdx ai --hq` в проекте-руках: штаб — по `echelon hq <корень>`, держателя роли `access-layer` называет каталог intercom (`cli/src/hq.ts`); назван другой проект — в терминале вопрос, Enter открывает HQ-сессию штаба, без терминала и с `--no-input` — отказ, код 2, со строкой для неё; `--restart` не спрашивает (`hq-session-mode` DL #10, письмо www.t23b.org `hq-session-on-hands-project`); плагин 0.15.14. На выпущенном, m3 и lft: `--no-input` в www.t23b.org — код 2. 0.65.0 (2026-11-20, `b8bf474`) — список из `~`: все сессии tmux машин профиля (сессии без агента и агенты вне `~` — строкой с командой панели), группа `NOT OPEN HERE` первой, строка сессии только подключает (`vdx ai --attach <сессия>`), сессии intercom вне списка (`vdx-ai-predictable` DL #32, письмо nas-info `vdx-list-all-tmux-sessions`). 0.64.0 (2026-11-20, `d7065a7`) — `vdx move` переносит пути zoxide на каждой машине профиля после своего `mv` (`claude-memory-in-project` DL #25, письмо nas-info `vdx-move-zoxide-paths`); ssh `vdx move` замечает мёртвую связь за 30 с; сессия, открытая с двух машин, в списке называет обе (`vdx-ai-predictable` DL #32, шаг 1 из 3). 0.63.0 (2026-11-19, `a795d8c`) — предел сессий intercom на машину (одна на 5 ГБ, не меньше двух: lft 3, m3 4; `@vdx_stays` и замершие в `waiting` дольше 30 мин не считаются), сверх — очередь: строка `⏸ queued:` в stdout, код 5; место закрытой — старейшему в очереди (`cli/src/intercom-queue.ts`, письма infra-hq и ai-dev-plugins, `intercom-session-mode` DL #13); плагин 0.15.13. 0.62.0 (2026-11-19, `abbb115`) — Claude Code не стартует, пока его транскрипты (`~/.claude/projects`) ведут на несмонтированный том: `--restore` ждёт до 10 мин, проект на таком томе сохраняет запись (раньше стиралась), старт ждёт 60 с и код 4 (`cli/src/reach.ts`, письмо nas-info `projects-link-mount-race`, `vdx-ai-predictable` DL #31); `DEFAULT_BASELINE` — сет `@v1.16.1`. 0.61.0 (2026-11-19, `e2fc739`) — вкладки cmux возвращает один `--tab`: строку cmux `cmux restore --surface` снимает с терминала до подключения (до 5 с, `~/.cache/vdx/tab.log`), вкладку без записи берёт по привязке cmux до старта; на другой машине незнакомый `TERM` — `xterm-256color`; «показана» — только терминалом этой машины; cmux получает каталог проекта (`surface.report_pwd`); строка возврата в списке — `↩` и имена вкладок (`restore-after-any-crash` DL #8, #9; проверка — следующий перезапуск cmux). 0.60.1 (2026-11-17, `b49d57a`) — два старта подряд: агент моложе двух минут — не пустое место, имя сессии со
стартующим агентом не занимается (`vdx-ai-predictable` Sidetrack #24, письмо echelon); вопрос другой машине по ssh — с
пределом времени (`restore-after-any-crash`, `2e8cba7`). 0.60.0 (2026-11-17, `f987e4d`) — список `--focused` с курсором (fzf: курсор на новой, набранное — её тема) и
`--prompt` — первое сообщение focused-сессии отдельно от темы (`vdx-ai-predictable` Sidetrack #20, #23, DL #30);
вместе с ним в 0.59.0 — тема focused — опция панели tmux и `--restart --focused` с тем же разговором (Sidetrack #21,
#22). 0.59.1 (2026-11-17, `0169b3c`) — `--restore` и голый `vdx ai` не считают потерянной вкладку, которую знает
только привязка cmux, и не набирают во вкладку, чья сессия уже открыта в другой (`restore-after-any-crash` DL #6,
`34eab8e`); на выпущенном `--restore --dry-run` на lft и m3 — ложных вкладок нет. 0.59.0 (2026-11-17, `8ba686f`) — `vdx ai --restore` возвращает всё после любого падения: агентов здесь, на
других машинах профиля, вкладки cmux, потерявшие сессии, и вкладку, где набран; `r` в голом `vdx ai` — то же; tmux
получает настоящее устройство вкладки и при `</dev/tty`, запись вкладки стирается только после подключения, которое
было; `--tab` после перезагрузки ждёт свою сессию (`restore-after-any-crash` DL #1, #4, #5, `0bc316f`);
`--restart --focused` продолжает разговор (`vdx-ai-predictable` Sidetrack #22, `8dcdb5e`); тема focused — опция
панели tmux (Sidetrack #21, `a13ef02`). Вживую на выпущенном: подключение через `/dev/tty` — код 0 на lft (x86_64) и
m3 (arm64); `--restore --dry-run` на обеих — ложные «потерянные» вкладки, исправлено в 0.59.1. 0.58.1 (2026-11-17, `03dab92`) — `n` в списке `--focused` после focused-сессий другой машины стартует без
вопроса «anyway? [y/N]» о них, простая сессия там по-прежнему спрашивается (`vdx-ai-predictable` Sidetrack #20);
длинная тема обрезается в строке списка (`dc8795c`). 0.58.0 (2026-11-15, `f1c7f41`) — тема `--focused` — поиск по идущим focused-сессиям, ключи `-y`/`--yes` и
`--no-input` (`vdx-ai-predictable` DL #29, Sidetrack #19); `vdx move` чинит связь git worktree (`claude-memory-in-project`
Sidetrack #7); событие `pre-commit-line` в `git.hooks` (`vdx-push-waits` DL #2); `session.always_list` не читается
(DL #28); план `--dry-run` называет, куда пойдёт старт. На выпущенном (m3): `-y --no-input` — код 2; план — `attaches
to "vdx@m3"`; `vdx move` limeflow — семь worktree в плане; `--focused "очередь кристаллов" --dry-run` в echelon —
`echelon@m3` и `echelon@lft-2` (с lft через `--report`), слова совпадения. 0.57.0 (2026-11-14, `0e51fcb`) — «left after a look» в списке `vdx ai`: `/clear` больше чем через сутки после
последнего набранного; поле `history` в `--report` (`vdx-ai-predictable` DL #27, Sidetrack #18, письмо nas-info
`picker-mtime-and-dismiss`, итог отправлен). 0.56.1 (2026-11-13, `b7deab9`) — `vdx ai --tab` оставляет cmux 0.65 местную вкладку, которую он возвращает
сам; `@vdx_tab` — список меток (`vdx-ai-predictable` DL #26, письмо nas-info `cmux-restore-typed-into-claude`,
итог отправлен). 0.56.0 (2026-11-13, `94b7a70`) — `vdx ai --close` закрывает и фокус-сессию, которую не запускал и не
подключал человек; `--focused --detach` не спрашивает о другой машине, отказ без терминала называет причину
(`vdx-ai-predictable` DL #25, письмо echelon `focused-session-self-close`, итог отправлен).
0.55.1 (2026-11-13, `9b348a4`) — аудит: корень со своим манифестом не подменяется папкой рядом (письмо
vorobyev.name `audit-primary-subpackage-legacy`, итог отправлен), `DEFAULT_BASELINE` — сет v1.15.1.
0.55.0 (2026-11-12, `1e7cc1c`) — список `vdx ai` группами и столбцами, в терминале с fzf — выбор курсором
с панелью строки; упавшие с tmux агенты чужих проектов — строкой под списком; `vdx ai --restore --forget`
(`vdx-ai-predictable` DL #23, #24). 0.54.0 (2026-11-11, `f6365a2`) — `*.<домен>` в `git.personal_hosts`, сет v1.14.0 (`claude-memory-in-project`
DL #23); `vdx ai@<машина>` из панели tmux — клиент терминала уступает место, tmux в tmux нет (`vdx-ai-predictable` DL #22).
0.53.0 (2026-11-11, `7aa984f`) — `vdx ai --tab`: вкладка cmux обратно в свою сессию после перезапуска cmux
(`vdx-ai-predictable` DL #19); в списке значок машины только у идущего, старты мимо списка — строками списка (DL #20);
новый агент не встаёт в сессию, которую показывает другой терминал (DL #21); плагин 0.15.4. 0.52.1 (2026-11-10,
`33027d8`) — `--restart` изнутри сессии — про неё (DL #18). 0.52.0 (2026-11-08, `295d3fe`) — `--hq` как фильтр, штаб —
строка списка (DL #16), `--restore` сессии intercom (`intercom-session-mode` DL #12), плагин 0.15.2. 0.51.1 (2026-11-06,
`c3c6f94`) — место человека читается до того, как старт чистит окружение (DL #15). 0.51.0 (2026-11-05, `2956049`) —
значки сайдбара в списке, `session.machine_icons`, `session.always_list`, `--focused "<тема>"` берёт свою сессию
(DL #14), сет v1.13.0. 0.50.0 (2026-11-04, `4aca1bf`) — `@vdx_state` для сайдбара (DL #13), плагин 0.15.0. 0.49.3 (2026-11-04, `fd67ddc`) — запись для восстановления пишется и агентам, которых хук не видел
(запущены до 0.46), по живому процессу (`vdx-ai-predictable` DL #12). 0.49.2 (2026-11-04, `ea18cb9`) — два старта `--intercom` разом дают одного агента (`intercom-session-mode` DL #11). 0.49.1 (2026-11-03, `8ca3548`) — знак HQ-сессии `👑 HQ` (`hq-session-mode` DL #9). 0.49.0 (2026-11-03, `2be8326`) — HQ-сессия `vdx ai --hq`, тема `--focused` как первый промпт (`hq-session-mode`), сет v1.12.0, плагин 0.14.0.
0.48.0 (2026-11-03, `5ce6131`) — «сессия intercom» в словах и имени tmux, поднятая человеком остаётся, панели без вопроса
oh-my-zsh (`intercom-session-mode` DL #9, #10). 0.47.0 (2026-11-02, `68ff36f`) — `vdx ai` переподключает свой терминал, когда сервер
tmux упал под ним, а `--restore` вернул сессию (`vdx-ai-predictable` DL #11). 0.46.0 (2026-11-01, `6d86a75`) — восстановление после падения tmux (`vdx-ai-predictable` выпуск 3,
DL #9, #10): запись панели агента хуком (`cli/src/restore.ts`), `r` и Enter в списке после падения,
`vdx ai --restore`; сет v1.11.0, плагин 0.13.0. 0.45.0 (2026-11-01, `439517b`) — поиск разговора по фразе с экрана (`vdx-ai-predictable`
выпуск 2, DL #8), плагин 0.12.1. 0.44.1 (2026-10-31, `aa3e27f`) — исправления живой проверки списка (DL #7). 0.44.0 (2026-10-30,
`4d0de31`) — один список `vdx ai` (выпуск 1), с ним `5f844e2` (описание cmux, поставленное руками).
0.40.0 (2026-10-27, `f773ca3`) — `vdx move` (`claude-memory-in-project` DL #17, #18):
перенос проекта на всех машинах профиля, живьём на двух станциях; `move.after` в профиле (сет v1.9.0),
`DEFAULT_BASELINE` `@v1.9.0`; на lft и m3. 0.39.2 (2026-10-24, `aaecf94`) — старый путь памяти, который ведёт в папку
по ссылке на её прежнем месте, — перенос: `--fix` переносит и разговоры (`claude-memory-in-project`
DL #15); registry показал её через ~105 с. 0.39.1 (2026-10-24, `287cae3`) — общая память клонов одного репо
(`claude-memory-in-project` DL #14): `vdx doctor` не предупреждает о пути из
`.claude/settings.json` под git в другой клон того же репо; registry показал её через 112 с.
0.39.0 (2026-10-24, `024f4d1`) — `DEFAULT_BASELINE` `@v1.8.0`; память после переноса —
заметки старых сессий со строками индекса, путь второго клона в `settings.local.json`,
доверие Claude Code к папке (`claudeTrusts`): строка после переноса и отказ `vdx ai
--detach`; строка «сначала wrap» перед перезапуском в новый разговор
(`claude-memory-in-project`); registry показал её через 111 с после `npm publish`. 0.38.0 (2026-10-23, `f1d338d`) —
сторож коммита памяти `vdx doctor --staged`, «личный» — кто читает (зеркала в
`git.personal_hosts`), `vdx doctor` видит названную папку без git, домашний каталог —
не проект. 0.37.1 (2026-10-23, `1b93cef`) — вопрос
«под git?» в `vdx doctor --fix` при отчёте не в терминал, строка о разговорах
сессии intercom. 0.37.0 (2026-10-23,
`6b28794`) — память Claude Code в проекте (`claude-memory-in-project`), сет v1.7.0
внутри. 0.36.0 (2026-10-22, `a766140`) — сессия intercom `vdx ai
--intercom` и `vdx ai --close` (`intercom-session-mode`), отвергнутый вход
Bitbucket (`hosting-extension` DL #20), сет v1.6.1 внутри, `vdx publish` без
терминала — отказ до bump, 5xx npm — сбой npm, не вход; registry показал её через
112 с после `npm publish`. 0.33.0 (2026-10-20, `6587434`) — `branch-protection` на GitLab
(`hosting-extension` DL #12); токен — только своему хосту.
0.32.1 (2026-10-20, `543d937`) — ожидание `vdx push` спрашивает
снова, если GitHub не ответил (0.32.0 остановился на одном `ETIMEDOUT`); registry
показал его через 262 с после `npm publish`. 0.32.0 (2026-10-20) — у «не выполнено» причина: предикат отвечает `{ no }`, отчёт —
раздел «Not met», JSON — `not_met`; первым её называет `branch-protection`
(`hosting-extension` DL #11). 0.31.3 (2026-10-19) — `vdx doctor` называет токен
GitHub и работает ли он; `vdx publish` ждёт registry до 10 мин от `npm publish`
и спрашивает, если в пакете ничего не менялось с тега текущей версии
(`hosting-extension` Sidetracks #7, #9, #6). 0.31.2 (2026-10-19, `1e2dbe6`) — второй агент рядом с идущим — в
своей сессии tmux (`<имя>-2`, `-3`…), а не окном, которое уводило все
терминалы сессии (`vdx-ai` DL #36); registry показал версию позже 3 мин
ожидания (`hosting-extension` Sidetrack #9). 0.31.1 (2026-10-19, `8e26027`) — `vdx push` ждёт коммит, которого
GitHub сразу после push ещё не показывает (422 «No commit found»), а до push
спрашивает проверки только при втором `vdx push`; vdx в проекте, который
закрепил старый node (`bin/node-guard.cjs`, kratos с `.nvmrc` v16.19.0).
Выпущен рабочим CLI; push `b4a35b1` и push выпуска прошли гейт с первого раза.
0.31.0 (2026-10-18) — `vdx push` и выпуск через проверки
ветки (`src/gate.ts`, `hosting-extension` DL #8–#10); распознаватель хуков не
считает гейтом переменную, которая только выпускает хук (`VDX_GATE_PUSH`).
0.30.0 (2026-10-18, с m3) — второй `vdx publish minor` без
изменений: код 0.29.0. 0.29.0 (2026-10-15) — `branch-protection` L3
спрашивает GitHub (`src/hosting.ts`, кристалл `hosting-extension`). 0.28.0 (2026-10-14) — сет v1.5.0: `observability` и
`mock-infra` только у приложения (`vdx-dogfooding` DL #15); путь в `has_file` и
`file_contains` — с регистром, как написан, и на macOS (Sidetrack #4). 0.27.0 (2026-10-14) — пол Node 22: `engines`, `vdx doctor`
(`vdx-dogfooding` DL #13); на Node 20 npm теперь предупреждает, vdx там не
стартует. 0.26.0 (2026-10-14) увёз манифест в `[_.vdx]` (`vdx-dogfooding`
DL #10) и сеты v1.4.1 и v1.4.2; плагин 0.9.3 — скилл `vdx-discover` о
`[_.vdx]`. Порядок выпуска — «Выпуск CLI» и «Выпуск плагина» в
[CLAUDE.md](CLAUDE.md).

---

## Карта репо

```
vdx/
├── CLAUDE.md, HANDOFF.md, README.md, PROJECT_CHANGELOG.md
├── mise.toml            ← словарь vdx: build, check, test, test:smoke (stack=meta)
├── Makefile             ← те же задачи через npm, без mise; `make build` — typecheck,
│                          а `mise run build` — npm install
├── .vdx-overrides.yml   ← secrets-config, shared-infra, shared-infra-drift — не про vdx
├── .githooks/pre-push   ← `check`, `test`, `test:e2e` перед push; включает
│                          `prepare` в `cli/package.json` (`mise run build`)
├── .github/workflows/ci.yml   ← check и test на push в main и на PR
├── .github/workflows/audit.yml ← check:code:security по понедельникам
├── .github/dependabot.yml     ← обновления npm (cli/) и actions — раз в месяц, по PR на экосистему
├── marketplace/         ← inline-маркетплейс для чужих (README); у владельца плагин
│                          едет через VoDmAl/ai-dev-plugins
├── plugin/              ← плагин Claude Code: SessionStart → vdx ai --check,
│                          vdx doctor --check и vdx audit --check; после vdx_up —
│                          запись пути успеха; skills vdx-ai, vdx-discover, new-project
├── cli/
│   ├── src/             ← index.ts (команды), ai.ts + conversations.ts (vdx ai),
│   │                      audit/evaluator/predicates/scoring/rubric/facts (аудит),
│   │                      hooks.ts + personal-hooks.ts + doctor.ts, publish.ts,
│   │                      init.ts, run.ts, vocabulary.ts, mcp-server.ts, …
│   ├── tests/unit/      ← vitest
│   ├── tests/e2e/       ← пакет из `npm pack` во временном префиксе (`test:e2e`)
│   └── smoke.sh         ← аудит трёх калибровочных проектов (локальные пути)
└── docs/
    ├── decisions.md     ← ⭐ D1–D14, открытые вопросы, наблюдения
    ├── architecture.md  ← карта модулей cli/ и путь вызова
    ├── specs/           ← rubric-format, manifest-format, overrides-format,
    │                      environment-format, mcp-api, drift-algorithm + зеркала
    │                      vdx-rubric.example.yaml, vdx-environment.example.yaml
    ├── tasks/           ← кристаллы
    ├── maturity-rubric.md, landscape.md, decision.md, research/
```

**Рядом:**
- `/Users/vdm/AI Projects/vdx-rubric-vodmal/` — canonical сет
  (github.com/VoDmAl/vdx-rubric-vodmal, public). `~/.vdx-environment.yaml` —
  симлинк в него. Правила синхронизации и semver — CLAUDE.md.
- Калибровочные проекты (не эталоны): telegram.vorobyev.name (PHP, много
  инструментария от проб), www.t23b.org (PHP, mid), trading-tools-bookmap
  (Node/TS, смешанный). Пути — CLAUDE.md.

**Станции:** lft (`work-imac`) и m3 (`imac-m3`). vdx, git, tmux на них ставит
nas-info; новый релиз из npm доезжает с ближайшим topgrade. Сейчас: git 2.54
на lft и 2.56 на m3, tmux 3.6a и 3.7c. `ssh m3` и `ssh lft` в BatchMode
работают с любой станции, и из ssh-сессии тоже (nas-info, 09–13.10). Кроме
одного случая: lft перезагрузилась и никто не вошёл — агента ключей нет, и
`ssh m3` из ssh-сессии на lft получит отказ.

---

## Решения

Полностью — [docs/decisions.md](docs/decisions.md); решения внутри задачи —
Decision Log её кристалла.

| ID | Решение |
|----|---------|
| D1–D2 | Рубрика принадлежит человеку/организации; иерархия general → стек |
| D3 | Раннер — mise, не свой |
| D4 | Манифест — `mise.toml` + блок `[_.vdx]` (до 0.26 — `[vdx]`) |
| D5, D10 | Аудит: готовый сбор фактов, своё — рубрика и drift; движок нативный |
| D6 | Упаковка для Claude Code — плагин (MCP + skill + hook) |
| D7 | Скоринг: критичные оси — минимум, вспомогательные — ≥ 80 % |
| D8 | `shared-infra` — качество подхода, не дрейф файлов |
| D9 | Override — `.vdx-overrides.yml` |
| D11 | Сет — отдельный git-репо с semver-тегами |
| D12 | `publish` — седьмой глагол, только для библиотек; `deploy` (D13) отложен |
| D14 | `vdx ai`: агент стартует по личному профилю, не вшитому в CLI |

---

## Гочи, которых не видно из файлов

1. **Уровни рубрики — дельты.** `levels.LN.requires` — дельта к L(N−1),
   уровень — максимальный непрерывный (`rubric-format.md`, «Семантика
   уровней»).
2. **Калибровочные проекты — не эталоны.** Много инструментария ≠ образец
   (N4 в decisions.md).
3. **Личные хуки идут на каждом коммите машины** — и во временных репо
   тестов. С Git 2.54 хуки берутся из `~/.gitconfig` (`hook.<имя>.command`), и
   `core.hooksPath` их не выключает. Тест, который коммитит, зовёт git с
   пустым `GIT_CONFIG_GLOBAL` и `GIT_CONFIG_NOSYSTEM=1` (так в `author`,
   `doctor`, `personal-hooks`, `publish`).
4. **tmux < 3.5 печатает вывод `run-shell` в панель, а не вызывающему.** На
   раннере CI (ubuntu) tmux 3.4: ответ сервера tmux брать из файла.
5. **Тесты tmux в `ai.test.ts` зависят от порядка.** `vitest -t <фильтр>` их
   роняет — гонять файл целиком. Под нагрузкой машины полный прогон
   иногда упирается в таймауты (doctor, `--version`) — перезапустить, прежде
   чем чинить.
6. **`mise exec` / `mise run` сами ставят инструменты** в кеш mise машины.
   Проверка с другой версией Node — побочный эффект на станции; убрать —
   `mise uninstall node@<версия>`.
7. **Логи GitHub Actions анонимно — 403.** Причина падения теста — в
   аннотациях check-run (`/repos/VoDmAl/vdx/check-runs/<job id>/annotations`).
8. **`.git` синхронизируется между станциями.** Копии `*.sync-conflict-*` в
   `.git` останавливают подготовку коммита: сравнить с оригиналом, удалить.
   За индексом — наблюдение в Next actions vdx-ai.
9. **`npm i -g <клон>` на станции живёт до цикла nas-info** (~15 мин) — его
   заменит пакет из npm. Неопубликованное проверять в `cli/`:
   `npm run vdx -- <команда>`.
10. **Комбайн.** «Давай напишем свой X» — скорее всего, ошибка: сначала
    искать готовое.
11. **Push в `main` — только `vdx push`, с 2026-10-18.** `main` под защитой:
    прямой `git push` GitHub отклонит. `vdx push` кладёт коммит в
    `vdx-gate/main`, ждёт `cli (node 22)` и `cli (node 24)` (около 6,5 мин, замер 20–24.12.2026) и
    пушит тот же коммит в `main`; хук `pre-push` при этом проверки не гоняет
    (`VDX_GATE_PUSH=1`). Обычный `git push` в другую ветку проходит хук —
    около 1 мин 40 с. Хук сбрасывает переменные, которые git отдаёт хуку
    (`git rev-parse --local-env-vars`): иначе временные репо тестов смотрели бы
    в `.git` vdx (githooks(5)).
12. **`cli/node_modules` между станциями не синхронизируется** (`.git` и
    исходники — да). Зависимости, сменённые на одной станции, на другой
    появятся только после `npm --prefix cli ci`. Хук `pre-push` сверяет
    `node_modules` с lock-файлом первым и называет недостающие пакеты; так
    упал push выпуска 0.27.0 на m3 (`vdx-dogfooding` DL #14).
13. **В проекте со старым node vdx — два процесса.** fnm на станциях
    переключает node по `.nvmrc` (`--use-on-cd`), `env node` в запускалке
    берёт node проекта; `bin/node-guard.cjs` запускает vdx снова на `node`
    рядом со ссылкой на bin. Проверить руками — node 16 из fnm на lft:
    `~/.local/share/fnm/node-versions/v16.19.0/installation/bin/node`.
14. **Тесты из сессии `vdx ai --focused` несут `VDX_FOCUSED=1`** в агентов и
    сервер tmux, которых запускают. `ai.test.ts` его сбрасывает; новый файл
    тестов, который запускает агента, — тоже должен.
15. **Скрипты плагина идут под `/bin/sh` — на macOS это bash 3.2.** Под UTF-8-локалью (так Claude Code
    запускает хуки) `$имя` вплотную к не-ASCII символу читается вместе с его первым байтом:
    `«$topic»` давал «U+FFFD» (`focused-topic` Sidetrack #1). Писать `${имя}`; тест хука — и под
    `LC_ALL=en_US.UTF-8`. С vdm 2.67.0 такое место блокирует `shell-syntax-check` ai-dev-plugins. И heredoc внутри `$( )`:
    bash 3.2 считает его апострофы, при нечётном числе скрипт не разбирается и хук молчит (`hq-session-mode`, 2026-11-03) —
    heredoc выносить в функцию, проверять `/bin/sh -n` и `dash -n`.

---

## Полезные команды

```bash
cd "/Users/vdm/AI Projects/vdx"
mise run build          # npm install в cli/; prepare включает .githooks/
mise run check          # typecheck (с тестами), Prettier, ESLint, knip в cli/ — его зовёт CI
mise run check:code:security  # npm audit зависимостей пакета; сеть; CI — раз в неделю
mise run fix            # eslint --fix и Prettier в cli/; после правок кода — до коммита
mise run test           # unit-тесты cli/
mise run test:e2e       # пакет, каким его отдаёт npm: pack, установка, оба бинарника
mise run test:smoke     # аудит трёх калибровочных проектов (не в CI)
vdx audit .             # vdx по своей рубрике
vdx doctor              # окружение и личные хуки этой станции
npm --prefix cli run vdx -- ai --dry-run <path>   # неопубликованный CLI
```

---

## Контекст владельца

- Общение на русском, кратко. Подтверждения короткие («Окей», «Давай»).
- Делегирует автономно, когда направление ясно; материальные развилки —
  выносить явно, с рекомендацией.
- Сначала проверить, нет ли готового.
- Фиксация в файлах: Decision Log кристалла и `decisions.md`, а не память
  сессии.
- Коммит и push запускает сам; агент готовит строку коммита.
- Изменения на станциях — через nas-info (письмо по intercom), не командой
  владельцу.

---

## История

Пошаговая история весны 2026 (шаги A–Z.5, версии 0.2–0.10) — в
[PROJECT_CHANGELOG.md](PROJECT_CHANGELOG.md). Прежний HANDOFF с подробностями
каждого шага — `git show 65f5543:HANDOFF.md`.
