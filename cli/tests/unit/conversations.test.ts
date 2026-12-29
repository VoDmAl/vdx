import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { spawnSync } from 'node:child_process';
import {
  bashCallLine,
  queuedLine,
  turnLine,
  resumeHookLine,
  bashLine,
  commandLine,
  compactLine,
  hookLine,
  ID,
  replyLine,
  thinkingLine,
  skillLine,
  startedOn,
  toolResultLine,
  userLine,
  promptLine,
  titleLine,
  writeConversation,
  writeHistory,
} from './transcripts.ts';
import { tmpDir } from './tmp.ts';
import { transcriptCache } from '../../src/transcript-cache.ts';
import {
  claudeConfigDir,
  claudeTrusts,
  copyAhead,
  describeAge,
  findInConversations,
  historyMarks,
  isEmpty,
  isLeftAfterLook,
  joinMarks,
  LOOK_GAP_MS,
  latestPerMachine,
  listConversations,
  LIVE_SESSIONS_SCRIPT,
  liveConversationId,
  liveSessionsHere,
  type LiveSession,
  machineLine,
  STARTED_BY_LINE_PREFIX,
  machineOf,
  parseMachineReport,
  projectDirName,
  readConversation,
  runsInProject,
} from '../../src/conversations.ts';

describe('where Claude Code keeps conversations', () => {
  it('names the project folder by the path, every non-alphanumeric character a dash', () => {
    expect(projectDirName('/Users/vdm/AI Projects/vdx')).toBe('-Users-vdm-AI-Projects-vdx');
    expect(projectDirName('/Users/vdm/PhpstormProjects/git.vorobyev.name/ga-demo')).toBe(
      '-Users-vdm-PhpstormProjects-git-vorobyev-name-ga-demo',
    );
  });

  it('takes $CLAUDE_CONFIG_DIR over ~/.claude', () => {
    expect(claudeConfigDir({}, '/h')).toBe('/h/.claude');
    expect(claudeConfigDir({ CLAUDE_CONFIG_DIR: '~/cc' }, '/h')).toBe('/h/cc');
  });
});

// Claude Code 2.1.308 (claude-memory-in-project DL #13): the folder's record or one above it,
// inside a git checkout up to its top; no config — nobody knows.
describe('claudeTrusts', () => {
  let home: string;
  beforeEach(() => {
    home = tmpDir('vdx-trust-');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));
  const trusted = (dirs: string[], file = path.join(home, '.claude.json')) =>
    fs.writeFileSync(
      file,
      JSON.stringify({ projects: Object.fromEntries(dirs.map((d) => [d, { hasTrustDialogAccepted: true }])) }),
    );

  it('the folder or one above it; inside a git checkout, up to its top only', () => {
    const projects = path.join(home, 'Projects');
    const plain = path.join(projects, 'notes');
    const repo = path.join(projects, 'repo');
    fs.mkdirSync(plain, { recursive: true });
    fs.mkdirSync(path.join(repo, '.git'), { recursive: true });
    fs.mkdirSync(path.join(repo, 'src'));
    expect(claudeTrusts(plain, {}, home)).toBeNull();
    trusted([projects]);
    expect(claudeTrusts(plain, {}, home)).toBe(true);
    expect(claudeTrusts(repo, {}, home)).toBe(false);
    trusted([repo]);
    expect(claudeTrusts(path.join(repo, 'src'), {}, home)).toBe(true);
    expect(claudeTrusts(plain, {}, home)).toBe(false);
  });

  it('reads .claude.json in $CLAUDE_CONFIG_DIR when it is set', () => {
    const cc = path.join(home, 'cc');
    fs.mkdirSync(cc);
    trusted([home], path.join(cc, '.claude.json'));
    expect(claudeTrusts(home, { CLAUDE_CONFIG_DIR: cc }, home)).toBe(true);
    expect(claudeTrusts(home, {}, home)).toBeNull();
  });
});

describe('readConversation', () => {
  let dir: string;
  beforeEach(() => {
    dir = tmpDir('vdx-conv-');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const read = (lines: string[]) => {
    const file = path.join(dir, `${ID.a}.jsonl`);
    fs.writeFileSync(file, lines.join('\n') + '\n');
    return readConversation(file, new Date());
  };

  it('takes the machine of the last start — a resume on another machine moves it there', () => {
    const c = read([startedOn('lft'), userLine('hi'), startedOn('m3'), userLine('again')]);
    expect(c?.machine).toBe('m3');
    expect(c?.id).toBe(ID.a);
  });

  it('reads the machine only from the hook — not from a turn that quotes the line', () => {
    const c = read([userLine(`${machineLine('m3')}; quoted by hand`), promptLine('x')]);
    expect(c?.machine).toBeNull();
  });

  it('refuses a label that would read as an ssh option', () => {
    expect(read([startedOn('-oProxyCommand=x'), userLine('hi')])?.machine).toBeNull();
  });

  it("titles it by Claude's title, else the last prompt", () => {
    expect(read([userLine('hi'), promptLine('first'), titleLine('Inbox'), promptLine('second')])?.title).toBe('Inbox');
    expect(read([userLine('hi'), promptLine('first'), promptLine('second')])?.title).toBe('second');
  });

  it('skips a conversation nobody wrote in — only the hook ran', () => {
    expect(read([startedOn('lft')])).toBeNull();
  });

  describe('how it began and how it ended (vdx-ai-predictable DL #3)', () => {
    const readWith = (lines: string[], wraps = ['vdm:wrap']) => {
      const file = path.join(dir, `${ID.a}.jsonl`);
      fs.writeFileSync(file, lines.join('\n') + '\n');
      return readConversation(file, new Date(), wraps)!;
    };

    it('begun by /clear with nothing typed is empty; the first prompt makes it a conversation', () => {
      const cleared = readWith([commandLine('clear'), startedOn('lft')]);
      expect([cleared.bornClear, cleared.typed, isEmpty(cleared)]).toEqual([true, 0, true]);
      const begun = readWith([commandLine('clear'), startedOn('lft'), userLine('go on with the crystal')]);
      expect([begun.bornClear, begun.typed, isEmpty(begun)]).toEqual([true, 1, false]);
      expect(isEmpty(readWith([startedOn('lft'), userLine('hi')]))).toBe(false);
    });

    it("counts what the person typed — not a `!` command, a tool's result or a tagged text", () => {
      const c = readWith([
        startedOn('lft'),
        userLine('first'),
        toolResultLine('ok'),
        bashLine('git status'),
        userLine('<task-notification>done</task-notification>'),
        userLine('<channel source="echelon" kind="jira">new task</channel>'),
        userLine('second'),
      ]);
      expect(c.typed).toBe(2);
    });

    it('finished: a wrap ran and nothing was typed after it — the `!` commit line does not count', () => {
      expect(
        readWith([startedOn('lft'), userLine('work'), skillLine('vdm:wrap'), bashLine('sh /tmp/c.sh')]).finished,
      ).toBe(true);
      expect(readWith([startedOn('lft'), userLine('work'), commandLine('vdm:wrap')]).finished).toBe(true);
      expect(readWith([startedOn('lft'), skillLine('vdm:wrap'), userLine('one more thing')]).finished).toBe(false);
      expect(readWith([startedOn('lft'), userLine('work'), skillLine('vdm:intercom')]).finished).toBe(false);
    });

    // nas-info, 2026-11-26: of 14 conversations «Задача от HQ-сессии» in t23b-program, 11 ended with `vdx ai --close`
    // and still stood «unfinished» (vdx-ai-list-owner-findings П. 2). The forms are those the transcripts hold.
    it('finished: the session closed itself — `vdx ai --close` or intercom close — with nothing typed after', () => {
      const closed = (command: string, after: string[] = []) =>
        readWith([startedOn('lft'), userLine('work'), bashCallLine(command), ...after]).finished;
      expect(closed('vdx ai --close 2>&1 | tail -3')).toBe(true);
      expect(closed(`cd "/Users/vdm/AI Projects/echelon" && vdx ai --close 2>&1 | tail -3`)).toBe(true);
      expect(
        closed(`cd "/Users/vdm/AI Projects/echelon"; "/Users/vdm/.claude/plugins/x/intercom.sh" close 2>&1 | tail -15`),
      ).toBe(true);
      expect(closed('I=~/x/intercom.sh; "$I" check --count; "$I" close')).toBe(true);
      expect(closed('vdx ai --close', [userLine('one more thing')])).toBe(false);
    });

    // hq-session-mode Sidetrack #10: a step's tab is the owner's to close; the step says that its work is done.
    it('finished: a step marked itself with `vdx ai --done`; a message of the person after it takes the mark off', () => {
      const at = (lines: string[]) => readWith([startedOn('lft'), userLine('work'), ...lines]).finished;
      const done = bashCallLine(`vdx ai '/Users/vdm/AI Projects/vdx' --done`);
      expect(at([done])).toBe(true);
      expect(at([done, replyLine('Done, the outcome is sent.')])).toBe(true);
      expect(
        at([done, turnLine('<task-notification>x</task-notification>', '2026-12-24T10:00:00Z', 'task_notification')]),
      ).toBe(true);
      expect(at([done, turnLine('а что с lft?', '2026-12-24T10:07:00Z')])).toBe(false);
      expect(at([done, turnLine('а что с lft?', '2026-12-24T10:07:00Z'), done])).toBe(true);
      expect(at([bashLine('vdx ai --done')])).toBe(true);
      // Named in a brief, in a search of the help: no mark.
      expect(at([bashCallLine(`vdx ai '/p' --focused "Шаг" --prompt "Сделай X; vdx ai --done в конце"`)])).toBe(false);
      expect(at([bashCallLine('vdx ai --help | grep -- --done')])).toBe(false);
    });

    it('a close named in a brief or a heredoc is no close', () => {
      const closed = (command: string) =>
        readWith([startedOn('lft'), userLine('work'), bashCallLine(command)]).finished;
      // The HQ session starting a step: the step's prompt says how it ends itself.
      expect(
        closed(`vdx ai '/p' --focused "Шаг 3" --detach --prompt "Сделай X; итог — письмом; vdx ai --close в конце"`),
      ).toBe(false);
      expect(
        closed(
          `cat > /tmp/brief.txt <<'EOF'\nЗадача от HQ-сессии.\nvdx ai --close\nEOF\nvdx ai '/p' --focused "Шаг" --prompt "$(cat /tmp/brief.txt)"`,
        ),
      ).toBe(false);
      expect(closed('vdx ai --help | grep -- --close')).toBe(false);
      expect(closed('grep -n "intercom.sh close" README.md')).toBe(false);
    });

    it("who started it: an agent start's line marks it; a later start by the person clears the mark", () => {
      const byHq = hookLine(
        `${machineLine('lft')}; …\n${STARTED_BY_LINE_PREFIX} the project's HQ session (\`@vdx_by\` hq), not by the user.`,
      );
      expect(readWith([byHq, userLine('step 3')]).by).toBe('hq');
      expect(readWith([byHq, userLine('step 3'), startedOn('lft'), userLine('mine now')]).by).toBe(null);
      expect(readWith([startedOn('lft'), userLine('hi')]).by).toBe(null);
    });

    it("a program's run through the SDK is automated; one typed at a terminal is not", () => {
      expect(readWith([userLine('Review this change for security vulnerabilities.', 'sdk-py')]).automated).toBe(true);
      expect(readWith([userLine('go', 'sdk-cli')]).automated).toBe(true);
      expect(readWith([startedOn('lft'), userLine('hi')]).automated).toBe(false);
    });

    it('nothing is a wrap unless the profile names it', () => {
      expect(readWith([startedOn('lft'), userLine('work'), skillLine('vdm:wrap')], []).finished).toBe(false);
    });

    it("a compaction's summary is not a prompt: a wrapped conversation compacted after stays finished", () => {
      const c = readWith([
        startedOn('lft'),
        userLine('work'),
        skillLine('vdm:wrap'),
        compactLine('This session is being continued from a previous conversation.'),
      ]);
      expect([c.typed, c.finished]).toEqual([1, true]);
    });
  });
});

describe('findInConversations: a phrase from a screen finds its conversation (vdx-ai-predictable P5)', () => {
  let home: string;
  const root = '/Users/x/AI Projects/proj';
  const config = () => path.join(home, '.claude');
  const find = (phrase: string) => findInConversations({ env: {}, home, projectRoot: root, phrase });
  beforeEach(() => {
    home = tmpDir('vdx-find-home-');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('case, punctuation, markdown and the line breaks of a screen do not count', () => {
    writeConversation(
      config(),
      root,
      ID.a,
      [
        startedOn('lft'),
        userLine('go'),
        replyLine('**Список для ответа** space-hq готов. У space-hq 17 незаявленных.'),
      ],
      30,
    );
    for (const phrase of ['17 незаявленных', 'список для\n  ответа SPACE-HQ', 'ответа space hq готов'])
      expect(
        find(phrase)?.map((f) => f.id),
        phrase,
      ).toEqual([ID.a]);
    expect(find('17 заявленных')).toEqual([]);
    const [f] = find('17 незаявленных')!;
    expect(f).toMatchObject({ who: 'agent', hits: 1 });
    expect(f!.around).toBe('**Список для ответа** space-hq готов. У space-hq 17 незаявленных.');
  });

  it('only what was said: not a hook, a tool result, a tagged text or a compaction summary', () => {
    writeConversation(
      config(),
      root,
      ID.a,
      [
        hookLine('the hook says needle here'),
        userLine('hi'),
        toolResultLine('a file with needle in it'),
        bashLine('grep needle'),
        userLine('<channel source="echelon">needle</channel>'),
        compactLine('Summary: we looked for the needle'),
      ],
      30,
    );
    writeConversation(config(), root, ID.b, [userLine('where is the needle?'), replyLine('No needle.')], 10);
    const found = find('needle')!;
    expect(found.map((f) => [f.id, f.hits, f.who])).toEqual([[ID.b, 2, 'agent']]);
  });

  it('the newest first; the text around the last match, cut to a line', () => {
    const long = 'word '.repeat(40) + 'the needle ' + 'tail '.repeat(40);
    writeConversation(config(), root, ID.a, [userLine('a needle, early'), replyLine(long)], 60);
    writeConversation(config(), root, ID.b, [userLine('the needle, later')], 5);
    const found = find('Needle')!;
    expect(found.map((f) => f.id)).toEqual([ID.b, ID.a]);
    expect(found[0]).toMatchObject({ who: 'you', around: 'the needle, later' });
    const around = found[1]!.around;
    expect(around).toMatch(/^….*the needle.*…$/);
    expect(around.length).toBeLessThanOrEqual(80);
  });

  it("the agent's updates Claude Code shows on the screen; thinking it does not show — not", () => {
    writeConversation(config(), root, ID.a, [userLine('go'), thinkingLine('Checking the crystal against npm')], 30);
    writeConversation(config(), root, ID.b, [userLine('go'), thinkingLine('Checking the crystal quietly', false)], 10);
    expect(find('checking the crystal')!.map((f) => [f.id, f.who])).toEqual([[ID.a, 'agent']]);
  });

  it('a phrase with no letters or digits is no search', () => {
    expect(find(' … ')).toBeNull();
  });
});

describe('listConversations and the newest of each machine', () => {
  let home: string;
  const root = '/Users/x/AI Projects/proj';
  beforeEach(() => {
    home = tmpDir('vdx-conv-home-');
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it("lists the project's conversations newest first, without Syncthing's conflict copies", () => {
    const config = path.join(home, '.claude');
    writeConversation(config, root, ID.a, [startedOn('lft'), userLine('a')], 30);
    writeConversation(config, root, ID.b, [startedOn('m3'), userLine('b')], 5);
    writeConversation(config, root, ID.c, [userLine('c')], 60);
    fs.copyFileSync(
      path.join(config, 'projects', projectDirName(root), `${ID.b}.jsonl`),
      path.join(config, 'projects', projectDirName(root), `${ID.b}.sync-conflict-20261004-161533-N223K43.jsonl`),
    );
    const list = listConversations({ env: {}, home, projectRoot: root });
    expect(list.map((c) => [c.id, c.machine])).toEqual([
      [ID.b, 'm3'],
      [ID.a, 'lft'],
      [ID.c, null],
    ]);
  });

  it('keeps the newest of each machine, an unknown machine counted as one', () => {
    const config = path.join(home, '.claude');
    writeConversation(config, root, ID.a, [startedOn('lft'), userLine('a')], 30);
    writeConversation(config, root, ID.b, [startedOn('LFT'), userLine('b')], 5);
    writeConversation(config, root, ID.c, [startedOn('m3'), userLine('c')], 10);
    writeConversation(config, root, ID.d, [userLine('d')], 1);
    const latest = latestPerMachine(listConversations({ env: {}, home, projectRoot: root }), (c) =>
      machineOf(c, 'lft'),
    );
    expect(latest.map((c) => c.id)).toEqual([ID.d, ID.b, ID.c]);
    // ID.d: from before vdx named the machine, never typed in here.
    expect(latest.map((c) => machineOf(c, 'lft'))).toEqual([null, 'LFT', 'm3']);
  });

  it("a conversation without the machine's line is this machine's when it was typed in here (history.jsonl)", () => {
    const config = path.join(home, '.claude');
    writeConversation(config, root, ID.a, [userLine('a')], 30);
    writeConversation(config, root, ID.b, [userLine('b')], 5);
    writeConversation(config, root, ID.c, [startedOn('m3'), userLine('c')], 1);
    writeHistory(config, root, [ID.a, ID.c]);
    const list = listConversations({ env: {}, home, projectRoot: root });
    expect(list.map((c) => [c.id, c.typedHere])).toEqual([
      [ID.c, true],
      [ID.b, false],
      [ID.a, true],
    ]);
    // The line of the last start wins over a prompt typed here earlier.
    expect(list.map((c) => machineOf(c, 'lft'))).toEqual(['m3', null, 'lft']);
    expect(latestPerMachine(list, (c) => machineOf(c, 'lft')).map((c) => c.id)).toEqual([ID.c, ID.b, ID.a]);
  });

  it('finds nothing for a project Claude Code never ran in', () => {
    expect(listConversations({ env: {}, home, projectRoot: root })).toEqual([]);
  });
});

// `vdx ai --list` read every transcript whole each time: 1.4 GB, 11 s (vdx-ai-predictable DL #41).
describe('a transcript is read from where the last reading stopped', () => {
  let home: string;
  let root: string;
  let file: string;
  const other = '99999999-9999-4999-8999-999999999999';
  const filler = (n: number) => Array.from({ length: n }, (_, i) => replyLine(`reply ${i} ${'x'.repeat(200)}`));
  const list = (wrapSkills: string[] = [], limit?: number) =>
    listConversations({ env: {}, home, projectRoot: root, wrapSkills, ...(limit ? { limit } : {}) });
  const one = (wrapSkills: string[] = []) => list(wrapSkills)[0]!;
  const cache = () => path.join(transcriptCache(home), projectDirName(root));
  /** Bytes changed in place, the length kept: what no reading but a whole one can see. */
  const alter = (from: string, to: string, when?: Date) => {
    expect(Buffer.byteLength(from)).toBe(Buffer.byteLength(to));
    const { mtime } = fs.statSync(file);
    fs.writeFileSync(file, fs.readFileSync(file, 'utf8').replace(from, to));
    fs.utimesSync(file, when ?? mtime, when ?? mtime);
  };
  beforeEach(() => {
    home = tmpDir('vdx-read-on-');
    root = path.join(home, 'proj');
    file = writeConversation(
      path.join(home, '.claude'),
      root,
      ID.a,
      [startedOn('mac'), userLine('first'), ...filler(60), titleLine('Title one'), ...filler(60)],
      5,
    );
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('unchanged — not read again; its length or time changed — it is', () => {
    expect(one().title).toBe('Title one');
    alter('Title one', 'Title two');
    expect(one().title).toBe('Title one');
    alter('Title two', 'Title six', new Date());
    expect(one().title).toBe('Title six');
  });

  it('grown — only what was written since is read, a line cut in two among it', () => {
    expect(one()).toMatchObject({ typed: 1, lastBy: 'session' });
    alter('Title one', 'Title two');
    const next = userLine('привет, second');
    const half = Buffer.from(next).subarray(0, Buffer.byteLength(next.slice(0, next.indexOf('ивет'))) + 1);
    fs.appendFileSync(file, half);
    expect(one()).toMatchObject({ typed: 1, title: 'Title one' });
    fs.appendFileSync(file, Buffer.concat([Buffer.from(next).subarray(half.length), Buffer.from('\n')]));
    expect(one()).toMatchObject({ typed: 2, title: 'Title one', lastBy: 'person' });
    // The last line without its line break counts, and counts once when the break comes.
    fs.appendFileSync(file, userLine('third'));
    expect(one().typed).toBe(3);
    fs.appendFileSync(file, '\n');
    expect(one().typed).toBe(3);
  });

  it('another text under the same name — shorter, or longer with another beginning or end — is read whole', () => {
    expect(one().title).toBe('Title one');
    fs.writeFileSync(file, [startedOn('mac'), userLine('a'), titleLine('Short')].join('\n') + '\n');
    expect(one()).toMatchObject({ title: 'Short', typed: 1 });
    fs.writeFileSync(file, [startedOn('mac2'), userLine('b'), titleLine('Longer now')].join('\n') + '\n');
    expect(one()).toMatchObject({ title: 'Longer now', typed: 1, machine: 'mac2' });
  });

  it('the profile names another closing skill — the kept reading answers for it too', () => {
    fs.appendFileSync(file, commandLine('my:close') + '\n');
    fs.utimesSync(file, new Date(), new Date());
    expect(one().finished).toBe(false);
    alter('Title one', 'Title two');
    expect(one(['my:close'])).toMatchObject({ finished: true, title: 'Title one' });
    expect(one(['vdm:wrap']).finished).toBe(false);
  });

  it('what is kept is broken, of another vdx, or cannot be kept — read whole, the same answer', () => {
    expect(one().title).toBe('Title one');
    const kept = path.join(cache(), `${ID.a}.json`);
    expect(fs.statSync(kept).mode & 0o777).toBe(0o600);
    fs.writeFileSync(kept, '{"reader":');
    expect(one().title).toBe('Title one');
    alter('Title one', 'Title two');
    fs.writeFileSync(kept, JSON.stringify({ ...JSON.parse(fs.readFileSync(kept, 'utf8')), reader: 'older' }));
    expect(one().title).toBe('Title two');
    fs.rmSync(path.join(home, '.cache'), { recursive: true });
    fs.writeFileSync(path.join(home, '.cache'), 'not a folder');
    expect(one().title).toBe('Title two');
  });

  it('a transcript that is gone leaves nothing kept once the whole list is read', () => {
    writeConversation(path.join(home, '.claude'), root, other, [userLine('x')], 1);
    list();
    fs.rmSync(file);
    list();
    expect(fs.readdirSync(cache()).sort()).toEqual([`${other}.json`, `${ID.a}.json`]);
    list([], Infinity);
    expect(fs.readdirSync(cache())).toEqual([`${other}.json`]);
  });

  it.skipIf(process.getuid?.() === 0)('one that refuses to be read is named, one that went away is not', () => {
    writeConversation(path.join(home, '.claude'), root, other, [userLine('x')], 1);
    fs.chmodSync(file, 0);
    const unread: string[][] = [];
    const seen = listConversations({
      env: {},
      home,
      projectRoot: root,
      unread: (id, why) => unread.push([id, why]),
    });
    expect(seen.map((c) => c.id)).toEqual([other]);
    expect(unread).toEqual([[ID.a, 'EACCES']]);
    readConversation(path.join(home, 'gone.jsonl'), new Date(), [], { home, unread: (w) => unread.push([w]) });
    expect(unread).toHaveLength(1);
  });
});

describe('left after a look: /clear long after the last word (vdx-ai-predictable Sidetrack #18)', () => {
  let home: string;
  beforeEach(() => (home = tmpDir('vdx-history-')));
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  // The lines as Claude Code writes them (m3, 2026-11-13): b9f7c508 got '!sh …' on 11-09 and '/clear' on 11-13.
  const line = (id: string, display: string, timestamp: number) =>
    JSON.stringify({ display, pastedContents: {}, timestamp, project: '/p', sessionId: id });
  const write = (lines: string[]) => {
    fs.mkdirSync(path.join(home, '.claude'), { recursive: true });
    fs.writeFileSync(path.join(home, '.claude', 'history.jsonl'), lines.join('\n') + '\n');
  };
  const day = LOOK_GAP_MS;

  it('the last /clear and the last of anything else, per conversation; other ids and old lines without an id left out', () => {
    write([
      JSON.stringify({ display: '/model ', pastedContents: {}, timestamp: 5, project: '/p' }),
      line(ID.a, '!sh /x.sh', 1_000),
      line(ID.a, 'Ну поставь 8:00', 2_000),
      line(ID.a, '/clear', 2_000 + 5 * day),
      line(ID.b, '/clear ', 10),
      line(ID.b, 'go on', 20),
      line(ID.c, 'not asked', 30),
    ]);
    const m = historyMarks({}, home, new Set([ID.a, ID.b]));
    expect([...m]).toEqual([
      [ID.a, { typed: 2_000, cleared: 2_000 + 5 * day }],
      [ID.b, { typed: 20, cleared: 10 }],
    ]);
    expect(isLeftAfterLook(m.get(ID.a))).toBe(true);
    // Typed after the /clear: back at work in it.
    expect(isLeftAfterLook(m.get(ID.b))).toBe(false);
  });

  it('a /clear right after work is not a look — the wrap guards that; nothing typed anywhere is not judged', () => {
    expect(isLeftAfterLook({ typed: 1_000, cleared: 1_000 + day - 1 })).toBe(false);
    expect(isLeftAfterLook({ typed: 1_000, cleared: 1_000 + day + 1 })).toBe(true);
    expect(isLeftAfterLook({ typed: 0, cleared: 5 * day })).toBe(false);
    expect(isLeftAfterLook(undefined)).toBe(false);
  });

  it("another machine's marks join this one's: the latest of each decides", () => {
    const here = new Map([[ID.a, { typed: 1_000, cleared: 1_000 + 3 * day }]]);
    // Typed there after the /clear here: not left.
    joinMarks(here, [[ID.a, { typed: 2_000 + 3 * day, cleared: 0 }]]);
    expect(here.get(ID.a)).toEqual({ typed: 2_000 + 3 * day, cleared: 1_000 + 3 * day });
    expect(isLeftAfterLook(here.get(ID.a))).toBe(false);
    joinMarks(here, [[ID.b, { typed: 10, cleared: 10 + 2 * day }]]);
    expect(isLeftAfterLook(here.get(ID.b))).toBe(true);
  });

  it('no history.jsonl: nothing', () => {
    expect(historyMarks({}, home, new Set([ID.a])).size).toBe(0);
  });
});

// echelon's sheet of the HQs, «Начато, не доведено» (letter list-owner-last-turn): when the person last said
// something, and who spoke last (vdx-ai-predictable Sidetrack #26).
describe("readConversation: the person's last turn and who spoke last", () => {
  let config: string;
  let root: string;
  beforeEach(() => {
    config = tmpDir('vdx-turns-cc-');
    root = tmpDir('vdx-turns-root-');
  });
  afterEach(() => {
    fs.rmSync(config, { recursive: true, force: true });
    fs.rmSync(root, { recursive: true, force: true });
  });
  const read = (lines: string[]) => readConversation(writeConversation(config, root, ID.a, lines, 1), new Date())!;
  const t1 = '2026-11-27T10:00:00.000Z';
  const t2 = '2026-11-27T11:00:00.000Z';

  it("the person's turn, the session's answer after it; a background task's news is not the person's", () => {
    const c = read([
      startedOn('m3'),
      turnLine('go', t1),
      replyLine('done'),
      turnLine('<task-notification>', t2, 'task_notification'),
    ]);
    expect(c.personAt?.toISOString()).toBe(t1);
    expect(c.lastBy).toBe('session');
    // Typed last, with nothing after it: the person's word is the last.
    const typed = read([startedOn('m3'), turnLine('go', t1), replyLine('done'), queuedLine('and this', t2)]);
    expect(typed.personAt?.toISOString()).toBe(t2);
    expect(typed.lastBy).toBe('person');
  });

  it("a start an agent made: its opening prompt is not the person's; their own word after it is", () => {
    const byHq = hookLine(
      `${machineLine('m3')}; …\n${STARTED_BY_LINE_PREFIX} the project's HQ session (\`@vdx_by\` hq), not by the user.`,
    );
    const c = read([byHq, turnLine('Задача от HQ-сессии: шаг 5', t1), replyLine('сделано')]);
    expect(c.by).toBe('hq');
    expect(c.personAt).toBeNull();
    expect(c.lastBy).toBe('session');
    const joined = read([byHq, turnLine('Задача от HQ-сессии', t1), replyLine('сделано'), turnLine('а ещё вот', t2)]);
    expect(joined.personAt?.toISOString()).toBe(t2);
    expect(joined.lastBy).toBe('person');
  });

  // echelon `vdx-by-line-in-resume-stdout`: `92a14df1`, restarted by an agent — its brief, typed 16 s after the resume,
  // went as the person's last word.
  it("a resume an agent made, its line only in the hook's stdout: the brief typed after it is not the person's", () => {
    const byAgent = `${machineLine('lft')}; …\n${STARTED_BY_LINE_PREFIX} an agent (\`@vdx_by\` agent), not by the user.`;
    const lines = [
      startedOn('lft'),
      turnLine('go', t1),
      replyLine('done'),
      resumeHookLine(byAgent),
      turnLine('Бриф после перезапуска', t2),
    ];
    const c = read(lines);
    expect(c.by).toBe('agent');
    expect(c.personAt?.toISOString()).toBe(t1);
    expect(c.lastBy).toBe('session');
    // The resume of the person's own start says nothing of an agent: their word after it is theirs.
    const own = read([...lines.slice(0, 3), resumeHookLine(machineLine('lft')), turnLine('и ещё', t2)]);
    expect(own.by).toBeNull();
    expect(own.personAt?.toISOString()).toBe(t2);
    // A hook's plain text in stdout reads the same.
    const plain = read([...lines.slice(0, 3), resumeHookLine(byAgent, false), turnLine('Бриф', t2)]);
    expect(plain.by).toBe('agent');
  });

  it("a compaction's summary is not the person's; a transcript from before the marks — its last typed prompt", () => {
    const c = read([startedOn('m3'), turnLine('go', t1), replyLine('ok'), compactLine('Summary of the conversation')]);
    expect(c.personAt?.toISOString()).toBe(t1);
    const old = read([
      startedOn('m3'),
      JSON.stringify({ type: 'user', timestamp: t1, message: { role: 'user', content: 'old style' } }),
      replyLine('ok'),
    ]);
    expect(old.personAt?.toISOString()).toBe(t1);
    expect(old.lastBy).toBe('session');
  });
});

describe('copyAhead: which of two copies of a transcript is the newer (vdx-ai-list-owner-findings DL #8)', () => {
  const at = 1_800_000_000_000;
  it('the longer copy is ahead; of two the same length, the one written later than the 2 s a sync takes', () => {
    expect(copyAhead({ mtime: at, size: 2000 }, { mtime: at, size: 1000 })).toBe(true);
    expect(copyAhead({ mtime: at + 3000, size: 1000 }, { mtime: at, size: 1000 })).toBe(true);
    expect(copyAhead({ mtime: at + 1500, size: 1000 }, { mtime: at, size: 1000 })).toBe(false);
    expect(copyAhead({ mtime: at, size: 1000 }, { mtime: at, size: 1000 })).toBe(false);
    // No copy here: any there is ahead.
    expect(copyAhead({ mtime: at, size: 1 }, null)).toBe(true);
  });

  it('never ahead both ways: a later but shorter copy is behind the longer one', () => {
    const later = { mtime: at + 60_000, size: 1000 };
    const longer = { mtime: at, size: 2000 };
    expect(copyAhead(later, longer)).toBe(false);
    expect(copyAhead(longer, later)).toBe(true);
  });
});

describe('liveConversationId', () => {
  let home: string;
  beforeEach(() => {
    home = tmpDir('vdx-conv-live-');
    fs.mkdirSync(path.join(home, '.claude', 'sessions'), { recursive: true });
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('reads the conversation a running process is in from its session file — /clear moves it', () => {
    fs.writeFileSync(
      path.join(home, '.claude', 'sessions', '4242.json'),
      JSON.stringify({ pid: 4242, sessionId: ID.c }),
    );
    expect(liveConversationId({}, home, 4242)).toBe(ID.c);
    expect(liveConversationId({}, home, 4243)).toBeNull();
  });
});

describe('describeAge', () => {
  const now = new Date(2026, 9, 6, 18, 30);
  it('minutes, then today / yesterday with the time, then the date', () => {
    expect(describeAge(new Date(2026, 9, 6, 18, 27), now)).toBe('3 min ago');
    expect(describeAge(new Date(2026, 9, 6, 9, 5), now)).toBe('today 09:05');
    expect(describeAge(new Date(2026, 9, 5, 0, 5), now)).toBe('yesterday 00:05');
    expect(describeAge(new Date(2026, 8, 30, 14, 5), now)).toBe('2026-09-30 14:05');
  });
});

describe('sessions running right now', () => {
  let home: string;
  const sessions = () => path.join(home, '.claude', 'sessions');
  beforeEach(() => {
    home = tmpDir('vdx-conv-sessions-');
    fs.mkdirSync(sessions(), { recursive: true });
    const file = (pid: number, id: string, extra: object = {}) =>
      fs.writeFileSync(path.join(sessions(), `${pid}.json`), JSON.stringify({ pid, sessionId: id, ...extra }, null, 2));
    file(process.pid, ID.a, { tmux: 'proj@lft:@3.%3', status: 'waiting', cwd: '/Users/vdm/AI Projects/proj' });
    file(999_999_9, ID.b); // its process is gone: Claude leaves the file after a crash or a reboot
    fs.writeFileSync(
      path.join(sessions(), `${process.pid}.sync-conflict-20260514-163124-INHMB34.json`),
      '{"pid":1,"sessionId":"' + ID.c + '"}',
    );
  });
  afterEach(() => fs.rmSync(home, { recursive: true, force: true }));

  it('this machine: the session files of processes alive, not a dead pid or a conflict copy', () => {
    expect(liveSessionsHere({}, home)).toEqual([
      {
        pid: process.pid,
        conversation: ID.a,
        tmux: 'proj@lft:@3.%3',
        status: 'waiting',
        cwd: '/Users/vdm/AI Projects/proj',
      },
    ]);
  });

  it('another machine: the script prints its home, then the same, one per line, under sh', () => {
    const res = spawnSync('/bin/sh', ['-c', LIVE_SESSIONS_SCRIPT], {
      encoding: 'utf8',
      env: { HOME: home, PATH: '/usr/bin:/bin' },
    });
    expect(res.status).toBe(0);
    expect(res.stdout.trim().split('\n')).toHaveLength(2);
    expect(parseMachineReport(res.stdout)).toEqual({ home, sessions: liveSessionsHere({}, home) });
  });

  it('…and only its home, exit 0, where Claude Code never ran', () => {
    const none = path.join(home, 'none');
    const res = spawnSync('/bin/sh', ['-c', LIVE_SESSIONS_SCRIPT], {
      encoding: 'utf8',
      env: { HOME: none, PATH: '/usr/bin:/bin' },
    });
    expect(res.status).toBe(0);
    expect(parseMachineReport(res.stdout)).toEqual({ home: none, sessions: [] });
  });
});

describe('runsInProject: a session of another machine, by the directory it runs in', () => {
  const at = (cwd: string | null): LiveSession => ({ pid: 1, conversation: ID.a, tmux: null, status: null, cwd });
  const root = '/Users/vdm/AI Projects/proj';

  it('compares the two machines from their homes', () => {
    expect(runsInProject(at('/Users/vdm/AI Projects/proj'), '/Users/vdm', root, '/Users/vdm')).toBe(true);
    expect(runsInProject(at('/home/dm/AI Projects/proj'), '/home/dm', root, '/Users/vdm')).toBe(true);
    expect(runsInProject(at('/home/dm/AI Projects/proj/cli'), '/home/dm', root, '/Users/vdm')).toBe(true);
  });

  it('not a sibling whose name starts the same, not another place under that home', () => {
    expect(runsInProject(at('/home/dm/AI Projects/proj2'), '/home/dm', root, '/Users/vdm')).toBe(false);
    expect(runsInProject(at('/home/dm/old/AI Projects/proj'), '/home/dm', root, '/Users/vdm')).toBe(false);
  });

  it('outside the homes, or with the other home unknown — the paths as they are', () => {
    expect(runsInProject(at('/srv/proj'), '/home/dm', '/srv/proj', '/Users/vdm')).toBe(true);
    expect(runsInProject(at('/Users/vdm/AI Projects/proj'), null, root, '/Users/vdm')).toBe(true);
    expect(runsInProject(at('/home/dm/AI Projects/proj'), null, root, '/Users/vdm')).toBe(false);
    expect(runsInProject(at(null), '/Users/vdm', root, '/Users/vdm')).toBe(false);
  });
});
