---
title: "Стандарт проекта: диагностика и создание нового проекта агентом"
slug: new-project-standard
description: "Снять стандарт с самых свежих репо и написать ТЗ: что vdx проверяет и как агент заводит проект"
status: in-progress
session-type: research
created: 2026-11-27
last-updated: 2027-01-02
---

# Стандарт проекта: диагностика и создание нового проекта агентом

> Владелец просит записанную процедуру подключения нового сайта и считает, что
> идти к ней надо от `vdx doctor`, то есть от того, что у нас стандарт. Просьба
> пришла через агента `og-image-generator` письмом intercom
> `new-project-standard-brief` (2026-11-28T01:03Z). Кристалл заведён сессией
> intercom проекта; с 2026-11-28 его ведёт focused-сессия «стандарт нового
> проекта». ТЗ v0.1 — [docs/new-project-standard.md](../../new-project-standard.md),
> решение — D15 в `docs/decisions.md` (Decision Log #4).

## Назначение

Слова владельца (2026-11-27, из письма; имя сайта третьего лица заменено):
«нужна ли записанная процедура подключения нового сайта - я считаю что да но шел
бы от vdx doctor с тем что является стандартом у нас. Передай ему intecom чтобы
он посмотрел все самые свежие репозитории - [сайт-визитка третьего лица],
vorobyev.org, vrbv.us, mediko.ru и теоретический новый пустой чтобы сформировать
ТЗ самому себе на диагностику и как агент создающий новый проект правильно все
делает.»

Цель — ТЗ, которое vdx пишет себе, из двух частей:

1. **Диагностика.** Что vdx проверяет как стандарт проекта, на чём, с каким
   remedy.
2. **Создание проекта агентом.** Что агент, заводящий новый проект, делает по
   шагам, чтобы проект сразу соответствовал этому стандарту.

Критерий готовности: ТЗ записано в `docs/` (решение — в `docs/decisions.md`),
стандарт снят с четырёх живых репо и с пустого проекта фактами (что у них общего,
чего нет у кого), владелец ответил на развилку «doctor или audit» (Next actions),
итог ушёл агенту `og-image-generator`.

Репо из письма (первый и последний коммит — по git, как их назвал отправитель
2026-11-27; полные пути — в письме, § References):

- сайт-визитка третьего лица — самый свежий, 2026-11-25…2026-11-27, свой агент;
  og-карточку подключил 2026-11-27;
- vorobyev.org — `~/PhpstormProjects/git.vorobyev.name/vorobyev.org`,
  2026-10-23…2026-11-22, агент `vorobyev.org`;
- vrbv.us — `~/PhpstormProjects/git.vorobyev.name/www.vrbv.us`,
  2025-10-28…2026-11-17, агент `www.vrbv.us`;
- mediko — `/Users/vdm/AI Projects/mediko`, 2026-06-07…2026-11-27, агент
  `mediko` (в intercom под этим именем, не mediko.ru);
- теоретический новый пустой проект.

## Текущая модель

- **Три команды vdx касаются темы, у каждой своя область** (прочитано в
  `cli/src/index.ts` и `docs/decisions.md` 2026-11-27):
  - `vdx doctor` — эта машина (Node, git, mise, npm auth, docker, плагин Claude
    Code) и копия проекта на ней: автор коммитов, git-хуки, токен GitHub, где
    память Claude Code. Проверки — код в `cli/src/doctor.ts`, личная часть — из
    `vdx-environment.yaml`.
  - `vdx audit` — проект против рубрики `vdx-rubric-vodmal` (сейчас `v1.20.0`,
    16 осей: lifecycle-interface, tests, static-analysis, ci, branch-protection,
    reproducibility, code-style, dependency-hygiene, secrets-config,
    git-hygiene, observability, docs, mock-infra, shared-infra,
    shared-infra-drift, release-artifact). Оси про сайт (og:image, деплой,
    домен) в рубрике нет — поиск `og:image|website|сайт` по
    `vdx-rubric.yaml` пуст.
  - `vdx init` — пишет манифест vdx в `mise.toml` проекта (стек, baseline,
    глаголы жизненного цикла).
- **Граница doctor и audit уже решена** (O40, закрыт 2026-10-07): сет один,
  документа два — `vdx-rubric.yaml` (оси, уровни, дрейф проекта) и
  `vdx-environment.yaml` (личное и машинное, `ok|warning` + remedy, без уровней).
  Похожий случай: автор коммитов остался в doctor, потому что он «свойство копии
  репо, а не проекта». Отсюда развилка: владелец сказал «от vdx doctor», а
  og:image главной страницы — свойство проекта, то есть по O40 ось рубрики.
  Решено 2026-11-28: рубрика и audit (Decision Log #2).
- **Одна часть стандарта уже известна — от генератора og-карточек** (из письма):
  карточка превью ссылок 1200×630. Сайт отдаёт `/og/<страница>.png`, один раз
  берёт PNG у генератора запросом со своего сервера, хранит у себя, при отказе
  генератора отдаёт запасную; на странице `og:image` с `og:image:width` /
  `og:image:height`. Образцы: vorobyev.org (`app/OgImageController.php`,
  `app/ShareCardGenerator.php`); строже всех t23b.org — подписанный адрес
  картинки. Генератор (`~/PhpstormProjects/git.vorobyev.name/og-image-generator`):
  маршрут `pages/api/<сайт>/default.js`, ассеты в `public/`, строка в таблице
  `README.md`, проверка на живом
  `https://og-image-generator-vodmal.vercel.app/api/<сайт>/default`. Все четыре
  сайта это прошли (по словам отправителя, не проверено).

## Decision Log

### #1 / 2026-11-27 / Кристалл отложен для основной сессии, сессия intercom ТЗ не пишет

**Source:** assistant
**Basis:** observed
**Basis-detail:** правила сессии intercom в стартовой строке этой сессии (vdm
2.85.0): «Work that changes the code is left for the owner's main session as a
crystal … the working tree is shared with it»; письмо
`new-project-standard-brief` прочитано целиком.
**Context:** письмо просит исследовать пять проектов и написать ТЗ. Сессия
intercom могла сделать обзор репо сама (это только чтение) или завести кристалл.
**Why:** обзор четырёх репо и проектирование ТЗ — не «маленькое дело» сессии
intercom. ТЗ ляжет в `docs/` общего рабочего дерева. Развилка doctor/audit
требует слова владельца, а в эту панель никто не смотрит. Поэтому статус `ready`
(парковка, Mode B): место активного кристалла не занимается, задачи в Tasks не
заводятся.
**Implication:** основная сессия берёт кристалл в работу (`in-progress`),
начиная с вопроса владельцу из Next actions.

### #2 / 2026-11-28 / Стандарт проекта — ось рубрики и `vdx audit`; audit обязателен в новом проекте

**Source:** owner
**Basis:** user-stated
**Basis-detail:** письмо `infra-hq` → `vdx` `owner-word-new-project-standard-1128`
(2026-11-28T15:49Z), ответ в цепочку `infra-hq/vdx-new-project-standard-question`.
Лист infra-hq 28.11, пункт 3; владелец отпустил лист в чате HQ-сессии 28.11
словами «Лист прочитал. Разбирай забирай». Слова — пересланные штабом, не из
транскрипта этой сессии.
**Context:** развилка из Next actions: (a) ось рубрики и `vdx audit`, (b) новые
проверки в `vdx doctor`, (c) doctor называет итог audit одной строкой.
**Выбор:** «✓ выбрано: audit по рубрике, doctor остаётся машиной и копией» —
вариант (a).
**Реплика владельца под пунктом, целиком:**

> Да пусть идет в аудит, НО важный момент что аудит должен форситься в новом
> проекте иначе агент не знает к какому стандарту тянуть что и что пытаться
> сделать. Да он как-то сообразил про health и deployer (для php стека) - но
> скорее всего из-за того что посмотрел в примере который я дал, а не потому что
> это потребовалось системно типа вот через audit. И да еще какой-то момент тоже в
> рамках нашей infra - если мы подключили Sentry новый, то логично чтобы сам агент
> и/или его штаб начали получать сигналы. Т.е. это еще я связка с echelon.
> Организовать надо это корректно с правильным разделеним ответственностей между
> всеми infra ручками-ножками. Если ты хочешь чтобы я продолжил тему через focused
> комануд что ты дал ниже - окей.

**Why:** совпадает с O40 (свойства проекта — рубрика, с уровнями и дрейфом;
doctor — машина и копия). Новое требование сверх O40: в новом проекте audit не
по желанию, а обязателен — агент нового проекта узнаёт стандарт из audit, а не из
примера, который ему показали. Как сделать обязательным — решает vdx (слова
штаба: «Как сделать его обязательным, решаешь ты»).
**Implication:**
- ТЗ: стандарт свойств проекта — оси рубрики (`vdx-rubric-vodmal` сначала, потом
  зеркало), проверка — `vdx audit`; `vdx doctor` не расширяется проверками
  проекта.
- ТЗ: механизм, которым audit обязателен в новом проекте, — часть «как агент
  создаёт проект». Факт на 2026-11-28: хук плагина
  `plugin/scripts/session-start.sh` зовёт `vdx ai --check` и
  `vdx doctor --check`, audit не зовёт; `vdx init` audit не запускает (слово
  `audit` в `cli/src/init.ts` — только в комментарии манифеста).
- Связка «подключили новый Sentry → сигналы агенту проекта и/или его штабу»
  (echelon) — не часть vdx, пока: штаб infra-hq разводит её по рукам и долю vdx,
  если будет, пришлёт отдельным письмом (⏰ 2026-12-04, Next actions).

### #3 / 2026-11-28 / Доля vdx в связке «подключили Sentry → сигналы»: три пункта для ТЗ

**Source:** infra-hq
**Basis:** user-stated
**Basis-detail:** письмо `infra-hq` → `vdx` `new-project-standard-sentry-share`
(2026-11-28T15:54Z, в цепочке `owner-word-new-project-standard-1128`); штаб развёл
связку по рукам в своём кристалле `hq-repeatable-protocols`, DL #7. Главная доля —
у echelon (их письмо `sentry-signals-hand-and-hq`): одна заявка Sentry, сигналы
руке и штабу, проверка «Sentry никто не собирает». Это предложение штаба, слово
vdx — при написании ТЗ.
**Context:** Decision Log #2 оставил связку Sentry за штабом до его письма.
**Выбор (предложение штаба, принять в ТЗ или ответить, почему нет):**
1. Проверку «Sentry заявлен в источники штаба» в рубрику не брать: факта нет в
   репозитории — заявка лежит то у руки, то у штаба, и предикат по файлам руки
   соврёт для одной из форм. Покрытие проверяет echelon.
2. Ось observability не видит Sentry, поставленный плагином CMS: `isPackagePresent`
   читает `composer.json`, `package.json` и `server/package.json` корня
   (`cli/src/facts.ts:195-210`, сверено 2026-11-28). У сайта-визитки третьего лица (Grav)
   Sentry — плагин `user/plugins/sentry/composer.json`, DSN —
   `user/env/prod/config/plugins/sentry.yaml`; 27.11 он принял тестовую ошибку, а
   `VDX_OFFLINE=1 vdx audit --json` 28.11 дал ему observability L2 (у
   telegram.vorobyev.name с `sentry/sentry` в корневом `composer.json` — L4; цифры
   штаба, здесь не перепроверены). Как узнавать Sentry независимо от стека, решает
   vdx.
3. В ТЗ «как агент заводит проект»: шаги вне репозитория — письмом штабу проекта
   (`echelon hq <корень>`; у сайтов зоны — infra-hq), не руками агента. Sentry:
   учётку и порядок держит штаб (протокол «Sentry для сайта»), учётку и DSN заводит
   владелец, сбор — echelon. Агент, которого audit ведёт к L3 observability, пишет
   штабу. Так же — связь с зоной и строка `head:` у echelon по слову владельца.
**Why:** разделение ответственности, которого просил владелец (Decision Log #2:
«с правильным разделением ответственностей между всеми infra ручками-ножками»):
vdx судит о том, что видно в репозитории; что вне его — у штаба и echelon. Пункт 2
— пробел самого vdx: живой Sentry сайта на CMS audit считает отсутствующим.
**Implication:** три пункта Next actions ниже; срока нет — когда основная сессия
возьмёт кристалл.

### #4 / 2026-11-28 / ТЗ v0.1: audit ведёт по классу проекта, пункты штаба приняты

**Source:** assistant
**Basis:** observed
**Basis-detail:** обход 2026-11-28 (vdx 0.72.0, сет в CLI `v1.20.0`):
`vdx audit --json` и `vdx doctor --json` по четырём репо, их `mise.toml`,
`.github/workflows/deploy.yml`, `deploy.php`, `docs/deployment.md`, CLAUDE.md;
пустой репо в scratchpad — `vdx init --dry-run`, `vdx audit`, `vdx doctor`.
Таблица фактов — в ТЗ, § «Что снято с репо».
**Context:** Decision Log #2 отдал vdx, как сделать audit обязательным;
Decision Log #3 — три пункта штаба на слово vdx; Sidetracks #1–#3 открыты.
**Выбор:**
1. Audit называет следующий шаг: первый невыполненный уровень словами и `hint`
   уровня из рубрики (сегодня причину даёт только `branch-protection`).
2. Класс — `kind = "site"` в манифесте, цели класса — `kinds.site` в рубрике;
   цель оси — лучшее, что уже есть у одного из сайтов семьи (Sidetrack #2).
3. Обязательность — `vdx init` с audit в конце, `vdx audit --check` в хуке
   плагина (строка в проекте с `kind` ниже стандарта и в молодом репо без
   манифеста), скилл `vdx:new-project`. Старый проект без `kind` хук не трогает.
4. Оси сайта `site-deploy` (рецепт → smoke `/healthz` → откат → выкладка после
   проверок) и `site-share-card` (теги → своя картинка с запасной → живая
   проверка 200 `image/png` 1200×630 по `url` из манифеста) — Sidetracks #1, #3.
5. Пункты штаба (Decision Log #3): п. 1 принят — факт вне репо, рубрика не
   судит; п. 2 принят — Sentry по SDK в любом отслеживаемом `composer.json` /
   `package.json` вне `vendor/` и `node_modules/`; п. 3 принят — шаги вне репо
   письмом штабу проекта.
**Why:** агент сайта A сам пишет, что выкладка «as the siblings», чинит у себя
два дефекта smoke-теста соседей и несёт их baseline `v1.7.0` — стандарт ходит
копиями. Audit без «что дальше» не может его заменить: у сайта A 14 осей ниже
цели и ни одного шага. Класс в манифесте, потому что пустому проекту нечего
распознавать, а сайты семьи на четырёх стеках. «Лучшее у семьи» — цель, которую
сосед уже показал выполнимой; иначе L4 везде и gap у всех, то есть ничего.
Хук молчит у старых проектов без `kind`: «обязателен в новом» — слово
владельца, и строка в каждой сессии сорока старых проектов была бы шумом.
**Implication:** пять выпусков — ТЗ, § «Порядок выпусков»; первый — сет patch и
CLI (Р6). Перевод действующих сайтов на стандарт — по слову владельца (выпуск 5).
**Поправка 2026-11-28** (письмо og-image-generator `site-share-card-l2-host`,
22:39Z, — их сверка с кодом генератора и живыми главными четырёх сайтов): L2
`site-share-card` проверяет хост `og:image` (тот же, что у `url` из манифеста),
а не путь `/og/…png`. У www.t23b.org, образца строгой карточки, адрес
`/og-image?…`, и проверка по пути поставила бы ему уровень ниже остальных.
Расширение не сверяется (`?v=<хеш>` у двух сайтов), запасная картинка — `hint`
по коду сайта. ТЗ, Р4, поправлено.

### #5 / 2026-11-28 / Выпуск 1: три предиката, корень CMS — существующим `primary_subpackage`

**Source:** assistant
**Basis:** observed
**Basis-detail:** `vdx audit --json` (`VDX_OFFLINE=1`, CLI из `cli/`) восьми проектов до и
после правки: сайт на Grav, vorobyev.org, www.vrbv.us, mediko, telegram.vorobyev.name,
www.t23b.org, vdx, trading-tools-bookmap; клон сайта на Grav в scratchpad с
`primary_subpackage = "misc/tools"`.
**Context:** ТЗ, Р6 предлагал для корня CMS новое поле `[_.vdx] tools` или глаголы mise.
**Выбор:**
1. Шаблон тестов `ci` — `composer(?: (?:-d|--working-dir)[= ]\S+)? test`; разбор задач
   (`runnerCalls`) пропускает значение `-d` / `--working-dir` у composer.
2. mago — в флаге `phpstan_present` («есть анализатор»), не новым флагом: новый флаг с
   весом 1.0 разбавил бы долю остальных (сумма PHP 4.5 → 5.5), и проект с phpstan, strict
   и psalm упал бы с L3 до L2.
3. `package_present` получает `anywhere: true` (только у Sentry в `observability` L3):
   `git ls-files` манифестов вне `vendor/` и `node_modules/`; вне git — корень. Старый
   vdx аргумент не читает и смотрит корень, как раньше, — поэтому patch, не minor.
4. Корень CMS — существующее `primary_subpackage`: на клоне сайта на Grav с `misc/tools`
   `static-analysis` честно L0 (L1 давал phpstan самой Grav). Нового поля не нужно;
   remedy — `hint` выпуска 2, запись в манифест — агентом сайта (выпуск 5).
**Why:** сдвинулось ровно предсказанное (Grav: `ci` L1 → L4, `observability` L2 → L3;
vorobyev.org: `static-analysis` L0 → L1), шесть проектов без изменений — правки не
задели тех, кого не касались.
**Implication:** выпуск — сет v1.20.1 (тег) и CLI 0.73.0; ТЗ, Р6, уточнено.

### #6 / 2026-11-28 / Выпуск 2: «What next» по-английски, только недостающее; стек `unknown` — не для библиотечных осей

**Source:** assistant
**Basis:** observed
**Basis-detail:** аудит из `cli/` 85 проектов на m3 (стек `unknown` у 24, все уже на общем L0);
восемь проектов до и после — уровни не сдвинулись; отчёт сайта на Grav и пустого репо.
**Context:** ТЗ, Р1, Р7, Р8 — форма вывода «Что дальше», место подсказок в формате сета,
что делать с осями для стеков при неизвестном стеке.
**Выбор:**
1. «What next» — английский, как весь вывод CLI (`Not checked`, `In this clone`); раздел
   после таблицы осей, сначала critical. Требование — только недостающее: `all_of` —
   невыполненные ветки, `any_of` — все варианты в скобках, `at_least_n_of` — «N more of»,
   флаговая ось — доля веса и недостающие флаги.
2. `hint` — `levels.<L>.hint` и `stack_implementations.<stack>.hint`; сами подсказки в
   сете — выпуск 3 (сет minor), формат — сейчас: старый vdx поле пропускает.
3. Стек `unknown`: ось с `applies_to` — «не проверено», если её `applies_when` не ложен;
   `release-artifact` у не-библиотеки остаётся `excluded`. Общий уровень не меняется ни у
   кого: все 24 таких проекта уже L0 (штабы, сеты, заметки — «не проверено» в их отчёте
   честно: стека у них нет, и audit так и говорит).
4. Шапка: `scored_with` — `metadata.version` сета; другая версия в манифесте — строка
   `baseline = "…"` для `mise.toml`, версия новее вшитой — `npm update -g`; без манифеста —
   `vdx init`. Манифест самого vdx поднят с `v1.5.0` до `v1.20.1`.
**Why:** агент нового проекта видел «gap» на 14 осях и ни одного шага (ТЗ, «Что снято»,
п. 1); теперь у каждой оси ниже цели есть строка, что сделать.
**Implication:** выпуск — CLI 0.74.0; подсказки и класс `site` — выпуск 3.

### #7 / 2026-11-28 / Защита — «до пользователей доходит только проверенное», для всех проектов без исключений

**Source:** owner
**Basis:** user-stated
**Basis-detail:** ответ владельца в этой сессии на раунд 1 брейншторма (brainstorm + grill) о
`branch-protection` при origin в gitolite и зеркале на GitHub.
**Context:** у 14 репо gitolite хук зеркалирует ветки `--force` на GitHub (`FriendsOfVoDmAl`,
`VoDmAl`); защита веток в приватных репо на бесплатном тарифе недоступна; у шести выкладка
через GitHub Actions ждёт `needs: testing`. Q1 — что гарантирует защита: (a) непроверенное не
доходит до прода, (b) и `master` не красный через `vdx push`, (c) (b) для всех; Q2 — только
сайты или все зеркалируемые.
**Выбор:** Q1 — (a): «Согласен». Q2 — все: «Я бы скзаал что все. Т.е. скорее (b) потому что не
очень понятно почему исключения нужны».
**Предложение владельца, не решено:** «Мы можем и перевернуть - мирроринг делать через github
action ко мне. У нас же есть сейчас проекты которые отсутствуют у меня в git и сразу идут на
github?» — раунд 2 брейншторма.
**Why:** вред, от которого ось защищает, — непроверенное у пользователей; правило одно для всех
проектов, у каждого своё «до пользователей» (выкладка, публикация, ветка, которую читают).
**Implication:** правило оси — по способу, каким проект доходит до пользователей, а не по
хостингу; как его записать и что с разворотом зеркала — раунд 2.

### #8 / 2026-11-28 / Разворот: pc → GitHub → git.vorobyev.name, без платного тарифа; правило оси — «каждый путь к пользователям ждёт проверки»

**Source:** owner
**Basis:** user-stated
**Basis-detail:** ответ владельца в этой сессии на раунд 2 брейншторма.
**Context:** Q3 — разворачивать ли зеркало: (a) только где пользователи читают ветку и репо
публичный (ai-dev-plugins), (b) все и Team/Pro, (c) все без оплаты — копии у владельца и прямой
CI, без защиты веток в приватных репо. Q4 — правило `branch-protection` для всех: выкладка и
публикация в CI ждут проверяющей задачи; ветку, которую читают пользователи, защищает хостинг;
выкладка мимо CI (Vercel на каждый push, `dep deploy` руками) не засчитывается.
**Выбор:** Q3 — (c): «Давай (c) я по сути просто экономил время раньше и путь был простым - pc →
git.vorobyeb.name → github. В этот момент стоило переделать pc → github → git.vorobyev.name».
Q4 — «Да».
**Why:** gitolite первым был ради простоты пути, а не ради принципа; GitHub — там, где CI и
Vercel, копия у владельца — зеркалом. Гарантию Q1 даёт проверка перед выкладкой, где бы ни был
origin.
**Implication:** origin 14 зеркалируемых репо — GitHub; зеркало в gitolite — обратным путём
(как — раунд 3); шесть репо только на GitHub получают копию у владельца. Работа вне vdx —
gitolite-admin и nas-info, развести — infra-hq (письмо после раунда 3). Доля vdx — правило оси
по пути к пользователям (выпуск 3), `vdx push` и audit для origin на GitHub уже есть.

### #9 / 2026-11-28 / «Пути нет» говорит манифест; зеркало в gitolite — один сборщик у nas-info

**Source:** owner
**Basis:** user-stated
**Basis-detail:** ответ владельца в этой сессии на раунд 3 брейншторма: «Q5. Согласен / Q6.
Согласен» — оба на рекомендованный вариант (a).
**Context:** Q5 — проекты без видимого пути к пользователям (решения задач, штабы,
черновики): (a) `kind = "sandbox"` в манифесте — ось не требуется, без `kind` audit считает,
что ветку читают; (b) без `kind` всегда «читают»; (c) угадывать по отсутствию файлов (ошибся бы
на ai-dev-plugins). Q6 — зеркало GitHub → gitolite: (a) сборщик nas-info на s01 по списку репо
`VoDmAl` и `FriendsOfVoDmAl` из API, `fetch --mirror` раз в несколько минут; (b) Action в каждом
репо; (c) webhook на s01. Факты: gitolite — на s01, restic копирует его репо раз в неделю, runner
s02 — только у организации `FriendsOfVoDmAl`.
**Выбор:** Q5 — (a), Q6 — (a).
**Why:** Q5 — правило без исключений: «пути нет» проект говорит сам, а не audit угадывает. Q6 —
один механизм вместо копии рецепта в каждом репо (беда, которую нашёл обход сайтов), без ключа
к gitolite в репо, новые репо и шесть «только GitHub» попадают в зеркало сами, бэкап restic —
через gitolite.
**Implication:** брейншторм закрыт, открытых вопросов нет. Выпуск 3: правило
`branch-protection` по пути к пользователям, `kind = "sandbox"` — «пути нет». Письмо infra-hq —
разворот 14 репо и сборщик (nas-info, gitolite-admin, remote на станциях, тексты выкладки в
`docs/deployment.md` сайтов).

### #10 / 2026-11-28 / Выпуск 3: выкладка руками не засчитывается никогда, Vercel — только при защите ветки

**Source:** assistant
**Basis:** observed
**Basis-detail:** аудит из `cli/` восьми проектов без `kind` и клонов трёх сайтов с `kind =
"site"` и `url` (живая проверка карточки); тесты `cli/tests/unit/site-kind.test.ts`.
**Context:** правило Р9 (DL #7–#9) надо записать предикатами так, чтобы «нет» называло причину;
цели `kinds.site` — по Р3.
**Выбор:**
1. `branch-protection` L3: `all_of[deploy_not_by_hand, any_of[manifest_kind sandbox,
   branch_requires_checks, all_of[gha_ship_needs_checks, vercel_after_ci]]]`. Выкладка руками
   (deploy.php, который не запускает CI) выкатывает рабочее дерево — её не спасает и защита
   ветки. Vercel выкатывает ветку — защита ветки её покрывает, без защиты нужна выкладка из CI.
   Предикаты положительные (`… → true | { no }`), чтобы «нет» шло в отчёт с причиной: у `not`
   причина теряется.
2. «CI запускает выкладку» читает и шаги с `|| true`: шаг выкладки сайтов начинается с `dep
   deploy:unlock … || true`, и маскировка оси `ci` спрятала бы `dep deploy` (первый прогон дал
   vorobyev.org и сайту на Grav «по рукам» — поймано сверкой, исправлено, тест).
3. Цели `kinds.site` — таблица Р3; `site-deploy` и `site-share-card` — supporting, чтобы новые
   оси не меняли общий уровень проектов без класса (у них оси `excluded`).
4. `site-share-card` L1 — `tracked_file_contains` (шаблоны в глубине темы CMS), L2/L3 —
   `live_share_card` по `url`: один дочерний node на запрос, как `hosting.ts`.
**Why:** сверка — уровни без `kind` сдвинулись только у `branch-protection` и только у проектов,
чья выкладка ждёт тестов (telegram.vorobyev.name, www.t23b.org, vorobyev.org, сайт на Grav: L2 →
L4); www.vrbv.us (в `testing` нет тестов) и mediko («deploy.php is run by hand») — нет. С `kind
= "site"`: сайт на Grav — на стандарте, кроме `code-style` и `shared-infra`; `site-share-card`
L3 у всех трёх; www.vrbv.us — `site-deploy` L1 (smoke бьёт в главную, не в `/healthz`).
**Implication:** выпуск — сет v1.21.0, CLI 0.75.0.

### #11 / 2026-11-29 / Выпуск 4: `--check` офлайн и только по знанию; `init` не спрашивает класс, а называет

**Source:** assistant
**Basis:** observed
**Basis-detail:** пустой репо в scratchpad: `vdx audit --check` до и после `vdx init --kind site
--url`; тесты `cli/tests/unit/init-kind-check.test.ts`.
**Context:** ТЗ, «Как audit становится обязательным»: хук зовёт `vdx audit --check`, `vdx init`
кончается audit, скилл `vdx:new-project`; ТЗ, Р2 — `init` в терминале спрашивает класс.
**Выбор:**
1. `--check` идёт с `VDX_OFFLINE=1`: хук — при каждом старте сессии, хостинг и живой сайт не
   спрашиваются; ось, чей уровень не проверен (`unknown`), не «ниже стандарта» — иначе карточка
   по `url` и защита ветки на gitolite звучали бы в каждой сессии.
2. Строка — первая critical ось ниже цели, иначе первая; число осей и «все — `vdx audit`».
3. Молодой репо — вершина git без коммитов или с первым моложе 14 дней; в подпапке репо, вне git
   и у старого репо без манифеста — тишина.
4. `vdx init` класс не спрашивает, а печатает строку «no class in the manifest: vdx init --kind
   <site|sandbox>»: агент запускает `init` без терминала, а класс — его шаг 3 по скиллу.
   Отступление от ТЗ, Р2 (там — вопрос в терминале).
5. `--kind`/`--url` на готовом `mise.toml` правят только блок `[_.vdx]` (или старый `[vdx]`):
   задачи, комментарии, подтаблицы целы; без блока — дописывается новый.
**Why:** хук не должен шуметь там, где audit не знает наверняка; молчание старых проектов без
класса — слово владельца «audit должен форситься в новом проекте».
**Implication:** выпуск — CLI 0.76.0, плагин 0.16.0 (хук и скилл).

### #12 / 2026-11-29 / Выпуск 5 — сейчас, письмами штабам: сайты получают `kind = "site"`

**Source:** owner
**Basis:** user-stated
**Basis-detail:** ответ владельца в этой сессии: «Да» на вопрос «Переводить ли сайты сейчас?» с
вариантами (a) сейчас, одним письмом infra-hq (он раздаёт агентам сайтов), mediko — через
mediko-hq; (b) после разворота зеркала; (c) пока не переводить; рекомендация — (a).
**Context:** выпуск 4 вышел (CLI 0.76.0); `kind` делает хук громким для сайта, пока оси ниже целей.
**Выбор:** (a). Штабы по `echelon hq`: infra-hq — vorobyev.org, www.vrbv.us, mkrivosheeva.ru,
vorobyev.name; t23b-program — www.t23b.org; mediko-hq — mediko. telegram.vorobyev.name — бот, не
сайт: класса ему нет, не переводится.
**Why:** стандарт от разворота не зависит; с `kind` агенты сайтов видят «What next» каждую
сессию.
**Implication:** три письма (infra-hq, t23b-program, mediko-hq); итоги — Next actions.

### #13 / 2026-11-30 / WordPress: плагин Sentry засчитан на L2 и L3 `observability` (сет v1.23.0)

**Source:** assistant
**Basis:** observed
**Basis-detail:** письмо агента блога evermind `vdx/evermind-observability-wordpress` (2026-11-30): L2 ищет
monolog, а ошибки блога идут в Sentry плагином `wpackagist-plugin/wp-sentry-integration` 8.12.0 из корневого
`composer.json`. Сверено в репо блога на m3: плагин в `require`, его каталог в git не лежит (отслеживается
только mu-плагин `wp-content/mu-plugins/wp-sentry-integration.php`), так что `anywhere` из v1.20.1 его
`sentry/sentry` не видит. `vdx audit --rubric <сет v1.23.0>`: evermind — L1 → L3 (цель L3); vdx, www.t23b.org,
telegram.vorobyev.name — без изменений. Сессия intercom vdx.
**Context:** у WordPress ни ядро, ни плагины не пишут библиотекой логов (PHP `error_log`); monolog ради
предиката — пакет, которым ничто не пользуется, а без L2 ось по дельтам не доходит до L3.
**Выбор:** пакет плагина — в `any_of` L2 и L3. Отвергнуто: `roots/wordpress` на L2 — голый WordPress
получил бы уровень логов, которых у него нет; WordPress без плагина остаётся L1.
**Why:** решение v1.20.1 («Sentry, поставленный плагином CMS, засчитывается») доведено до WordPress, где плагин
ставится из wpackagist, а не лежит в git.
**Implication:** сет v1.23.0 (`fd473f8`). `vdx audit` читает сет, вшитый в CLI, — у evermind L3 появится с
выпуском vdx, который его вшивает (кристалл `plugins-by-project-class`, Next actions).

### #14 / 2027-01-02 / Оси класса `site` у сайта без Docker и Traefik: правим проверки, а не сайты

**Source:** assistant
**Basis:** observed
**Basis-detail:** письма `vdx/vorobyev-name-site-predicates` и `vdx/site-standard-axes-vrbv` (2026-12-24); файлы сайтов
на lft; черновик правки — `references/site-predicates-v1.29.0.patch` (к сету v1.28.0, `git apply --check` проходит);
`VDX_OFFLINE=1 vdx audit --rubric` (0.89.0) до и после на одиннадцати каталогах. Сессия intercom vdx.
**Context:** двум сайтам audit предлагал завести файлы и пакеты ради предиката.
**Выбор:**
1. `shared-infra-drift` — `applies_when: has_file misc/traefik-global`: описание оси это и говорит, а условия не было.
   Переходить на Global Traefik сайт не обязан.
2. `reproducibility` L1 — и `has_task: up`: L1 лестницы — «поднимается одной командой».
3. `observability` L2 — и `laravel/framework`, `symfony/monolog-bundle` (monolog приходит с ними); L3 — и
   `sentry/sentry-laravel`. `anywhere` не помог бы: он читает `composer.json`, а не lock.
4. `secrets-config` L2 — у Symfony (`symfony/framework-bundle`) образец — `.env` при `.env.local` в `.gitignore`.
5. `shared-infra` L1 — и `traefik.enable`: сайт на Grav за Traefik без `ports:` стоял на L0.
6. `site-deploy` L3, подсказка — `invoke('rollback')`: `deploy:rollback` в Deployer 7 нет.
7. `vdx init` не пишет `[tools] php`: из `>=8.2` он делает закрепление `8.2`, и mise собирает PHP из исходников.
**Why:** сдвинулось только названное: vorobyev.name — `observability` L1 → L3; www.vrbv.us — `secrets-config` L1 → L2;
www.t23b.org — `secrets-config` L1 → L3, `observability` L1 → L4; сайт на Grav — `shared-infra` L0 → L2; у пяти
проектов без копии Traefik `shared-infra-drift` — `excluded`. Общий уровень ни у кого не изменился.
**Implication:** Sidetrack #7. Сайтам отвечено: файлов ради этих осей не заводить.

## Sidetracks

### #1. Проверка og:image — кандидат первой проверки «стандарта сайта»

**Возникло в:** письмо `new-project-standard-brief`, последний абзац
**Описание:** отправитель предлагает проверку: у главной страницы сайта есть
`og:image`, и по нему приходит 200 `image/png` 1200×630. Сегодня так у самого
свежего сайта (`/og/home.png`). Это сетевая проверка живого сайта: таких
предикатов у рубрики пока, вероятно, нет, и нужен адрес сайта. Где его брать —
манифест? — не решено.

**Status:** resolved 2026-11-28 → Decision Log #4, п. 4: уровень L3 оси
`site-share-card`, адрес — `[_.vdx] url`, без него «не проверено», офлайн —
«неизвестно».

### #2. «Сайт» — класс проектов, а не стек

**Возникло в:** Текущая модель, сверка с D2 (рубрика иерархическая: general →
lang/platform-specific)
**Описание:** у сайтов-визиток разные стеки (PHP у vorobyev.org; у mediko — свой),
а стандарт og-карточки общий для всех. Иерархия рубрики идёт по стекам, так что
стандарту сайта нужен свой способ сказать «этот проект — сайт». Похожее уже есть
у профиля: `agent.when[]` — условие для класса проектов (D14). Проверить, что из
этого подходит рубрике.

**Status:** resolved 2026-11-28 → Decision Log #4, п. 2: `kind` в манифесте,
предикат `manifest_kind`, цели класса — `kinds.site`.

### #3. health и deployer у PHP-сайта — агент взял из примера, не из audit

**Возникло в:** реплика владельца, Decision Log #2
**Описание:** агент самого свежего сайта сам сделал health-проверку и deployer
(PHP-стек), но, по оценке владельца, потому что посмотрел пример, который владелец
дал, а не потому, что этого потребовал audit. Кандидаты осей стандарта для
PHP-стека; при обходе репо проверить, у кого из четырёх они есть и как устроены.

**Status:** resolved 2026-11-28 → Decision Log #4, п. 4: `/healthz`, Deployer,
smoke-тест с откатом — у всех трёх сайтов infra-hq, у mediko Deployer руками;
ось `site-deploy` для класса `site`, не для стека PHP.

### #4. `vdx init`: «Добавь тиски» — опечатка и русский в английском выводе

**Возникло в:** `vdx init … --kind site --dry-run` в репо блога evermind, 2026-11-29 (сессия intercom)
**Описание:** когда глаголы не нашлись, `init` печатает `> Not mapped: up, down, … Добавь тиски в
\`mise.toml\` вручную.` (`cli/src/init.ts:527`): «тиски» вместо «задачи», и строка по-русски посреди
английского вывода. Агенты сайтов увидят её на первом шаге стандарта (у evermind и www.vrbv.us
`mise.toml` нет). Правка — одна строка по-английски, с тестом на вывод плана; основная сессия.

**Status:** open

### #5. `vdx init` пишет задачу npm командой composer

**Возникло в:** письмо агента www.t23b.org `vdx/vdx-init-maps-missing-composer-script` (2026-11-30, vdx 0.76.0)
**Описание:** `vdx init . --kind site --url https://www.t23b.org --dry-run` даёт `build` — `run = "composer build"`,
`test` — `run = "composer test"`, оба «matched via exact». В `composer.json` таких скриптов нет, только
`build:*` и `test:*`. Отправитель решил, что «exact» засчитан по префиксу группы. Причина другая (сверено в коде
и в репо сайта на m3): `build` и `test` есть в `package.json` (`encore production --progress`, `jest`).
`listAllTasks` (`cli/src/facts.ts:173`) сливает имена из `mise.toml`, scripts `composer.json`, scripts
`package.json` и `Makefile` в один `Set` без источника. `renderRunCommand` (`cli/src/init.ts:121`) пишет команду
по стеку проекта: у `php` — `composer <задача>`. Так же сломается задача из `Makefile` или из `package.json` у
любого PHP-проекта с фронтендом. Правка: помнить источник задачи и писать команду по нему (`composer`,
`npm run`/`pnpm run`/`yarn` по lock-файлу, `make`, `mise run`). Когда имя есть в двух источниках, назвать
оба в alternatives. Тест — на форме сайта: `composer.json` с одними `build:*` и `test:*`, `package.json` с
`build` и `test`, `package-lock.json`; ждём `npm run build` / `npm run test`. Основная сессия, выпуском CLI.
Сайт от ответа не зависит: задачи в `mise.toml` правит руками его рабочая сессия (кристалл `vdx-site-standard`).

**Status:** open

### #6. Стандарт сайта на WordPress: оси, которые меряют файлы, а у WP это делает плагин на сервере

**Возникло в:** письмо агента mediko `vdx/site-standard-wordpress-fit` (2026-12-03, `--reply-to
mediko-hq/mediko-onto-site-standard`) — ответ «стандарт под WordPress не подходит» из пункта «Итоги штабов на
перевод сайтов». mediko на `kind = site` с 02.12 (vdx 0.78.0, сет v1.21.0), audit L0. От ответа не ждёт.
**Описание:**
1. `site-share-card` L1 — `tracked_file_contains` `og:image:width`/`height`. У WP теги выводит Yoast SEO, плагин
   лежит в `shared/plugins` на сервере, не в git. Факт mediko 02.12 (curl): страница товара отдаёт 800×592, главная —
   `og:*` без `og:image`. Файловая проверка ставит L0 и там, где теги есть, и не видит пробела на главной.
   Кандидат: L1 — `any_of` файл или живая проверка тегов по `url` (новый `live_share_card: { check: tags }`,
   рядом с `host`/`image` L2–L3).
2. `observability` L2 — снято сетом v1.23.0 (DL #13): `wpackagist-plugin/wp-sentry-integration` в `require`
   засчитан на L2 и L3. Условие — плагин через composer; у mediko корневой `composer.json` — только Deployer,
   плагины на сервере. Без Sentry WordPress остаётся L1 — так решено.
3. `site-deploy` L2 — regex `healthz|readyz|/health` по `deploy.php`. Выполнимо mu-плагином; естественный smoke
   WP — главная и `/wp-admin/` по `url`. Кандидат: принять smoke по `url` манифеста.
4. Без просьбы: ядро и сторонние плагины WP обновляются на сервере мимо git (у mediko ядро едет rsync с Mac);
   `reproducibility` этого не видит. Кандидат — пин версии ядра, если будет класс под WP.
Решить (основная сессия, правка сета — minor): свой класс `wordpress` или правка проверок класса `site`.
Наклон сессии intercom — правка проверок (п. 1, 3): их форма полезна и не-WP сайтам, класс по стеку
противоречит DL #4, п. 2 («сайт — класс, не стек»); п. 4 — отдельно, по слову владельца.

**Status:** open

### #7. Правка проверок `site` по письмам vorobyev.name и www.vrbv.us

**Возникло в:** письма 2026-12-24, Decision Log #14
**Описание:** сет minor: приложить `references/site-predicates-v1.29.0.patch` в `vdx-rubric-vodmal`, дальше — правила
синхронизации из CLAUDE.md (тег, копия в CLI, `DEFAULT_BASELINE`, зеркало, тесты). В CLI — `collectTools`
(`cli/src/init.ts:222`) без `php`; `node` из `engines` закрепляет так же («>=18» → «18») — решить заодно. Патча нет на два
места:
1. предикат `site-deploy` L3 — слово `rollback` где угодно: засчитывает и вызов несуществующей `deploy:rollback`, и
   комментарий. Нужен вызов (`invoke('rollback')`, `dep rollback`), тест — на обеих формах;
2. цель `dependency-hygiene` у `site` — L2 (`composer audit` в CI): по правилу DL #4 («лучшее у семьи») — да: один из сайтов
   уже на L2, а «aligned» без этой проверки ничего не говорит о советах безопасности в lock. Но красный `composer
   audit` остановит и выкладку, которая к совету не относится, — спросить владельца; рекомендация — поднять.
Тем же выпуском — Sidetracks #4, #5 (`init`) и #6 (WordPress).

**Status:** open

## Next actions

- [x] Спросить владельца: где живёт стандарт проекта — (a) ось рубрики и
      `vdx audit`, как велит O40 (свойство проекта, с уровнями и дрейфом);
      рекомендация — (a), `vdx doctor` остаётся машиной и копией, а процедура
      нового проекта — `vdx init` плюс audit; (b) новые проверки в `vdx doctor`,
      как он сказал; (c) doctor называет итог audit одной строкой. Ответ — запись
      в Decision Log. — when: ответ владельца; вопрос ушёл 2026-11-27 строкой в
      его список у HQ (письмо `infra-hq/vdx-new-project-standard-question`:
      `ask` по архивному письму отказал). Итог infra-hq 2026-11-28
      (`vdx-new-project-standard-question-outcome`): вопрос в `obligations.md`
      штаба, раздел «Ход владельца» (infra-hq@49a2b75), три варианта, штаб за
      (a); срока нет, пересмотр штаба ⏰ 2026-12-04; ответ владельца infra-hq
      перешлёт дословно письмом в ту же цепочку; check: `/vdm:intercom check`
      — **ответ 2026-11-28: (a), audit обязателен в новом проекте**, Decision
      Log #2.
- [x] Ждём infra-hq: связка «новый Sentry → сигналы агенту проекта и/или его
      штабу» (echelon) — штаб разводит по рукам, долю vdx, если будет, пришлёт
      отдельным письмом — when: письмо infra-hq; пересмотр ⏰ 2026-12-04;
      check: `/vdm:intercom check` — **пришло 2026-11-28**
      (`new-project-standard-sentry-share`), Decision Log #3.
- [x] Decision Log #3, п. 1: решить в ТЗ — проверку «Sentry заявлен в источники
      штаба» в рубрику не брать (покрытие — echelon), или ответ штабу, почему нет.
- [x] Выпуск 1 (ТЗ Р6), в нём Decision Log #3, п. 2: observability узнаёт Sentry независимо от стека
      (плагин CMS: `composer.json` плагинов, DSN в отслеживаемом конфиге) — правка
      предиката в `vdx-rubric-vodmal` и/или `cli/src/facts.ts`; проверка — audit
      сайта-визитки третьего лица (Grav) перестаёт давать L2 за отсутствие Sentry.
- [x] Decision Log #3, п. 3: в шагах агента, создающего проект, — шаги вне
      репозитория письмом штабу (`echelon hq <корень>`), не руками агента: Sentry
      (учётка и DSN — владелец, сбор — echelon), связь с зоной, строка `head:`.
- [x] Выпуск 1 — что сделано 2026-11-28 (Decision Log #5): сет `v1.20.1` в
      `vdx-rubric-vodmal` (`adfe028`, тег `v1.20.1` на GitHub), CLI —
      `anywhere` у `package_present`, `composer -d`, копия рубрики, зеркало,
      `DEFAULT_BASELINE` (`7a35815`, в `main` после CI). Остаётся: `vdx publish
      minor` (0.73.0) владельцем — `--dry-run` проходит, обновление станций; check: после выпуска
      `vdx audit` сайта на Grav из npm-версии — `ci` L4, `observability` L3.
      **Выпущено 2026-11-28:** CLI 0.73.0 (`b7b74fa`), m3 и lft на 0.73.0; npm-версия на
      обеих — сайт на Grav `ci` L4, `observability` L3, vorobyev.org `static-analysis` L1.
- [x] Выпуск 1 (ТЗ Р6), остальное: шаблон `ci` узнаёт
      `composer --working-dir=<dir> test`, `static-analysis` узнаёт mago, корень
      CMS не манифест проекта — сет patch (`vdx-rubric-vodmal` сначала, потом
      копия в `cli/rubric/` и зеркало), предикаты — `cli/src/predicates.ts`,
      `cli/src/facts.ts`; check: audit сайта A — `ci` L4, `observability` L3;
      vorobyev.org — `static-analysis` выше L0.
- [x] Выпуск 2 (ТЗ Р1, Р7, Р8): «Что дальше» и `hint` в формате рубрики, шапка
      с версией оценки, стек `unknown` — «не проверено»; спеки
      `docs/specs/rubric-format.md`, `mcp-api.md` — код и тесты готовы 2026-11-28
      (Decision Log #6, `cli/src/next-step.ts`); остаётся: коммит, `vdx push`,
      `vdx publish minor` (0.74.0) владельцем, станции; check: `vdx audit` пустого
      репо из npm-версии — раздел «What next» с `vdx init --stack`.
      **Выпущено 2026-11-28:** CLI 0.74.0 (`e422403`, код `2d8c288`); m3 на 0.74.0 —
      пустой репо: «What next» и «no manifest names a baseline: `vdx init`», сайт на
      Grav — 13 осей с шагом.
- [x] lft на 0.74.0: в 22:40 не отвечала по ssh (timeout на 22-м порту) — when: lft
      снова в сети (или ближайший topgrade, версия не закреплена); check:
      `ssh lft vdx --version` — 0.74.0, иначе `ssh lft npm update -g @vodmal/vdx-cli --prefer-online`.
      **2026-11-29:** lft ответила (0.73.0), обновлена сразу до 0.75.0.
- [x] Выпуск 3 (ТЗ Р2–Р5): `kind`, `url`, `kinds.site`, оси `site-deploy` и
      `site-share-card` (L2 — по хосту `og:image`, не по пути: поправка к
      Decision Log #4, обещано og-image-generator в `site-share-card-l2-host-outcome`),
      калибровка целей по трём сайтам (сет minor). Код, сет и сверка готовы 2026-11-28
      (Decision Log #10, `cli/src/site.ts`); остаётся: коммит сета с тегом `v1.21.0` (строка
      владельцу), коммит CLI, `vdx push`, `vdx publish minor` (0.75.0), станции; check:
      `vdx audit` сайта на Grav из npm-версии с `kind = "site"` в клоне — `site-deploy` L4,
      `site-share-card` L3.
      **Выпущено 2026-11-29:** сет `v1.21.0` (`9fca9ee`, тег на GitHub), CLI 0.75.0
      (`a343f81`, код `499113e`); m3 и lft на 0.75.0; npm-версия: клон сайта на Grav —
      `site-deploy` L4, `site-share-card` L3, `branch-protection` L4; vorobyev.org на lft —
      `branch-protection` L4. Обещание og-image-generator (L2 по хосту) выполнено — итог им.
- [x] Выпуск 4: `vdx init --kind`, init с audit в конце, `vdx audit --check`,
      хук плагина, скилл `vdx:new-project` (плагин — `version` в
      `plugin/.claude-plugin/plugin.json`). Код, хук, скилл готовы 2026-11-29 (Decision Log
      #11, `cli/src/audit-check.ts`, `plugin/skills/new-project/SKILL.md`, плагин 0.16.0);
      остаётся: коммит, `vdx push`, `vdx publish minor` (0.76.0), станции; check: на станции с
      0.76 и плагином 0.16 новая сессия в пустом репо получает строку «a new project without a
      vdx manifest».
      **Выпущено 2026-11-29:** CLI 0.76.0 (`a505411`, код `587b0e9`), плагин 0.16.0 в `main`;
      m3 и lft на 0.76.0; `vdx audit --check` из npm на пустом репо и хук из репо с npm-vdx —
      строка «a new project without a vdx manifest» в `additionalContext`.
- [ ] Плагин 0.16.0 на станциях вживую: в кеше Claude Code на m3 — 0.15.16 (маркетплейс ещё не
      подтянул) — when: обновление маркетплейса на станции; check: каталог
      `~/.claude/plugins/cache/vodmal-claude-code-marketplace/vdx/0.16.0` и новая сессия в
      пустом репо со строкой хука.
- [x] Выпуск 5: перевод действующих сайтов на стандарт (`vdx init --kind site`
      их агентами), mediko — через mediko-hq — when: слово владельца после
      выпуска 4. **Слово 2026-11-29 — «Да»** (Decision Log #12); письма ушли: `infra-hq/sites-onto-standard`
      (vorobyev.org, www.vrbv.us, mkrivosheeva.ru, vorobyev.name), `t23b-program/t23b-onto-site-standard`,
      `mediko-hq/mediko-onto-site-standard`; сессии intercom трёх штабов подняты.
- [ ] Итоги штабов на перевод сайтов: что `kind = "site"` стоит в манифестах (infra-hq — четыре
      сайта, t23b-program — www.t23b.org, mediko-hq — mediko или ответ «стандарт под WordPress не
      подходит» — тогда свой класс в сете) — when: их письма, срока нет; check: `/vdm:intercom check`,
      затем `vdx audit --check` в каждом репо сайта — строка «below the `site` standard» или тишина.
      2026-11-29 21:51Z — первый итог, mediko-hq (`mediko-onto-site-standard-outcome`): передали
      агенту mediko (`mediko/site-standard-vdx-init`), `init` — по слову владельца; «стандарт под
      WordPress не подходит» mediko напишет vdx напрямую (`--reply-to` на бриф); CI — первый пункт
      audit — mediko не начинает без слова владельца, план идёт через mediko-hq. Ждём: infra-hq,
      t23b-program, ответ mediko, если будет. 2026-11-29 21:55Z — infra-hq (`sites-onto-standard-outcome`):
      брифы четырём агентам сайтов (`sites-onto-standard` в ящике каждого, без `waits` — возьмут в сессии
      владельца), адрес vorobyev.name — `https://vorobyev.name` (www — 301 на него); у всех четырёх на m3 в
      `master` 1–2 коммита не в origin, уйдут тем же push. Их вопрос — блог WordPress evermind
      (`wordpress.vorobyev.name`, `https://vorobyev.name/evermind/`, в зоне штаба с 28.11): ответ 2026-11-29 —
      класс `site` (DL #12 — сайты зоны), шаг `vdx init . --kind site --url https://vorobyev.name/evermind/`,
      `mise.toml` там нет, `--dry-run` на m3 — php, ни одного глагола: в `composer.json` нет scripts, задачи
      руками. 2026-11-29 21:57Z — t23b-program (`t23b-onto-site-standard-outcome`): relay агенту www.t23b.org
      (`t23b-site-standard`), итог агент шлёт штабу t23b-program. Ждём: итоги агентов сайтов через их штабы.
      2026-11-30 (сессия intercom): infra-hq (`evermind-onto-site-standard-outcome`) передал шаг агенту
      evermind; тот поставил `kind = "site"` и спросил про `observability` под WordPress — ответ сетом v1.23.0
      (Decision Log #13). Агент www.t23b.org прислал баг `init` — Sidetrack #5; `init` там не запускали.
      2026-12-24 — трое из четырёх сайтов infra-hq с `kind = "site"` (их письма штабу): vorobyev.org — все оси на цели,
      www.vrbv.us и vorobyev.name — вопросы о проверках, Decision Log #14. У четвёртого, сайта на Grav, на lft
      2027-01-02 `kind` в манифесте нет.
- [ ] Sidetrack #7: сет minor по патчу, `init` без `[tools] php`, вызов `rollback`, вопрос владельцу о цели
      `dependency-hygiene` L2; после выпуска — строка vorobyev.name (`vorobyev-name-site-predicates`) и www.vrbv.us
      (`site-standard-axes-vrbv`) с версией
- [x] ТЗ, § «Открыто»: что защищать у origin в gitolite (`branch-protection`
      сайта) — к выпуску 3. **Решено 2026-11-28** (Decision Log #7–#9); ТЗ, Р9. Брейншторм с владельцем 2026-11-28 (brainstorm + grill),
      факты: у 15 из 31 репо gitolite хук `github-mirror-organization` (`git push
      --force` всех веток в `FriendsOfVoDmAl/<репо>`, приватные); защита веток там
      недоступна — «Upgrade to GitHub Pro or make this repository public» (пять сайтов,
      `gh api …/protection`); у всех пяти выкладка ждёт `needs: testing`; в gitolite
      `RW+ = vdm`, у www.t23b.org ещё один человек. Варианты: гейт — выкладка (ось не
      требуется сайту), гейт у клиента (`vdx push` через ветку-шлюз), гейт на сервере
      (VREF gitolite спрашивает GitHub), origin на GitHub (платно или публично), ничего.
      Раунд 1 — Q1 (что гарантирует защита сайта), Q2 (только сайты или все 15) — when:
      ответ владельца; итог — Decision Log. **Раунд 1 решён** (Decision Log #7: Q1 — (a), Q2 —
      все). Раунд 2 — Q3 (разворот зеркала: GitHub — origin, Action зеркалирует в gitolite),
      Q4 (правило оси для всех: «каждый путь к пользователям ждёт проверки») — when: ответ
      владельца. **Раунд 2 решён** (Decision Log #8: Q3 — (c), Q4 — да). Раунд 3 — Q5
      (проекты без видимого пути к пользователям), Q6 (как зеркалировать в gitolite: один
      сборщик у nas-info или Action в каждом репо) — when: ответ владельца; затем письмо
      infra-hq о развороте. **Раунд 3 решён** (Decision Log #9: Q5 — (a), Q6 — (a)).
- [x] Письмо infra-hq: разворот origin 14 зеркалируемых репо на GitHub и сборщик GitHub →
      gitolite у nas-info (Decision Log #8, #9) — развести по nas-info, gitolite-admin и
      проектам; слова владельца дословно — when: этот ход; check: `/vdm:intercom sent` —
      письмо лежит у infra-hq; итог штаба — ответом в цепочку. **Ушло 2026-11-28**
      (`infra-hq/reverse-mirror-github-origin`), сессия intercom infra-hq поднята.
- [ ] Sidetrack #4: строка `init` о ненайденных глаголах — по-английски, без «тиски», с тестом; выпуском CLI
- [ ] Sidetrack #5: `init` пишет команду по источнику задачи, не по стеку; тест на форме www.t23b.org; выпуском
      CLI. После выпуска — строка агенту www.t23b.org в цепочку `vdx-init-maps-missing-composer-script`, что вышло
- [ ] Sidetrack #6: WordPress на стандарте `site` — правка проверок `site-share-card` L1 и `site-deploy` L2 по `url`
      или свой класс; сет minor; итог агенту mediko на `site-standard-wordpress-fit` (первый ответ ушёл 2026-12-04)
- [ ] Итог infra-hq на `reverse-mirror-github-origin`: как развели (nas-info — сборщик,
      gitolite-admin — снять хуки вместе с origin, проекты — remote и тексты выкладки) и
      вопрос владельцу о доступе второго человека к www.t23b.org — when: их письмо, срока нет;
      check: `/vdm:intercom check`. 2026-11-29 штаб спросил владельца через эту сессию
      (`reverse-mirror-owner-questions`), владелец ответил по одному: 1 — «Конечно только (а).»
      (сборщик берёт 10 репо, кроме рабочих argus-cdd, global-auth-risk-model, limex-tsp;
      пояснение — `reverse-mirror-q1-meaning`); 2 — «Забрать он за это время ничего не
      сделал» (запись второго человека к www.t23b.org снять, на GitHub не приглашать,
      `reverse-mirror-q2-answer`). Ждём итог штаба о разводке.
- [x] Outcome to `infra-hq` по `new-project-standard-sentry-share`: когда ТЗ
      написано — письмо infra-hq (`send infra-hq … --reply-to
      vdx/new-project-standard-sentry-share`) со ссылкой на ТЗ: какие из трёх
      пунктов Decision Log #3 приняты и почему нет остальные. 2026-11-28 ушёл
      только итог «записано в кристалл»; итог по ТЗ — 2026-11-28,
      `new-project-standard-sentry-share-outcome-tz`: приняты все три.
- [x] Обойти четыре репо из § Назначение: что у них общего и чего нет у
      кого — манифест vdx в `mise.toml`, итог `vdx audit` и `vdx doctor`,
      CLAUDE.md/HANDOFF, хуки, CI, деплой, og-карточка, регистрация в intercom,
      память Claude Code внутри проекта. Таблица фактов — сюда или в
      `references/` (публичный репо: без адресов третьих лиц).
- [x] Теоретический пустой проект: `git init` в scratchpad, прогнать
      `vdx init --dry-run`, `vdx audit`, `vdx doctor` — что они говорят пустому
      проекту и чего не говорят.
- [x] Написать ТЗ (диагностика + шаги агента, создающего проект) в `docs/`,
      решение — в `docs/decisions.md`; стандарт — оси рубрики и `vdx audit`
      (Decision Log #2); новые оси — сначала `vdx-rubric-vodmal`, потом зеркало
      (CLAUDE.md, правила синхронизации).
- [x] В ТЗ: как audit становится обязательным в новом проекте, чтобы агент
      узнавал стандарт из audit (Decision Log #2; решает vdx). Сегодня ни хук
      плагина, ни `vdx init` audit не зовут.
- [x] Sidetrack #1: решить, входит ли проверка og:image главной страницы в ТЗ
      и откуда диагностика берёт адрес сайта
- [x] Sidetrack #2: решить, как рубрика узнаёт, что проект — сайт (класс, а не
      стек)
- [x] Sidetrack #3: при обходе репо — есть ли health-проверка и deployer у
      PHP-сайтов и как устроены; решить, входят ли они в оси стандарта PHP-стека
- [x] Outcome to `og-image-generator`: intercom reply new-project-standard-brief — ушёл 2026-11-28 (`new-project-standard-brief-outcome`): ТЗ v0.1, их часть — ось `site-share-card`; их сессия intercom поднята

## References

- Письмо-источник: `~/.claude/vdm/intercom/vdx/_done/new-project-standard-brief.md`
  (хранилище intercom, вне репо) — слова владельца дословно, полные пути всех
  четырёх репо, описание og-карточки. Не скопировано в `references/`: репо
  публичный, а письмо называет сайт третьего лица; всё, что нужно для работы,
  пересказано выше.
- Ответ владельца: `~/.claude/vdm/intercom/vdx/_done/owner-word-new-project-standard-1128.md`
  (от infra-hq, 2026-11-28) → Decision Log #2. Итог vdx штабу:
  `infra-hq/owner-word-new-project-standard-1128-outcome` — просьба вынести в
  лист владельца строку входа `vdx ai '/Users/vdm/AI Projects/vdx' --focused
  "стандарт нового проекта"`; обход репо, пустой проект и ТЗ — мяч vdx в той
  сессии (Next actions выше).
- `docs/decisions.md` — O40 (граница doctor и audit), D2, D14.
- `cli/src/doctor.ts`, `cli/src/init.ts`, `vdx-rubric-vodmal/vdx-rubric.yaml`
  (`v1.20.0`).
