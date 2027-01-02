# Спека: формат манифеста проекта

Статус: **draft v0.2**. Манифест возможностей проекта — то, что агент читает,
чтобы эксплуатировать проект без анализа. См. [../decisions.md](../decisions.md)
D4 (манифест = `mise.toml` + vdx-метаблок), D6 (MCP-сервер vdx читает этот блок).

## Расположение

В корневом `mise.toml` проекта — таблица `[_.vdx]` с подтаблицами (с vdx
0.26). Документация mise: «mise never reads the `[_]` table, so you can keep
your own data in a config file without mise rejecting the key» — это её место
для данных других инструментов.

До 0.26 манифест жил в `[vdx]`. vdx читает и его, если `[_.vdx]` нет; `vdx
audit` тогда пишет строку `note`. mise 2026.10 на `[vdx]` печатает `mise WARN
unknown field … vdx` при каждом запуске (Sidetrack #6 кристалла
vdx-dogfooding). Переносить проект стоит, когда на всех его машинах vdx 0.26
или новее: старый vdx `[_.vdx]` не видит. `vdx init` пишет `[_.vdx]`;
`vdx_record_success_path` дописывает манифест там, где он уже есть, а новый —
в `[_.vdx]`.

## Полная схема

```toml
# mise.toml

[tools]
php = "8.5"
node = "22"

[tasks.up]
description = "Start the project locally"
run = "docker compose up -d"

[tasks.down]
run = "docker compose down"

[tasks.test]
run = "composer test"

# ... аналогично build/check/fix

# === vdx metadata ===
[_.vdx]
schema_version = "0.2"
name = "vodmalbot"                   # optional: короткое имя проекта (сессия vdx ai)
baseline = "github.com/vodmal/vdx-rubric@v0.2.0"
stack = "php"                        # php | node | python | go | meta | mixed
primary_language = "PHP"
primary_subpackage = "api"           # optional: stack-specific предикаты идут в эту папку
kind = "site"                        # optional: класс проекта — site | sandbox (сет v1.21.0, vdx 0.75) | content (сет v1.23.0)
url = "https://www.example.org"      # optional: живой сайт — для проверок, что его спрашивают
verbs = ["up", "down", "build", "test", "check", "fix"]

[_.vdx.shared_infra]
provider = "github.com/vodmal/traefik-global@v1.0.0"
precheck = true                      # vdx up автоматически поднимает infra
healthcheck_url = "https://traefik.localhost.lime.co"

[_.vdx.success_path]
last_verified = "2026-05-22"
verified_by = "claude-code"
host_os = "macos-25"
notes = "tested in Ghostty + OrbStack"

[_.vdx.audit]
last_run = "2026-05-22T14:30:00Z"
baseline_version_at_run = "v0.2.0"
achieved_level = "L2"
acknowledged_drift = []              # axis_ids, дрейф осознанно зафиксирован
```

## Поля

- `schema_version` — версия формата манифеста.
- `name` *(optional)* — короткое имя проекта для людей: `{project}` в имени
  сессии `vdx ai` ([environment-format.md](environment-format.md)). Без него —
  источники профиля, затем имя репозитория.
- `baseline` — ссылка на owner-рубрику + версия. Формат `host/owner/repo@tag`
  (как Go modules). Аудит загружает **именно эту** версию (D11).
- `stack` — общая характеристика; влияет на стек-специфичные оси.
- `kind` *(optional, vdx 0.75)* — класс проекта (`docs/new-project-standard.md`,
  Р2). Цели осей берутся из `kinds.<класс>.targets` сета вместо `default_target`
  (override проекта сильнее), оси класса (`site-deploy`, `site-share-card` у
  `site`) оцениваются, остальным — `excluded`. `sandbox` — до пользователей ничего
  не идёт: `branch-protection` защищать нечего. Без `kind` — прежние цели.
- `url` *(optional, vdx 0.75)* — адрес живого сайта; его читает
  `live_share_card` (GET главной и картинки, без записи). Без `url` такая проверка
  — «не проверено», при `VDX_OFFLINE=1` — тоже. По тому же адресу `deploy_smokes_url`
  узнаёт smoke-тест выкладки в файлах проекта, сайт он не спрашивает (vdx 0.90).
- `primary_subpackage` *(optional)* — относительный путь до subpackage, в
  котором живёт основной manifest стека (`package.json`/`composer.json`/...).
  Для осей с `applies_to: [<stack>]` evaluator меняет `projectRoot` на эту
  папку — предикаты `has_file`/`package_present`/`tsc_flag`/`config_value`
  смотрят в subpackage. Оси без `applies_to` (lifecycle-interface, ci,
  reproducibility, secrets-config, git-hygiene, observability, docs,
  shared-infra*) всегда работают от корня. Если поле не задано — evaluator
  пробует auto-resolve через `findSubPackages()`, но только у корня без
  своего манифеста стека: использует subpackage, если ровно один совпадает
  со `stack` или он в репо один. Корень со своим манифестом — сам проект,
  папка рядом с манифестом (снимок старого сайта, инструмент) его не
  подменяет (с vdx 0.55.1); нужна она — поле задать явно. См. O31 в
  `../decisions.md`.
  Файловые предикаты (`has_file`, `file_contains`, `config_value`,
  `package_present`, `tsc_flag`) ищут недостающий файл во второй половине
  (с vdx 0.25): subpackage — в корне (`.github/`, `.gitignore` у репо одни),
  корень без своего манифеста стека — в subpackage (`engines` в
  `cli/package.json`). Задачи (`has_task`) — только свои: `vdx test` в корне
  запускает задачи корня.
- `verbs` — список стандартных глаголов, которые проект **обязуется** выставить.
  Если задача `up` определена в `[tasks]`, она должна быть в `verbs`. vdx-audit
  падает при расхождении.
- `[_.vdx.shared_infra]` — декларация зависимости от общей инфры (D8). `precheck:
  true` → `vdx up` сам поднимает её перед `mise run up`.
- `[_.vdx.success_path]` — для self-improving discovery: hooks (D6) пишут сюда
  после успешной верификации команд (фиксация мгновенно-работающего пути).
- `[_.vdx.audit]` — последний результат аудита: watermark для drift-алгоритма.

## Проекция в AGENTS.md (D4)

vdx-cli умеет регенерировать секцию `## Commands` в `AGENTS.md` (или создать
файл) на основе манифеста. Секция помечена парой маркеров `<!-- vdx:commands -->`
и `<!-- /vdx:commands -->` — между ними содержимое управляется vdx; вне маркеров
файл под контролем человека.

Пример секции:

```markdown
<!-- vdx:commands -->
## Commands

This project follows the vdx lifecycle interface
(baseline: github.com/vodmal/vdx-rubric@v0.2.0).

| Verb | What it does | Native command |
|------|--------------|----------------|
| `mise run up`    | Start project locally | `docker compose up -d` |
| `mise run down`  | Stop project          | `docker compose down`  |
| `mise run test`  | Run tests             | `composer test`        |
| `mise run check` | Quality checks (no edits) | `composer check`   |
| `mise run fix`   | Auto-fixes             | `composer fix`        |
| `mise run build` | Build assets/db        | `composer build`      |
<!-- /vdx:commands -->
```

Команда регенерации — `vdx sync-agents`. CI можно настроить так, чтобы рассинхрон
falsified коммит.

## Жизненный цикл манифеста

1. **Bootstrap** (`vdx init`):
   определяет стек по `composer.json`/`package.json`/`go.mod`/etc., генерирует
   начальный `mise.toml` с шеллящими задачами поверх существующих
   `composer scripts` / `npm scripts` / `Makefile`. Команда — по файлу, где
   задача определена, а не по стеку: `build` из `package.json` у PHP-сайта —
   `npm run build` (vdx 0.90). В `[tools]` — только `node` и только когда
   `engines.node` называет версию (`22`, `^22.11`), а не открытый диапазон;
   `php` не пишет: mise собирает его из исходников. Добавляет блок `[_.vdx]` и
   секцию в `AGENTS.md`.
2. **Discover-and-record** (нет манифеста, агент в проекте):
   vdx skill через Claude Code анализирует проект, находит native команды,
   проверяет работоспособность (`mise run up` → `curl healthcheck`), и через
   hook вызывает `vdx_record_success_path` (см. mcp-api.md) — манифест появляется,
   следующая сессия начинается мгновенно.
3. **Update**: автор правит `mise.toml` напрямую; `vdx sync-agents` обновляет
   проекцию в `AGENTS.md`.

## Открытые вопросы

См. [../decisions.md](../decisions.md): O15 (`verbs` декларация vs автодискавер),
O16 (формат `acknowledged_drift`).
