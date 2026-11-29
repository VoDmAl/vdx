---
title: "HQ-сессия проекта: `vdx ai --hq`, тема `--focused` как первый промпт"
slug: hq-session-mode
description: "Запускает отдельную сессию листа и входящих и уводит новую тему в свою сессию одной строкой"
status: in-progress
session-type: prd-work
created: 2026-11-03
last-updated: 2026-11-24
relates-to: ["[[intercom-session-mode/workitem|intercom-session-mode]]", "[[focused-topic/workitem|focused-topic]]", "[[vdx-ai-predictable/workitem|vdx-ai-predictable]]"]
---

# HQ-сессия проекта: `vdx ai --hq`, тема `--focused` как первый промпт

> Выросло из письма echelon `vdx/hq-session-mode` (intercom, 2026-11-03); решения владельца — кристалл echelon
> `docs/tasks/hq-session/workitem.md`, DL #2, #4, #5, #7, #10, #13.

## Назначение

**Боль.** Лист, отслеживание и входящее снаружи забивают контекст рабочей сессии и уводят нитку. Владелец: «focused - это
прям реально какая-то тема … А hq это именно про листы про обработку входящих и т.д. По сутии это если бы ты запускал
постоянно "claude -p" но только такая долгоживущая». Хочет как можно скорее пользоваться вживую и править по живому,
поэтому просят минимум.

**Кто что делает.** vdx — ключ, метка, запуск, знак, список, восстановление (этот кристалл). echelon — отметка HQ-сессии,
события канала только ей, строки хука. ai-dev-plugins — хуки vdm и побудки при живой HQ-сессии (их письмо
`hq-session-quiet`). nas-info — значок в заголовке терминала, если нужен.

**Критерий успеха.**
- `vdx ai --hq [проект]`: новый разговор в своей сессии tmux `<имя>-hq`, одна на проект и машину, запущенная —
  присоединиться; `VDX_HQ=1` у агента, хуков и MCP-серверов; правила `wakes: true` остаются; первый промпт —
  `agent.hq_args`; знак — `@vdx_topic` и описание рабочего места в cmux.
- Обычный `vdx ai` её не выбирает и к ней не присоединяется, в списке она помечена; `--restore` её возвращает; `--close`
  к ней не относится.
- `vdx ai --focused "<тема>"`: тема, заданная ключом, — сразу первый промпт; `--conversation` и повторный заход новых ходов
  не начинают.
- Подсказка плагина «🎯 вне темы» даёт готовую строку `vdx ai '<корень>' --focused "<тема>"`.
- echelon получил итог: что сделано, версия, имя переменной, правка профиля, на каких машинах стоит.

## Текущая модель

**Выпущено 2026-11-03: CLI 0.49.0 (`2be8326`, код — `a96eb97`), затем 0.49.1 (`8ca3548`, знак 👑), плагин 0.14.0, сет v1.12.0; на lft и m3. Итог echelon отправлен; первый настоящий запуск на global-auth-gap сошёлся (DL #8). Знак 👑 — в 0.49.1 и в заголовке терминала (DL #9). Открыто: правки по живому от владельца.**

- **Режим** `--hq`: метка `VDX_HQ=1`, значение режима `hq` в записи панели и в `processMode`; с `--focused` и `--intercom`
  — отказ. Читается как у соседей: `VDX_FOCUSED` важнее (DL #1).
- **Первый промпт** — поле плана `opening`: у `--intercom` из `agent.intercom_args`, у `--hq` из `agent.hq_args`, у
  `--focused "<тема>"` сама тема. Идёт только в новый разговор: при продолжении агент получил бы новый ход (DL #2).
- **Разговор.** Запуск — новый. `--hq --restart` продолжает её разговор, а не начинает новый, как у `--intercom`;
  `--hq --conversation <id>` возвращает в разговор (DL #3).
- **Знак** — `@vdx_topic` = `👑 HQ` (DL #9, до 0.49.1 — `📥 HQ`) и описание рабочего места cmux; intercom и хук плагина читают тему только у focused
  (DL #4).
- **Владельцу не мешает:** разговор узнаётся по строке хука `vdx ai --check`, как у сессии intercom; обычные запуски его не
  продолжают, в списке — строка без номера с командой входа (DL #5).

## Decision Log

### #1 / 2026-11-03 / Режим `--hq` по письму echelon: метка `VDX_HQ`, сессия `<имя>-hq`, `agent.hq_args`

**Source:** user
**Basis:** user-stated
**Basis-detail:** письмо echelon `vdx/hq-session-mode` (2026-11-03) с решениями владельца, цитаты там же. `echelon` уже читает
имя: `HQ_ENV = "VDX_HQ"` в `runtime/echelon/hooks.py:1031` (прочитано 2026-11-03).
**Context:** имя переменной письмо оставило за vdx («другое решите — скажите»); ai-dev-plugins получил то же имя в письме
`hq-session-quiet`.
**Why:** пара к `VDX_FOCUSED` и `VDX_INTERCOM`; менять уже прочитанное двумя соседями незачем. Обе метки сразу vdx не
запускает; читатель, увидев и `VDX_FOCUSED`, считает сессию focused — как в разделе README echelon.
**Implication:** `HQ_ENV_VAR` в `cli/src/ai.ts`, `hq` в `AgentMode` и `RecordMode`, ключ профиля `agent.hq_args`, новый тег
сета.

### #2 / 2026-11-03 / Первый промпт — только новому разговору, одно поле `opening` на три источника

**Source:** assistant
**Basis:** inferred
**Basis-detail:** из `claude --help` (`claude "query"` — интерактивная сессия с первым промптом) и письма: «`--conversation`
и повторный заход без тем новых ходов не начинают». Что `--resume <id> "<текст>"` начинает ход — ожидание по справке; живьём
не проверялось, потому что код такого вызова не делает.
**Context:** `--restore` и `--hq --restart` продолжают разговор HQ-сессии; `launchArgs` до сих пор всегда ставил
`intercom_args` первыми, потому что сессия intercom всегда новая.
**Why:** проверка в одном месте — `launchArgs`: `resumeArgs` пуст, значит разговор новый. Запасной путь «nothing to resume»
стартует новый разговор и получает промпт. Тема с `-` в начале не идёт промптом: claude прочёл бы её как свой флаг.
Тема, набранная на вопрос терминала, и сохранённая при restart — не промпт: письмо говорит только о теме, заданной ключом.
**Implication:** `plan.intercomArgs` → `plan.opening`.

### #3 / 2026-11-03 / `--hq --restart` продолжает разговор; `--hq --conversation` разрешён

**Source:** assistant
**Basis:** inferred
**Basis-detail:** письмо: «Как `--intercom`, только за ней сидит владелец»; про перезапуск не сказано. `vdx move`
(`cli/src/move.ts`, `startAgain`) закрывает сессии и поднимает их `--conversation` + режим; у сессии intercom этого нет,
«следующее письмо её поднимет». Как часто HQ-сессию перезапускают — не мерено.
**Context:** у `--intercom` и `--focused` перезапуск начинает новый разговор. HQ-сессия долгоживущая, за ней сидит владелец,
плагины обновляются часто, а новый разговор — это снова лист.
**Why:** перезапуск ради плагинов не должен стоить контекста листа. Новый разговор остаётся явным: `--hq --new --restart`.
Отказ на `--conversation`, как у intercom, оставил бы `vdx move` без способа вернуть сессию HQ-сессией и превратил бы её в
обычную. При запущенной HQ-сессии в другом разговоре — строка и подключение к ней: вторую не заводим.
**Implication:** отступление от «как `--intercom»` — назвать в итоге echelon, владелец поправит по живому.

### #4 / 2026-11-03 / Знак — `@vdx_topic` = `📥 HQ`; значок в заголовке — у nas-info

**Superseded-by:** #9
**Source:** assistant
**Basis:** observed
**Basis-detail:** прочитано 2026-11-03 на lft. vdm 2.72.0 `intercom-common.sh`: `intercom_focused_sessions` берёт тему только
при `mode = focused`, и `_intercom_pid_mode` знает `focused|mail|plain`. `plugin/scripts/focused-topic.sh` выходит сразу без
`VDX_FOCUSED=1`. `~/.tmux.conf`: заголовок показывает имя сессии и `@vdx_mode` (🎯, 📬), `@vdx_topic` не показывает;
`@vdx_mode` ставит `~/.claude/tmux-claude-state.sh` по `VDX_FOCUSED`/`VDX_INTERCOM`.
**Context:** письмо просит `@vdx_topic` и описание в cmux; текст знака не задан. HANDOFF требует менять `@vdx_topic` только с
письмом ai-dev-plugins.
**Why:** значок виден в описании cmux, текст короткий и не зависит от языка. Письма по теме и хук «вне темы» HQ-сессию не
затрагивают: они читают только focused. В заголовке терминала останется имя `<имя>-hq`; значок там — `@vdx_mode`, это
nas-info.
**Implication:** константа в `cli/src/ai.ts`; письмо ai-dev-plugins не обязательно, но `@vdx_topic` у не-focused сессии
назвать в итоге. Письмо nas-info: `@vdx_mode` = `hq` по `VDX_HQ` и значок в заголовке.

### #5 / 2026-11-03 / Разговор HQ-сессии помечен строкой хука; в списке — строка без номера

**Source:** assistant
**Basis:** inferred
**Basis-detail:** тот же механизм, что `intercom-session-mode` DL #5 и #8 (проверен там на выпущенном CLI); для HQ — живьём в
Next actions. Локальная сессия intercom в список не попадает (`boardStart` получает только `running`), поэтому HQ-сессию здесь
передаём отдельно.
**Context:** письмо: «Обычный `vdx ai` её не выбирает и к ней не присоединяется … В списке `vdx ai` она помечена».
**Why:** за ней сидит владелец, поэтому строка в списке нужна, в отличие от сессии intercom. Номера нет: Enter и цифра не
должны в неё вести, вход — своя команда, она и написана в строке.
**Implication:** `Conversation.hq`, `AgentFact.hq` (необязательное: старый vdx другой машины поля не шлёт, на минуты выпуска
такая сессия там выглядит обычной).

### #6 / 2026-11-03 / Живьём на невыпущенном CLI: метка доходит до MCP-сервера echelon, тема уходит промптом

**Source:** assistant
**Basis:** observed
**Basis-detail:** lft, 2026-11-03, CLI из клона, claude 2.1.312, копия профиля с пробным `hq_args`, папка vdx (Claude Code ей
доверяет; в одноразовой `--detach` отказал бы). `vdx ai --hq --detach`: `▶ vdx@lft-hq`, код 0; `@vdx_topic` = `📥 HQ`. `ps -E`:
`VDX_HQ=1` у агента, у `python -m echelon mcp` и у `vdx-mcp`; у процессов `npm exec` метка в `ps -E` не видна (они меняют
заголовок процесса, что у них внутри, не проверял). Агент выполнил первый промпт и ответил `VDX_HQ=1`. Второй `--hq --detach` —
«already running … the HQ session». `--dry-run` без ключа — `aside: vdx@lft-hq … the HQ session, left alone`; `--list` —
`vdx@lft-hq  the HQ session · idle — vdx ai --hq`; `--close` снаружи — отказ. `--focused 'Reply with only the word pong' --detach`:
`vdx@lft-3`, тема та же, агент ответил `pong`. Не проверено: первый промпт вместе с окном канала (`confirm`) на проекте echelon
— это живой прогон владельца; пометка разговора строкой хука — хук зовёт установленный vdx 0.48, в unit-тесте есть, на выпущенном
проверить; описание cmux у HQ-сессии — детачил, в cmux не подключался. Транскрипты пробников удалены: `claude` при выходе дописал
строку `cost-state` уже после `rm`, файл появился снова и удалён вторым заходом; список транскриптов сошёлся с записанным до запуска.
**Context:** письмо: «Живой запуск даст проверку: `VDX_HQ` доходит до MCP-сервера». Отметку `hqalive` пишет сервер echelon.
**Why:** unit-тесты идут на поддельном агенте; порядок запуска, окружение MCP и первый промпт видны только на настоящем.
**Implication:** echelon может полагаться на `VDX_HQ` в своём MCP-сервере. В Next actions — что проверить на выпущенном.

### #7 / 2026-11-03 / На выпущенном 0.49.0: разговор помечен, обычный запуск его не берёт

**Source:** assistant
**Basis:** observed
**Basis-detail:** lft, 2026-11-03, `vdx --version` 0.49.0, пробный `hq_args`, папка vdx. Транскрипт `feb88ed3` — строка
`this is the project's HQ session` есть (3 вхождения), запись панели — `vdx@lft-hq hq null`. После конца сессии `vdx ai --list` и
`--dry-run` этот разговор не называют (0 строк), хотя он был самым свежим. Сессию закрыл раньше, чем агент ответил: транскрипт
дописался при выходе, проверке это не помешало; ответ агента в этой пробе не видел, в DL #6 видел. Транскрипт удалён, список сошёлся с записанным
до запуска. Не проверено по-прежнему: окно канала на проекте echelon и описание cmux.
**Context:** DL #6 оставил пометку разговора на выпущенное: хук зовёт установленный vdx.
**Why:** на этой пометке держится «обычный `vdx ai` её не выбирает» для разговоров после её конца.
**Implication:** DL #5 подтверждён на выпущенном CLI. Остаток — живой прогон владельца.

### #8 / 2026-11-03 / Первый настоящий запуск: всё, что оставалось непроверенным, сошлось

**Source:** assistant
**Basis:** observed
**Basis-detail:** lft, 2026-11-03, 16:24 EST, владелец запустил `vdx ai '<global-auth-gap>' --hq` из терминала cmux, vdx 0.49.0, claude 2.1.312;
прочитано в 16:26 EST, сессию не трогал. `global-auth-gap@lft-hq`, подключён 1 терминал, `@vdx_topic` = `📥 HQ`, `@vdx_mode` = `hq` (сверка, которую
просил nas-info). Агент: `claude /echelon:whatsup --dangerously-skip-permissions --dangerously-load-development-channels plugin:echelon@echelon`,
`VDX_HQ=1` у него и у `python -m echelon mcp`. В панели `❯ /echelon:whatsup` и идёт разбор: первый промпт дошёл вместе с окном канала.
`hqalive-global-auth-gap-lft.json` свежий, `pid` — этот MCP-сервер; транскрипт `9084b269` несёт строку HQ-сессии; снимок cmux —
`workspaces.2.customDescription = 📥 HQ`; `vdx ai --list` — `global-auth-gap@lft-hq  the HQ session · working   open here — vdx ai --hq`.
Значок 📥 в сайдбаре cmux глазами проверяет только владелец.
**Context:** DL #6 и #7 оставили на этот запуск окно канала и описание cmux.
**Why:** на проекте-потребителе echelon всё работает вместе: флаг канала, первый промпт, отметка, знак.
**Implication:** технический критерий успеха выполнен. Открыты только правки по живому от владельца и след проб (Sidetrack #3).

### #9 / 2026-11-03 / Знак — корона: `👑 HQ` вместо `📥 HQ`

**Source:** user
**Basis:** user-stated
**Basis-detail:** владелец, посмотрев на 📥 в сайдбаре cmux: «Да, виден. Правда это не совсем иконка подходящая для HQ. У HQ скорее корона или не знаю звездочка». Выбор
короны из двух — мой, назван владельцу в ответе; довод — комментарий `~/.tmux.conf`: cmux вырезает из заголовков значки-спиннеры Claude Code (`✢ ✶ ✻ ✽ ✳ · …`), звезда на них похожа.
Вырезает ли cmux 👑, живьём не проверено, до ответа nas-info.
**Context:** 📥 предложил я (DL #4) по смыслу «входящие». Владельцу роль важнее содержимого: «шляпа мастера» (DL #5 кристалла echelon).
**Why:** знак для того, чтобы роль была видна сразу. Менять значок дёшево: константа в `ai.ts`, значок в заголовке у nas-info.
**Implication:** `HQ_TOPIC` = `👑 HQ` с 0.49.1. У живой `global-auth-gap@lft-hq` опция поменяна руками. Письмо nas-info `hq-session-title-icon-crown`. Письма echelon и ai-dev-plugins
называли `📥 HQ`; не поправлял: они текст знака не читают.
**Supersedes:** #4

### #10 / 2026-11-20 / Штаб проекта — `echelon hq` через каталог intercom; в проекте-руках `--hq` спрашивает про штаб

**Source:** user
**Basis:** user-stated
**Basis-detail:** Sidetrack #4 (письмо www.t23b.org `vdx/hq-session-on-hands-project`, п. 1). Два пути на выбор: каталог
intercom или ключ профиля с командой; владелец 2026-11-20: «Да, давай так» — на вариант 1, каталог.
**Context:** до этого vdx знал об echelon только `agent.hq_args` профиля. `echelon hq <корень>` (их `cmd_hq`, `mcp_server.hq`):
stdout — одна строка, имя штаба из `head` в `mcp.yaml`; пусто — сам себе штаб (`role: hq`) или штаба нет (тогда строка в
stderr), код 0; ошибка в `mcp.yaml` — код 1, штаб неизвестен. Около 0,2 с на m3. 2026-11-20: www.t23b.org → `t23b-program`,
vdx → `infra-hq`, `~` — пусто со строкой «штаба нет». Путь echelon на m3 и lft один (`~/AI Projects/echelon`), так что ключ
профиля тоже работал бы, но тогда путь лежал бы в профиле.
**Why:** роль `access-layer` в каталоге для того и есть: код спрашивает каталог, а не держит имя агента или путь машины
(skill intercom, «Roles»; так же ищут его общие правила). Путь не записан нигде, кроме каталога, который пишут сами сессии.
**Implication:** `cli/src/hq.ts`: корень хранилища intercom (`VDM_INTERCOM_ROOT` → `intercom.root` в
`~/.claude/vdm-plugins.json` → `~/.claude/vdm/intercom`), записи `_registry/*.json` без копий Syncthing; держатель роли — ровно
один, его первая копия на этой машине не в `…/plugins/cache|marketplaces/…`, команда `bin/<его identity>`. Имя штаба — запись
каталога по identity, aliases, names после свёртки intercom (ASCII в нижний регистр, пробелы и `_` → `-`), корень штаба — её
первая копия здесь. Нет каталога, держателя, команды, пустой ответ — старт как раньше, молча; код 1 или нет ответа за 10 с —
старт как раньше со строкой `note:`. Проект-руки (`--hq`, не `--restart`): в терминале `Open <штаб>'s HQ session instead?
[Y/n]`, Enter — `vdx ai '<корень штаба>' --hq` с теми же ключами (без `--conversation`), `n` — ничего, код 4; без терминала и
`--no-input` — отказ, код 2, со строкой для штаба и тем, где штаб меняют (`head` в `mcp.yaml` echelon); `--yes` — да; корня
штаба здесь нет — отказ с его именем в обоих случаях. `--dry-run` — что сделал бы старт, код 0. `--restart` не спрашивает:
это про идущую сессию, а перезапуск изнутри идёт без терминала.

### #11 / 2026-11-21 / Сжатие в простое — только в HQ-сессиях: правило профиля с `session: hq`, порог 350k

**Source:** user
**Basis:** user-stated
**Basis-detail:** владелец 2026-11-21: «включить автокомпактизацию для hq. Они long running но low input»; на два пути —
«Да давай вариант 1 + поднимем CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS до 350k т.к. пока у меня дефолт из-за раздутых правил
на старте уже почти 200k». «Автокомпактизация» здесь — сжатие в простое («я про idle конечно»).
**Context:** у владельца в `~/.claude/settings.json` (m3 и lft) `"idleCompaction": false`. Это сжатие разговора в
простое, пока не истёк кэш промпта (TTL 1 ч), от 200k токенов (`CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS`, не ниже 100k).
Срабатывало до выключения: limeflow 2026-10-09, www.t23b.org 2026-10-13 («Compacted while idle»). Автокомпактизация по
окну включена: ~967k при окне 1M, в ноябре 17 раз. Claude Code 2.1.329 (по коду): настройка берётся из старшего
источника, где она есть, — policy, flag (`--settings`), local, project, user; `env` каждого источника, флаг тоже, идёт в
окружение процесса. Замер за 7 дней по транскриптам со строкой HQ-сессии (в выборку попало и несколько не-HQ, эта
сессия тоже): ~68 пробуждений после простоя больше часа, на каждом весь контекст 0.3–0.9M снова пишется в кэш, ~21M из
~89M записи в кэш этих сессий. Поправка 2026-11-21 (заметил echelon, письмо `hq-heavy-work-out-outcome-2`): ~89M — ответ,
посчитанный по числу его записей в транскрипте; по одному разу на `message.id` и без сессий vdx — 63 пробуждения,
≈21.38M из ≈39.96M, больше половины, а не четверть. У echelon своей мерой — 64 и 39.4M (их
`docs/tasks/hq-session/references/hq-context-measure.py`).
**Why:** HQ — режим сессии, его знает vdx, а не файлы проекта: `when[].if` смотрит в файлы, `hq_args` — только первый
промпт нового разговора. Второй путь — `{"idleCompaction": true}` в `.claude/settings.local.json` проектов со штабом —
включил бы сжатие во всех сессиях проекта, `--focused` тоже, и каждому новому штабу руками.
**Implication:** правило `agent.when[]` получает `session: hq | intercom | focused` — правило только в такой сессии (с
`if`, как всегда). В профиле правило `hq-idle-compaction`: `if` — `signals/sources.yaml`, `session: hq`, `args:
[--settings, '{"idleCompaction":true,"env":{"CLAUDE_CODE_IDLE_COMPACT_MIN_TOKENS":"350000"}}']`. Глобально сжатие в
простое остаётся выключенным. vdx до этой версии ключ `session` молча пропускает и дал бы флаг всем сессиям
потребителей echelon, а `~/.vdx-environment.yaml` — ссылка на рабочую копию сета: правка профиля — только после выпуска
vdx и обновления обеих станций. Идущие HQ подхватят флаг на `vdx ai --hq --restart` (разговор продолжается).

## Sidetracks

### #3. Пробы в папке vdx оставили отметки у echelon

**Возникло в:** чтение `data/watch/` при первом настоящем запуске, 2026-11-03
**Описание:** MCP-сервер echelon при `VDX_HQ=1` пишет `hqalive-<проект>-<машина>.json` и один раз `hqsince-<проект>.json`. Мои две пробы (DL #6, #7)
оставили `hqsince-vdx.json` и `hqalive-vdx-lft.json`. Убирая пробы, я проверил только транскрипты, а не этот след; поэтому «остатков нет» было верно лишь о
транскриптах. По `hooks.plain_mode` такой проект считается «запускал, её нет»; доходит ли это до vdx без `signals/sources.yaml`, не проверял. Файлы — данные
echelon, письмо `hq-since-vdx-probe`. Следующая проба `--hq` в чужой папке оставит то же: пробовать лучше с `VDX_HQ` только у агента-заглушки или предупредить
echelon заранее.

**Status:** resolved — 2026-11-03: в `data/watch/` echelon файлов `hq*-vdx*` нет, проверено `ls` после письма `hq-since-vdx-probe`; кто и как убрал, не спрашивал, ответа письмо не просило

### #1. `--find` не ищет в разговорах HQ-сессии

**Возникло в:** DL #5
**Описание:** фильтр тот же, что у сессии intercom: `--find` их не показывает, потому что выбор из списка продолжил бы разговор
обычной сессией. За HQ-сессией сидит владелец, и поиск «где она это говорила» может понадобиться. Ждём живого использования.

**Status:** open

### #2. Вопрос «an agent of this project runs on …» считает и HQ-сессию

**Возникло в:** чтение `conversationContext`, 2026-11-03
**Описание:** `elsewhere` не различает режимы: `vdx ai --new` при HQ-сессии на другой машине спросит «Start a new conversation
anyway?». То же сегодня у сессии intercom. Строка других машин (`LIVE_SESSIONS_SCRIPT`) режима не знает; `--report` знает.
Лишний вопрос, не потеря. Править, если мешает вживую.

**Status:** open

### #4. `--hq` в проекте-руках: сессия решила, что она штаб

**Возникло в:** письмо www.t23b.org `vdx/hq-session-on-hands-project` (2026-11-20), разобрано сессией intercom vdx на m3
**Описание:** m3, 2026-11-19: в `www.t23b.org` шла `vdx ai --hq` (tmux `t23b@m3-hq`); по механизму HQ (`agent.hq_args` →
`/echelon:whatsup`, строки хуков echelon «🏠 это HQ-сессия» и vdm «👑 … letters are your work») она собрала владельцу
«Требует тебя» с пунктом из списка t23b-program. Владелец там: «ты агент t23b sulu — не HQ агент, а ручки/ножки агент».
Кто запустил: владелец, из терминала — в `~/.zsh_history` m3 `vdx ai --hq` в 22:00:09 и 22:00:14 EST, разговор
`75c405b4` начат в 22:00:12 (каталог история не пишет, совпадение по времени); в 22:05:35 снова `vdx ai --hq` — встала
`t23b-program@m3-hq`. Раньше, 2026-11-14 19:58:40, — явно `vdx ai '<www.t23b.org>' --hq`. Звала ли его подсказка echelon
«Запустить: `vdx ai '<проект>' --hq`» (их кристалл `hq-session-on-hands-project`, Sidetrack #1), история не говорит.
`echelon hq <корень>` 2026-11-20: www.t23b.org → `t23b-program`, vdx → `infra-hq`; t23b-program и ObsidianVault — пусто
(сами себе штаб). Просьба письма, п. 1: `vdx ai --hq` в проекте, у которого `echelon hq <корень>` называет другой проект, —
не стартует, называет штаб (или спрашивает). По памяти «Ask, don't refuse, in a terminal»: в терминале — вопрос с
безвредным Enter (открыть HQ-сессию штаба, `vdx ai '<штаб>' --hq`?), без терминала — отказ со строкой для штаба.
Открыто: откуда vdx знает штаб — сейчас vdx про echelon знает только `agent.hq_args` профиля; путь к `echelon` — роль
`access-layer` в каталоге intercom или ключ профиля; нет echelon или пустой ответ — старт как сейчас. Задевает и пробы
`--hq` в папке vdx (DL #6, #7): у vdx штаб — infra-hq. П. 2 и 3 письма (строка хука, whatsup) — у echelon, их кристалл
`hq-session-on-hands-project` (status ready, 2026-11-19).

**Status:** resolved — путь к штабу — DL #10; CLI 0.66.0 (2026-11-20), на m3 и lft; п. 2–3 письма — у echelon

### #5. wrap перед сжатием в простое — через хук `PreCompact`

**Возникло в:** DL #11, мысль владельца 2026-11-21: «перед idle compact есть хук и мы могли бы запускать vdm wrap протокол
со специальным ключем? Тогда точно ничего не терлось бы т.к. у нас этот протокол как раз пишет или в кристаллы или в
intercom»
**Описание:** Claude Code 2.1.329, по коду. Сжатие в простое срабатывает на 90% TTL кэша после последней активности
(~54 мин) и зовёт `PreCompact` с `trigger: "auto"` — тем же, что сжатие по окну; отдельного значения для простоя нет. Хук
может заблокировать (exit 2: сжатие в простое пропущено; по окну при запросе, который иначе не уйдёт, идёт всё равно) или
вывести текст: stdout успешного хука дописывается в задание пересказу (`newCustomInstructions`). Ход модели хук не
запускает, а wrap — работа модели. Будить умеют хуки `asyncRewake` (фон, exit 2), но блокировать они не могут:
«сначала wrap, потом сжатие» — два хука, блокирующий и будящий; работает ли `asyncRewake` на `PreCompact` в простое — не
проверено, а несработавшее пробуждение держало бы сжатие всегда (и по окну тоже — то же `"auto"`). Хуки принимает и
`--settings` (источник flag), так что «только в HQ» — то же правило профиля, что DL #11. Предложено владельцу: 1) хук
выводит в задание пересказу пункты wrap — решения владельца не в кристалле, обещания со сроком, вопросы без ответа,
письма в ожидании — дословно; 2) если мало — wrap с ключом простоя (без строки коммита и фразы старта, всё в кристаллы и
intercom, отметка «сделан»), хук пропускает сжатие с отметкой и не держит его без пробуждения. Оба — у ai-dev-plugins
(wrap и хуки vdm), у vdx — строка профиля. Владелец 2026-11-21: «Пиши, конечно, их же задача, да?» — письмо
`ai-dev-plugins/wrap-before-idle-compaction` (2026-11-21), их сессия intercom `vdm@m3-intercom` поднята.

**Status:** open

### #6. Два `--settings` в одном старте: действует последний — плагины по классу проектов столкнутся с `hq-idle-compaction`

**Возникло в:** сессия intercom vdx на lft, письмо echelon `session-start-load` (2026-11-24): может ли профиль включать
плагины по классу проектов, чтобы список скиллов в сессии был только из нужных. По замеру t23b-program список скиллов на
старте фокус-сессии — 56,7 KB, у сессии intercom echelon — 61,6 KB, из них около 15 KB — vercel (счёт echelon, грубый).
**Описание:** Claude Code 2.1.331 на lft, 2026-11-24: `claude -p --model haiku --no-session-persistence`, событие `init`,
папка scratchpad вне репо, транскрипта нет.
- Без флага — 129 скиллов и 169 команд, из них 40 скиллов vercel.
- `--settings '{"enabledPlugins":{"vercel@claude-plugins-official":false}}'` — 89 скиллов, 126 команд, vercel нет.
- Обратно тоже работает: superpowers, выключенный в `~/.claude/settings.json`, с `--settings` и `true` дал 15 скиллов.
- Два `--settings` подряд (плагины, потом `{"idleCompaction":true}`) — vercel вернулся: действует только последний.

Правило `when[]` с `args: [--settings, '{"enabledPlugins":…}']` работает без кода vdx. Но в HQ-сессии потребителя
echelon оно столкнётся с `hq-idle-compaction` (DL #11): один из двух флагов молча пропадёт. vdx берёт `args` правил как
есть, `--settings` в `cli/src/ai.ts` не разбирается. Чинить в vdx: значения `--settings` всех сработавших правил — в один
JSON; что делать, когда два правила задают один ключ, — решить. Проекты с `vercel.json` или `.vercel` на lft (`find` до
глубины 4 по `AI Projects`, `PhpstormProjects` и `/Volumes/Working/repos`): `pixer/shop`, `pixer/admin`,
`git.vorobyev.name/og-image-generator`.

**Решение владельца (2026-11-25):** спрошено через лист infra-hq (письмо `infra-hq/vercel-plugin-by-project-class`),
пункт 8. Штаб рекомендовал: vercel — только в проектах с `vercel.json`, и так, чтобы правило видело `limex-team/copilot`:
там `vercel.json` лежит в `apps/web`, не в корне (сверка штаба 2026-11-24 на lft; файл там есть,
`AI Projects/limex-team/copilot/apps/web/vercel.json`). Владелец 25.11 18:55 UTC, своими словами в HQ-сессии infra-hq:
«"Плагин vercel" - да согласен». Ответ штаба — `vdx/vercel-plugin-by-project-class-outcome`, срок итога infra-hq —
2026-12-02. `has_file` берёт путь от корня проекта, без glob (`cli/src/predicates.ts`, `fileExists`): copilot — отдельным
условием `has_file: apps/web/vercel.json` рядом с `vercel.json` и `.vercel`.

**Status:** done — 2026-11-27: склейка `--settings` в vdx 0.69.0 (`ceaf216`), правило `vercel-only-in-vercel-projects`
в сете v1.20.0, `--dry-run` на m3 и lft; итоги infra-hq и echelon отправлены

## Next actions

- [x] Код: `--hq`, метка, сессия, `agent.hq_args`, список, `--restore`, `vdx move`, `--check`; тема как первый промпт; тесты
- [x] Плагин: готовая строка в подсказке «вне темы», скилл, версия 0.14.0
- [x] Документация: справка, `docs/specs/environment-format.md`, README, `cli/README.md`, `plugin/README.md`, PROJECT_CHANGELOG, HANDOFF
- [x] Живьём на невыпущенном: `VDX_HQ=1` у агента и MCP-сервера, `@vdx_topic`, первый промпт, вторая не заводится, обычный
      запуск её не берёт, тема `--focused` уходит промптом (DL #6)
- [x] Сет: `v1.12.0` (`5cec6ee`, тег и `main` на GitHub, 2026-11-03) — `agent.hq_args: ["/echelon:whatsup"]`; зеркало и
      `DEFAULT_BASELINE` — в коммите кода, комментарий `intercom-session-mode` Sidetrack #9 — с ним
- [x] Коммит кода в vdx и `vdx push` — `a96eb97`, с ним бухгалтерия выпуска 0.48.0 соседней сессии; CI прошёл за 212 с
- [x] На выпущенном: разговор HQ-сессии помечен, обычный `vdx ai` его не продолжает (DL #7)
- [x] Выпуск CLI 0.49.0 (`2be8326`, тег `v0.49.0`) и плагина 0.14.0; на lft и m3 (`npm update -g --prefer-online`, 2026-11-03)
- [x] Outcome to `echelon`: `hq-session-mode-outcome` (2026-11-03), сессию `echelon-5f` разбудил
- [x] Письмо nas-info: `nas-info/hq-session-title-icon` (2026-11-03), их сессию intercom поднял; письмо ai-dev-plugins о `@vdx_topic` и `VDX_HQ` — `ai-dev-plugins/hq-session-vdx-side`, ответа не просит
- [x] Ответ nas-info на `hq-session-title-icon`: 📥 на lft и m3 (`-outcome`, 2026-11-03); их сверка на первом запуске — `@vdx_mode` = `hq` (DL #8)
- [x] Первый настоящий запуск на global-auth-gap: первый промпт с окном канала, `VDX_HQ` у MCP-сервера, описание cmux, строка в списке (DL #8)
- [x] Значок 👑 (DL #9): CLI 0.49.1 (`8ca3548`, тег `v0.49.1`, CI зелёный), на lft и m3, `--dry-run` на global-auth-gap — `«👑 HQ»`; заголовок — итог nas-info `hq-session-title-icon-crown-outcome`, tmux на lft показал `🟢 global-auth-gap-hq  🔔👑`
- [x] 👑 в сайдбаре cmux — владелец: «Да вижую» (2026-11-03)
- [ ] Обратная связь владельца по живому использованию HQ-сессии — when: владелец скажет, что поправить; срока нет, сам пользуется с 2026-11-03; никто не следит, кроме этого пункта
- [x] Sidetrack #3: отметки проб убраны — в `data/watch/` их нет (2026-11-03)
- [ ] Sidetrack #1: решить по живому использованию, искать ли `--find` в разговорах HQ-сессии
- [ ] Sidetrack #2: убрать лишний вопрос про агента на другой машине, если мешает вживую
- [x] Sidetrack #4: `vdx ai --hq` в проекте-руках (`echelon hq <корень>` — другой проект) — вопрос в терминале, без
      терминала отказ; оба называют штаб и строку его HQ-сессии; тест; выпуск — 2026-11-20: путь — DL #10; код
      (`cli/src/hq.ts`, `handsHq` в `ai.ts`), тесты (`hq.test.ts` — 8, `ai.test.ts` — «in a hand»; каждый падает без
      своей правки), справка, `environment-format.md`, README, `cli/README.md`, скилл `vdx-ai` (плагин 0.15.14),
      `architecture.md`; живьём на невыпущенном: `--dry-run` на m3 и lft — www.t23b.org → t23b-program, vdx → infra-hq,
      t23b-program — план как раньше; `--no-input` в www.t23b.org на m3 — код 2, ничего не поднято. Коммит `461b347`,
      CLI 0.66.0 (выпуск `995f458`, тег `v0.66.0`), плагин 0.15.14; m3 и lft — 0.66.0 (`npm update -g --prefer-online`);
      на выпущенном на обеих: `--dry-run` в www.t23b.org — t23b-program, `--no-input` — код 2, `t23b@…-hq` не поднята,
      t23b-program — план как раньше. Вопрос в терминале — владелец проверил вживую 2026-11-20 («супер. проверил»)
- [x] Outcome to `www.t23b.org`: принято, Sidetrack #4 (`hq-session-on-hands-project-outcome`, 2026-11-20)
- [x] Итог www.t23b.org после выпуска Sidetrack #4 — `hq-session-on-hands-project-shipped` (2026-11-20), их сессия
      intercom поднята на m3; мяч п. 2–3 — echelon (их кристалл `hq-session-on-hands-project`)
- [x] DL #11: `session:` у правила `when[]` — код, тесты, справка, `environment-format.md`, README, `cli/README.md`,
      скилл `vdx-ai` (плагин 0.15.15), PROJECT_CHANGELOG — 2026-11-21: тесты (`planLaunch`, `--check` в HQ и обычной,
      JSON через логин-шелл, отказ `session: plain`); оба новых теста про правило падают без проверки в `planLaunch`.
      На невыпущенном с копией профиля: `--dry-run --hq` в t23b-program (m3) и global-auth-gap (lft) — правило в
      `matched`, флаг в строке агента, идущая HQ — `missing --settings …`; обычный и `--focused` — без него. Claude
      Code 2.1.329 по-настоящему (`claude -p`, haiku, папка scratchpad, транскрипт удалён): `env` из `--settings`
      доходит до сессии — `printenv` дал 350000. Порядок: правило в профиле первым, до `echelon-channel` (prompt после
      списка каналов тот проглатывает, `--settings` перед ним — нет). Полный прогон — 842 из 842, `npm run check`;
      коммит `32765ee` (`vdx push`, CI зелёный)
- [x] DL #11: выпуск CLI (minor), m3 и lft на нём — до правки профиля — 0.67.0 (выпуск `c8256e0`, тег `v0.67.0`,
      владелец, 2026-11-21); m3 и lft — 0.67.0 (`npm update -g --prefer-online`, по одной)
- [x] DL #11: сет `vdx-rubric-vodmal` — правило `hq-idle-compaction` (minor, тег, push), `--dry-run --hq` на m3 и lft;
      зеркало `docs/specs/vdx-environment.example.yaml` и `DEFAULT_BASELINE` — следующим коммитом vdx — v1.17.0
      (`9ea3e16`, тег и push — владелец, 2026-11-21), правило первым в `when`. На выпущенном 0.67.0: `--dry-run --hq` —
      t23b-program на m3, global-auth-gap и space-hq на lft (после `syncthing-caught-up` профиля) — `hq-idle-compaction`
      в `matched`, идущие HQ — `missing --settings …`; обычный старт — без него. Зеркала профиля и рубрики,
      `DEFAULT_BASELINE` и копия рубрики в CLI (`cli/rubric/`, стояла на 1.12.0) — на v1.17.0 в коммите учёта
- [ ] DL #11: идущие HQ — `vdx ai --hq --restart` (их перезапускает владелец или я по его слову); проверка —
      флаг в процессе агента и строка «✓ this session carries the profile's flags» — 2026-11-21 владелец: «Потом
      перезапущу», затем «Проверим в бою… специально не буду делать»: флаг придёт с ближайшим перезапуском каждой
      (t23b-program на m3, global-auth-gap и space-hq на lft) — when: такой перезапуск; check: `vdx ai '<проект>' --hq
      --dry-run` — `running: … matches the profile`
- [ ] DL #11 вживую: в транскрипте HQ строка «Compacted while idle» после часа простоя с контекстом ≥350k — when:
      первый такой простой после перезапуска; check: grep по транскриптам HQ-сессий
- [x] Письмо echelon: HQ-сессия отдаёт тяжёлые запросы (сбор листа, работа по пунктам) своим сессиям, а не делает их у
      себя — слово владельца 2026-11-21; замер контекста HQ за неделю (0.6–0.97M) — `echelon/hq-heavy-work-out`
      (2026-11-21), их сессия intercom на m3 поднята
- [x] Итог echelon на `hq-heavy-work-out`: что сделали (коммит) или почему не нужно — when: их письмо, срока нет;
      check: `/vdm:intercom check` — 2026-11-21 первый ответ (`hq-heavy-work-out-outcome`): решено отдавать (их DL #23,
      кристалл `hq-session`): сбор листа и работа по пункту — субагентом или своей `--focused --detach`, в основной —
      лист, ответ владельцу, решения; правка `hq_role` (`runtime/echelon/hooks.py`) и скилла whatsup — их основная
      сессия; сжатие в простое у них записано дополнением, наш замер — точка «до»; итог с коммитом — вторым письмом —
      2026-11-21 второй (`hq-heavy-work-out-outcome-2`): echelon `b5f39a8f` — `hq_role`: лист собирает субагент по
      whatsup, работа больше разбора — субагенту или своей `--focused --detach`; whatsup 0.6.33 (выпуск — nas-info). Их
      вопрос, как надёжнее ждать конца фокус-сессии: команды в vdx нет, признак — её сессия tmux закрылась (`--close`);
      ответ `hq-heavy-work-out-count`, там же — их счёт верен, мой нет. Их замер «после» — через 7 дней после 0.6.33 на
      обеих станциях, письмом в эту цепочку — 2026-11-21 третий (`hq-heavy-work-out-count-outcome`): счёт принят
      (63 пробуждения, ≈21.38M из ≈39.96M, в их DL #24); ожидание фокус-сессии в whatsup — по закрытию её сессии tmux
      (`tmux has-session -t '=<сессия>'`, имя — из строки старта ▶), whatsup 0.6.34, `751b2740`; команда ожидания в vdx
      им не нужна, владельцу не носить
- [ ] Замер «после» echelon по их DL #24 ⏰ 2026-11-28; окно у каждой HQ — с её перезапуска на whatsup 0.6.33+
      (владелец: «перезапустятся органически») — when: их письмо в цепочку `hq-heavy-work-out-count-outcome`; check:
      `/vdm:intercom check`
- [ ] Sidetrack #5: итог ai-dev-plugins на `wrap-before-idle-compaction` — что сделали (коммит) или почему не нужно;
      строка профиля vdx, если попросят — when: их письмо, срока нет; check: `/vdm:intercom check` — 2026-11-21 первый
      ответ (`wrap-before-idle-compaction-outcome`): взяли, их кристалл `wrap-before-compaction` (ready, основная сессия);
      третий ход — wrap после сжатия по части транскрипта до `compact_boundary`; сначала три проверки на живом харнессе.
      Их просьба — признак простоя в транскрипте: ответ `idle-compaction-marker` (граница `trigger: "auto"`, как у окна;
      отличает запись `system`/`informational` «Compacted while idle…» через 1–3 с; 17 таких в двух транскриптах m3)
- [x] Итог ai-dev-plugins на `git-guard-stop-other-repo`: хук Stop git-guard дважды назвал чужой строку коммита сета
      (`1795279812-84506`), подготовленную этой сессией в `vdx-rubric-vodmal` — он смотрит только в репозиторий папки
      сессии (2026-11-21) — when: их письмо, срока нет; check: `/vdm:intercom check` — 2026-11-28 ai-dev-plugins
      (в `git-guard-line-taken-by-other-commit-shipped`): тот же дефект, что `git-guard-handoff-other-repo` (кристалл
      `vdx-push-waits`), итог придёт одним письмом на оба — 2026-11-28 итог (`git-guard-handoff-other-repo-fixed`):
      vdm-git 2.32.0, ai-dev-plugins `a371be6` — строка сессии из соседнего репо или worktree своя
- [ ] Тест: `metadata.version` копии рубрики в CLI (`cli/rubric/vdx-rubric.yaml`) совпадает с тегом в
      `DEFAULT_BASELINE` — копия стояла на 1.12.0, пока `DEFAULT_BASELINE` дошёл до v1.16.1, и никто не заметил
      (найдено 2026-11-21 при v1.17.0; содержимое совпадало, кроме версии)
- [x] Sidetrack #6: vdx склеивает значения `--settings` всех сработавших правил в один флаг; тест — два правила с
      `--settings` дают один флаг с ключами обоих (2026-11-26, `mergeSettings` в `cli/src/ai.ts`; ключ дважды —
      позднее правило). Правило vercel — после выпуска CLI и обновления станций
- [x] Sidetrack #6: владелец решает, какие плагины включать каким классам проектов — 2026-11-25 «да, согласен»: vercel
      только в проектах с `vercel.json` или `.vercel`, включая `limex-team/copilot` (`apps/web/vercel.json`); прочие
      плагины — не решались
- [x] Sidetrack #6: правило профиля — vercel выключен везде, кроме проектов с `vercel.json`, `.vercel` или
      `apps/web/vercel.json` — 2026-11-27: `vercel-only-in-vercel-projects` в сете v1.20.0 (`has_file` видит папку —
      `existsAsWritten`, `cli/src/facts.ts`), зеркало и `DEFAULT_BASELINE`; vdx 0.69.0 на m3 и lft. `--dry-run`: m3 —
      правило в vdx, нет в `limex-team/copilot` и `og-image-generator`, HQ t23b-program — один `--settings` с
      `idleCompaction` и `enabledPlugins` перед флагом канала; lft — то же в vdx, copilot, og-image-generator,
      `PhpstormProjects/pixer/shop` и `pixer/admin` (у обоих `vercel.json`), HQ global-auth-gap. Идущие сессии
      получат правило со своим перезапуском
- [x] Sidetrack #6: тег `v1.20.0` и push сета — строка владельца (2026-11-27): сет `7a18fd1`, тег на GitHub
- [x] Sidetrack #6: итог infra-hq — `send infra-hq … --reply-to vdx/vercel-plugin-by-project-class-outcome` после push
      тега ⏰ 2026-12-02; итог echelon — письмом в цепочку `session-start-load-outcome-vdx` — 2026-11-27:
      `infra-hq/vercel-plugin-by-project-class-done`, `echelon/session-start-load-vercel-done`, мяч ничей; их сессии
      intercom подняты на m3

## References

- Письмо: `vdx/hq-session-mode` (echelon, 2026-11-03) — в хранилище intercom (`~/.claude/vdm/intercom/vdx/`, после ответа —
  `_done/`), не копировалось: пересказано в «Назначении» и DL #1.
- Кристалл echelon `docs/tasks/hq-session/workitem.md`, раздел README `references/readme-section-hq.md` там же.
- [[intercom-session-mode/workitem|intercom-session-mode]] — DL #4 (первый промпт), #5 и #8 (пометка разговора).
- [[focused-topic/workitem|focused-topic]] — DL #2, #3, #6 (тема, cmux), #7 (письма по теме).
