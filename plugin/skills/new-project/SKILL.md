---
name: new-project
description: How an agent starts a new project so that it meets the owner's standard from the first session — the class in the vdx manifest, the standard from `vdx audit`, the steps outside the repository by letter to the project's HQ. Use when asked to create, start or set up a new project or a new site ("новый проект", "завести сайт", "новый сайт"), when the session-start line from vdx says "a new project without a vdx manifest" or "below the … standard", or when taking an old project onto the standard (`vdx init --kind`).
---

# A new project, on the standard from the first session

The standard of a project is the owner's rubric, and `vdx audit` names it: the
targets of the project's class and, for every axis below its target, the next
level and what it takes ("What next"). Learn it from there, not from a sibling
project you were shown: copies drift — the first site built "as the siblings"
carried their old baseline and two defects of their smoke test
(docs/new-project-standard.md in the vdx repository).

## Steps

1. **Folder and git.** `git init` in the project's place, or a clone. The
   repository on the hosting is the owner's: GitHub, `VoDmAl` or
   `FriendsOfVoDmAl` — a collector of nas-info copies both to the owner's
   gitolite by itself. Creating it is step 5, by letter.
2. **Machine and clone:** `vdx doctor <root>`. Do what its remedies say: the
   commit author (`git config --local …`), `vdx doctor --fix <root>` for the
   memory in `.claude/memory/` — the fix on the user's word, as the line says.
3. **Manifest:** `vdx init <root> --kind <site|sandbox|content> --stack <id> [--url <address>]`.
   - `site` — a site: deploy that checks itself, the link preview card;
     `sandbox` — nothing reaches users (task solutions, an HQ, a draft);
     `content` — texts and media of a site, code only for checks and export
     (vdx 0.84+; an older vdx refuses it and names the classes it knows).
   - `--url` — the live site; the checks of the preview card ask it.
   - Generate the manifest, never copy one from a sibling: then it carries the
     current baseline.
   - An existing project: `vdx init --kind` sets only the class and the address
     in its manifest; tasks and comments stay.
   - At the end `vdx init` prints What next.
4. **Work through What next**, critical axes first. Take the example from the
   axis's hint (which repository shows it), not from whatever you were shown.
   After each step: `vdx audit <root>`.
5. **Steps outside the repository go by letter, not by your hands.** The
   addressee is the project's HQ: `echelon hq <root>` names it (sites of the
   zone: infra-hq). The letter says what is needed and why, with the axis and
   the level from audit. For a site:
   - the repository on GitHub and its secrets, the runner, the deploy folder,
     nginx, the `/readyz` token — the HQ splits them between the owner and
     nas-info;
   - Sentry — the owner opens the account and the DSN by the HQ's protocol
     "Sentry для сайта", echelon collects; write when audit leads you to
     `observability` L3;
   - the route of the preview card generator — a letter to og-image-generator
     (`/vdm:intercom send og-image-generator …`);
   - the link to the zone and the `head:` line of echelon — on the owner's
     word, through the HQ.
6. **Check:** `vdx audit --check <root>` prints nothing — every axis is at the
   target of the class or above. A step that waits for an answer to a letter
   stays an open item in the project's crystal, with the letter and a date.

## What audit asks of the path to users

`branch-protection` asks whether anything unchecked can reach users, not
whether the hosting protects a branch: a Deployer recipe run by hand never
counts; then one of — `kind = "sandbox"`, the hosting protects the branch, or
the deploy runs in CI after the tests (`needs:`) and Vercel deploys nothing past
them.
