---
title: "Набор плагинов и MCP по классу проекта"
slug: plugins-by-project-class
description: "Класс из манифеста vdx выключает в сессии плагины и навыки, которые проекту не нужны"
status: in-progress
session-type: research
created: 2026-11-29
last-updated: 2026-12-28
---

# Набор плагинов и MCP по классу проекта

> Бриф infra-hq `vdx/plugins-and-mcp-by-project-class` (2026-11-30T00:18Z, цепочка
> от t23b-content): каждая сессия получает на старте описания всех плагинов и
> MCP уровня пользователя, часть из них проекту не нужна. Владелец 2026-11-29 в
> сессии t23b-content: «надо решить это на уровне infra hq например, т.е.
> системное решение, а не затычка»; затем «Почему не можем сегодня все
> закончить???» — срок сегодня.

## Назначение

Набор плагинов, навыков и MCP в сессии проекта задаётся его классом, один раз
для всех проектов класса, правилом профиля `vdx ai` (`agent.when[]`), а не
правкой `.claude/settings.json` в каждом репозитории. Ограничение: профиль не
менять до слова владельца, его выносит infra-hq (как с vercel, профиль 1.20.0).
Готово, когда правило в теге сета, у t23b-content стоит класс, и замер «после»
на первой сессии с правилом показал, что выключенного на старте нет.

## Текущая модель

- Слово владельца есть (DL #5), сет v1.23.0 выложен 2026-11-30 (`fd473f8`, тег в
  origin): класс `content` в `kinds` и правило `content-without-code-plugins`.
- Признак класса — `kind` манифеста vdx (DL #1), для t23b-content — новый класс
  `content` (DL #2). Правило читает `mise.toml` предикатом `config_value` —
  работает на vdx 0.76 без выпуска (DL #3). `vdx init --kind content` — нет: есть с vdx
  0.84.0 (2026-12-07, сет v1.23.0 в CLI); vdx до 0.83.1 класса не знает.
- Выключает: typesafe, security-audit и шесть навыков аккаунта claude.ai для
  офисных файлов, ~1,7 тыс. токенов (DL #4, #5). mattpocock-skills, global-auth и
  коннекторы claude.ai остаются — слово владельца.
- MCP Photoshop и computer-use агент t23b-content снял в своём проекте сам; правило
  их не касается. computer-use включён ещё в 10 проектах — к отчёту «цена / вызовы»
  (Sidetrack #3).
- Отчёт — команда `vdx plugins` (DL #6): по проекту цена каждого плагина, MCP-сервера и навыка на старте и вызовы за
  последние сессии; ноль — строка «switch off?» с готовым ходом. В `main`, выйдет в 0.87.0.

## Decision Log

### #1 / 2026-11-29 / Признак класса — `kind` манифеста, не файлы

**Source:** assistant
**Basis:** observed
**Basis-detail:** обзор git-репозиториев на m3 (`~/AI Projects/*`,
`~/PhpstormProjects/*/*`, `/Volumes/Working/repos/*/*/*`) 2026-11-29: у echelon в
корне нет ни `package.json`, ни `composer.json`, ни `pyproject.toml` — «нет
манифеста кода» не значит «нет кода»; `kind` не стоит пока ни в одном манифесте.
Решение Р2 стандарта (`docs/new-project-standard.md`): класс задаёт манифест,
потому что в пустом проекте распознавать нечего, а сайты на разных движках.
**Context:** по какому признаку класс — по `[_.vdx] kind` или по файлам, как у
правила vercel.
**Why:** vercel узнаётся по своему файлу (`vercel.json`) — это сама платформа.
«Контент-проект», «штаб», «сайт» по файлам не узнать надёжно. Один класс — два
читателя: `vdx audit` (цели осей) и `vdx ai` (набор плагинов); второго места
правды нет.
**Implication:** классу проекта нужен манифест; t23b-content получает
`mise.toml` с `[_.vdx] kind`.

### #2 / 2026-11-29 / Для t23b-content — новый класс `content`

**Source:** assistant
**Basis:** inferred
**Basis-detail:** из описаний классов в сете v1.21.0 (`kinds.site`, `kinds.sandbox`
в `vdx-rubric-vodmal/vdx-rubric.yaml`) и из `CLAUDE.md` t23b-content («content
workspace» сайта троопа, выгрузка через API сайта). Как выгрузка устроена и что из
осей рубрики к нему применимо, не проверял.
**Context:** `site` требует выкладки кода (оси `site-deploy`, `site-share-card`);
`sandbox` — «до пользователей ничего не идёт», а контент t23b-content уходит на сайт.
**Why:** ни один из двух не описывает проект, где тексты и медиа сайта, а код —
только скрипты проверок и выгрузки. Без целей осей для начала, как у `sandbox`:
цели — по первому audit t23b-content.
**Implication:** класс `content` в `kinds` сета; `vdx init --kind content` —
только после выпуска vdx с этим сетом в `cli/rubric/` (сейчас `init` отказывает
классу, которого нет в сете); до того — строка в `mise.toml` руками.

### #3 / 2026-11-29 / Правило читает класс через `config_value`, без выпуска vdx

**Source:** assistant
**Basis:** observed
**Basis-detail:** `vdx ai --dry-run` на vdx 0.76.0 с копией профиля в scratchpad
(`VDX_ENVIRONMENT`) по трём каталогам: `[_.vdx] kind = "content"` и
`[vdx] kind = "content"` — `matched: vercel-only-in-vercel-projects,
content-without-code-plugins`, один `--settings` со слитыми ключами; каталог без
`mise.toml` — только vercel. В коде: `planLaunch` (`cli/src/ai.ts`) строит
контекст без `kind`, так что `manifest_kind` в правиле профиля сейчас всегда ложен.
**Context:** `manifest_kind` — предикат рубрики, но `vdx ai` не кладёт `kind` в
контекст.
**Why:** `config_value` читает TOML уже сейчас; две формы манифеста — через `any_of`.
**Implication:** выпуск vdx не нужен. `manifest_kind` в `vdx ai` — побег #1.

### #4 / 2026-11-29 / Что выключено у `content` и чем

**Source:** assistant
**Basis:** observed
**Basis-detail:** первый запрос сессии t23b-content `07a5428e` (2026-11-29), разбор
скриптом в scratchpad по строкам списка навыков, имён отложенных инструментов и
инструкций MCP; оценка по символам (3,2 латиницы / 1,64 кириллицы на токен, как в
`t23b-content/scripts/session-context-report.py`). Ключи настроек — из описаний
настроек в самом Claude Code 2.1.329 (бинарник): `enabledPlugins`,
`skillOverrides` («off» скрывает навык от модели и от `/`), `syncClaudeAiSkills`,
`disableClaudeAiConnectors`, `deniedMcpServers`. Ключ `skillOverrides` для навыка
аккаунта принимается в форме `docx` и `anthropic-skills:docx` — по коду, вживую
на запуске не проверено.
**Context:** вопросы 2 и 3 брифа: какие наборы и чем выключаются навыки
`anthropic-skills` и MCP.
**Why:** плагины mattpocock-skills 672, плагин GA работы 574, typesafe 214,
security-audit 77 — для кода и работы, контенту не нужны. `anthropic-skills` —
навыки аккаунта claude.ai из `~/.claude/skills/synced/`, не плагин:
`enabledPlugins` их не берёт. Выключаю по одному (`skillOverrides`), не все разом
(`syncClaudeAiSkills: false`): pdf, docs, deep-research, браузеры остаются.
**Implication:** у `content` на старте ~2,9 тыс. токенов меньше (из ~181 тыс.).
Коннекторы claude.ai (~0,7 тыс.) не выключаю без слова владельца.

### #5 / 2026-11-30 / Слово владельца: content — да, mattpocock-skills и global-auth остаются; сет v1.23.0

**Source:** owner
**Basis:** user-stated
**Basis-detail:** два письма infra-hq: `vdx/plugins-content-round1-word` (ответ владельца 30.11 09:54 EST) и
`vdx/plugins-content-round2-word` (12:34 EST), оба — в сессии t23b-content `07a5428e` на m3, слова сверены
intercom по транскрипту. Раунд 1: снять Photoshop и computer-use в t23b-content, typesafe и security-audit
контенту не нужны — «Согласен», mattpocock-skills оставить (его `writing-for-agents` выверял `CLAUDE.md`
t23b-content). Раунд 2: класс `content` и 6 навыков аккаунта — «Да»; global-auth — «Б» (оставить: иначе
имя маркетплейса работы ляжет в публичный сет); коннекторы — «Да тоже не на том экономим» (оставить).
**Context:** предложение штабу 2026-11-29 выключало 4 плагина и 6 навыков (~2,9 тыс.) и спрашивало про
коннекторы; владелец хотел закончить тему 30.11.
**Выбор:** правило выключает typesafe, security-audit и 6 навыков аккаунта; класс `content` без целей осей.
Сет v1.23.0: коммит `fd473f8` в `vdx-rubric-vodmal`, тег `v1.23.0`; push сделала сессия intercom
`vdx-rubric-vodmal` (разрешение git-guard там действует только из её каталога). Проверено до коммита:
`vdx ai --dry-run` на vdx 0.76.0 — `[_.vdx]` и `[vdx]` с `kind = "content"` дают
`matched: vercel-only-in-vercel-projects, content-without-code-plugins` и один `--settings`, каталог без
класса — только vercel. На m3 профиль — ссылка на файл сета, правило действует с сохранения.
**Why:** набор — по слову владельца; ~1,7 тыс. токенов вместо ~2,9.
**Implication:** `vdx init --kind content` ждёт выпуска vdx с вшитым сетом v1.23.0 (Next actions).
Наблюдение владельца про global-auth — Sidetrack #2.

### #6 / 2026-12-28 / Отчёт — `vdx plugins`; что считается ценой, вызовом и нулём

**Source:** agent
**Basis:** observed
**Basis-detail:** форму принял штаб (`vdx/plugins-report-owner-question-outcome`), имя и ключи оставил нам (бриф шага 7).
Записи журнала Claude Code 2.1.358 прочитаны на настоящих сессиях; ходы выключения — по документации Claude Code и пробе
2026-12-28: `claude plugin disable … --scope project` пишет только файл проекта; `enabledPlugins` и `skillOverrides` в
`.claude/settings.json` пробного проекта убрали со старта плагин, свой навык, навык Claude Code и навык аккаунта.
`enableArtifact` — только по документации: у `claude -p` этого сервера нет.
**Context:** Sidetrack #3.
**Выбор:** `vdx plugins [проект]… [--all] [--sessions <n>] [--json]`.
- Имя — `plugins`, а не `usage` (так зовётся справка) и не ключ `vdx ai`: команда ничего не запускает.
- Цена — то, что журнал записал до первого ответа: список навыков, имена и схемы инструментов, инструкции серверов,
  агенты, тексты хуков старта. По символам (3,2 латиницы и 1,64 кириллицы на токен, замер 2026-11-29, DL #4), так и
  подписана. Сверка с `claude plugin details` по навыкам пяти плагинов: расхождение 2–22 %; у шестого, с навыками,
  которых в списке нет, `details` даёт в 2,4 раза больше.
- Вызов — инструмент, навык (набранный `/имя` тоже), агент, вместе с субагентами; один раз по id вызова: у одного ответа
  (`message.id`) их бывает несколько, а продолженный разговор копирует записи в другой файл.
- Окно — 100 последних сессий: 30 у занятого проекта были тремя днями. Запуски программ (`claude -p`) сессиями не
  считаются, вызовы их — считаются.
- «Switch off?» нет, а причина названа: плагин работает хуками, языковым сервером или командами в `PATH`; вещь была
  меньше чем в 10 сессиях; хоть один журнал не прочитан; пять новейших сессий уже без неё; плагина или сервера
  меньше чем на 100 токенов. Навыки одного происхождения — одной строкой.
- Проект со стола и его ссылка — один проект: журналы под всеми путями из `~/.claude.json`, что ведут в ту же папку.
**Why:** ноль — довод выключить, поэтому всё, что делает ноль ненадёжным, снимает предложение, а не примечание к нему.
**Implication:** код — `cli/src/plugins-scan.ts` (журнал потоком, кусками по 1 МБ, до трёх файлов сразу) и
`cli/src/plugins.ts`; тесты — `cli/tests/unit/plugins.test.ts`, 15 поломок кода, каждую ловит тест. Первый прогон:
десять папок, 390 сессий, 10 с; нули и ненулевые цифры сошлись с `grep` по журналам. Таблица — письмом штабу, не здесь:
репо публичный. Не видно: навык, прочитанный файлом; то, что хуки добавляют после старта; журналы старше
`cleanupPeriodDays`.

## Sidetracks

### #1. `manifest_kind` в правилах профиля `vdx ai`

**Возникло в:** DL #3
**Описание:** `planLaunch` строит `Ctx` без `kind`, и `manifest_kind` в `when[].if`
молча ложен. Положить `kind` из манифеста в контекст — тогда правило пишется
`manifest_kind: content`, как в рубрике, без двух форм `config_value`. Работа
основной сессии, по выпуску vdx.

**Status:** open

### #2. Классы `site` и `sandbox` — та же мера, по слову владельца

**Возникло в:** предложение штабу
**Описание:** замер 2026-11-29: www.t23b.org (`site`) — выключить можно плагин GA
работы и typesafe (~0,8 тыс.), mattpocock-skills и security-audit сайту нужны;
infra-hq (штаб, `sandbox`) — mattpocock-skills, typesafe, security-audit
(~1 тыс.), плагин GA оставить: штабы GA. Сегодня не нужно: у сайтов класс ставят
сейчас, у штабов не стоит.
Владелец 2026-11-30 о плагине GA: «нужен проектам в которые она интегрируется, но
скорее в самих проектах GA он мешает». Его польза делится не на рабочий и личный
проект, а на «встраивает GA» и «сам продукт GA». По замеру t23b-content навыки
global-auth вызывали 3 проекта из 53, все три — проекты самого GA. Сейчас ничего не меняем — к правилам рабочих проектов и к отчёту
(Sidetrack #3).

**Status:** open

### #3. Ежемесячный отчёт: цена на старте и вызовы каждого плагина и MCP

**Возникло в:** письмо infra-hq `vdx/plugins-content-round1-word`, просьба владельца (Q4, «Вот супер, да»)
**Описание:** по проектам: сколько каждый плагин и MCP-сервер стоит на старте сессии и сколько раз его вызвали
за последние N сессий; ноль вызовов — предложение выключить. Откуда: плагин включают один раз, и потом никто не
видит ни цены, ни вызовов; 107 сессий t23b-content пришлось считать руками. Заготовки t23b-content:
`scripts/session-context-report.py` (первый запрос по строкам `api-request-shape` / `api-request-blob`, токены
по символам) и подсчёт `tool_use` по имени во всех транскриптах проекта. Предложение штабу ушло `reply` на это
письмо: команда vdx (vdx уже читает транскрипты и знает правила профиля), прогон раз в месяц, итог — письмом
штабу; первый прогон — 11 проектов с computer-use. Транскрипты считать по `message.id` (память
«Transcript usage once per message»).

**Status:** команда — сделано 2026-12-28 (DL #6), выйдет в 0.87.0; открыто: расписание

### #4. Отчёт каждый месяц спросит о том, что владелец уже решил оставить

**Возникло в:** первый прогон `vdx plugins`, 2026-12-28
**Описание:** «оставить» нигде не записано для команды, и строка «switch off?» придёт снова. Кандидат — список в
профиле (`report.keep`: имя, для каких проектов), команда его только читает. Сначала — сколько ответов «оставить» даст
первый прогон: один-два штаб отсеет сам.

**Status:** open

## Next actions

- [x] Слово владельца через infra-hq — 2026-11-30, два раунда (DL #5)
- [x] Сет: класс `content` в `kinds` и правило `content-without-code-plugins` в `vdx-environment.yaml`, одним тегом — v1.23.0, `fd473f8`, тег в origin 2026-11-30 (`git ls-remote`)
- [x] Сет v1.23.0 в vdx — 2026-12-07 (focused-сессия): `cli/rubric/vdx-rubric.yaml` и зеркала `docs/specs/` — с тега v1.23.0, `DEFAULT_BASELINE` и манифест vdx — `@v1.23.0`; `init --kind content --dry-run` пишет `kind = "content"`, `--kind bogus` — «the set knows site, sandbox, content»; строка хука нового проекта — классы из сета (`cli/src/audit-check.ts`); тест `cli/tests/unit/bundled-set.test.ts` держит baseline, копию и зеркала вместе (падает, если baseline оставить на v1.21.0); скилл `new-project` — `content`, плагин 0.16.3; `npm run check`
- [x] Выпуск vdx с сетом v1.23.0 — 0.84.0, 2026-12-07 (`e5487d4`, тег `v0.84.0`, npm): владелец в своём терминале после чистого `--dry-run`; m3 и lft — 0.84.0, `init --kind content --dry-run` на обеих пишет `kind = "content"` и baseline `@v1.23.0`. L3 `observability` у evermind не проверен: клона `wordpress.vorobyev.name` на m3 и lft не нашёл
- [x] После выпуска — письмо не нужно: 2026-12-07 `vdx init . --kind content --dry-run` (0.84.0) на клоне m3 даёт их `mise.toml` без изменений. В нём одна строка `kind`, без `baseline`: audit называет шаг сам («no manifest names a baseline: `vdx init`»). Было условие: письмо t23b-content, только если `vdx init --kind content` при существующем `mise.toml` допишет что-то кроме `kind`: ключ у них уже стоит руками (`t23b-content/mise.toml`, коммит `9806540`, письмо `vdx/content-class-applied-and-measured`, 2026-11-30); проверить `init --kind content --dry-run` на их клоне
- [x] Вживую: ключ `skillOverrides` для навыков аккаунта — 2026-11-30 t23b-content: `vdx ai --new --dry-run` — `matched: … content-without-code-plugins …`, шесть `skillOverrides` `off`; в стартовом списке навыков их нет (письмо `content-class-applied-and-measured`)
- [x] Замер «после» — 2026-11-30 t23b-content, фоновый `claude -p` с теми же `--settings` (сессия `8ffc9434-…`): первый запрос 66 515 токенов против 73 885 до правила (`c5c1e8ea-…`), список навыков 12,5 → 10,8 тыс.; mattpocock-skills и global-auth на месте. Итог штабу — 2026-12-04 письмом `infra-hq/content-class-measured-after` (`--reply-to vdx/content-class-applied-and-measured`)
- [ ] Sidetrack #1: `kind` манифеста в контексте `planLaunch`, правило на `manifest_kind` — выпуском vdx, основная сессия
- [ ] Sidetrack #2: правила для `site` и `sandbox` — when: слово владельца (вопрос 3 предложения штабу); check: `/vdm:intercom check`
- [x] Sidetrack #3: команда отчёта и первый прогон по проектам с computer-use — 2026-12-28 (DL #6): `vdx plugins`; таблица, строки «выключить?» и бриф nas-info — письмом штабу `vdx-queue-step-7-outcome`
- [ ] Sidetrack #3: расписание — раз в месяц; текст брифа у штаба, в итоге шага 7 — when: 0.87.0 на станции, где отчёт пойдёт; check: `npm view @vodmal/vdx-cli version --prefer-online`
- [ ] Sidetrack #4: нужен ли список «оставить» — when: ответы владельца на строки первого прогона; check: `/vdm:intercom check`

## References

- Предложение с текстом правила и таблицей замера: письмо
  `infra-hq/plugins-and-mcp-by-project-class-outcome` (хранилище intercom; не
  копирую: в правиле — имя маркетплейса работы, а этот репозиторий публичный).
- Бриф: `vdx/_done/plugins-and-mcp-by-project-class`; начало цепочки —
  `infra-hq/_done/plugins-and-mcp-by-project-class` (замер t23b-content).
- Скрипт замера, которым считал: scratchpad сессии intercom vdx 2026-11-29, не
  сохранён; тот же разбор — `t23b-content/scripts/session-context-report.py`.
