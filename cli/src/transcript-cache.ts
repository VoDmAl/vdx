import { createHash } from 'node:crypto';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { fileURLToPath } from 'node:url';
import { at } from './narrow.ts';

/**
 * Reading a transcript from where the last reading stopped (vdx-ai-predictable DL #41). A list of a project reads
 * every one of them — 1.4 GB in one project, 7 s — and between two lists only those of the running agents change.
 *
 * What a reader makes of a transcript is a state folded over its lines. A transcript only grows, so the state is kept
 * beside the length it was taken at, and the next reading folds the lines written since. It is kept per machine, in
 * `~/.cache/vdx/transcripts/<folder>/<id>.json`: deleting that costs one full reading and nothing else.
 *
 * A kept state is used only when nothing speaks against it: the same reader (its source), the same length and time, or
 * a longer file that still has the same bytes at its start and before the place the reading stopped. Anything else — a
 * shorter file, another copy brought by a sync — is read from its first line.
 */
interface Kept<S> {
  /** The source of the code that made the state: another one's state means something else. */
  reader: string;
  size: number;
  mtime: number;
  /** Up to where the state goes: the end of the last whole line. */
  offset: number;
  /** The bytes around that place, as a hash. */
  guard: string;
  state: S;
}

export interface TranscriptReader<S> {
  /** `readerId` of the modules the state depends on; null — do not keep. */
  id: string | null;
  start: () => S;
  /** One line, a character per byte (latin1): a filter over it is several times cheaper; `utf8` gives its text. */
  line: (state: S, line: string) => void;
}

const CHUNK = 1 << 24;
const GUARD = 4096;

export const utf8 = (line: string): string => Buffer.from(line, 'latin1').toString('utf8');

/** The hash of the modules' own source: a kept state never outlives a change of the code that reads. */
export function readerId(...modules: string[]): string | null {
  try {
    const hash = createHash('sha256');
    for (const m of [import.meta.url, ...modules]) hash.update(fs.readFileSync(fileURLToPath(m)));
    return hash.digest('hex').slice(0, 16);
  } catch {
    return null;
  }
}

export const transcriptCache = (home: string): string => path.join(home, '.cache', 'vdx', 'transcripts');

const keptFile = (cache: string, file: string): string =>
  path.join(cache, path.basename(path.dirname(file)), `${path.basename(file, '.jsonl')}.json`);

function guardOf(fd: number, offset: number): string {
  const head = Buffer.alloc(Math.min(GUARD, offset));
  const tail = Buffer.alloc(head.length);
  fs.readSync(fd, head, 0, head.length, 0);
  fs.readSync(fd, tail, 0, tail.length, offset - tail.length);
  return createHash('sha256').update(head).update(tail).digest('hex').slice(0, 32);
}

function recall<S>(file: string, reader: string): Kept<S> | null {
  try {
    const kept = JSON.parse(fs.readFileSync(file, 'utf8')) as Kept<S>;
    return kept.reader === reader ? kept : null;
  } catch {
    return null;
  }
}

/** Kept for the next reading; a disk that takes nothing costs that one its time. */
function keep(file: string, kept: Kept<unknown>): void {
  const draft = `${file}.${process.pid}.tmp`;
  try {
    fs.mkdirSync(path.dirname(file), { recursive: true, mode: 0o700 });
    fs.writeFileSync(draft, JSON.stringify(kept), { mode: 0o600 });
    fs.renameSync(draft, file);
  } catch {
    try {
      fs.rmSync(draft, { force: true });
    } catch {
      // `~/.cache` is no folder: no draft either
    }
  }
}

/**
 * Folds the whole lines of `fd` from `from` up to `to`; returns where they end and what stands after them — a line still
 * being written, or the last one with no line break. Null — the file ended before `to`: it was cut under the reading.
 */
function foldLines(
  fd: number,
  from: number,
  to: number,
  line: (l: string) => void,
): { offset: number; rest: string } | null {
  let rest: Buffer = Buffer.alloc(0);
  let pos = from;
  while (pos < to) {
    const chunk = Buffer.allocUnsafe(rest.length + Math.min(CHUNK, to - pos));
    rest.copy(chunk);
    const n = fs.readSync(fd, chunk, rest.length, chunk.length - rest.length, pos);
    if (n === 0) return null;
    pos += n;
    const read = chunk.subarray(0, rest.length + n);
    const end = read.lastIndexOf(10);
    if (end >= 0) for (const l of read.toString('latin1', 0, end).split('\n')) line(l);
    rest = read.subarray(end + 1);
  }
  return { offset: pos - rest.length, rest: rest.toString('latin1') };
}

/** The state of the transcript `file`, read from where `cache` has it, or whole; throws when it cannot be read. */
export function readTranscript<S>(file: string, reader: TranscriptReader<S>, cache: string | null): S {
  const fd = fs.openSync(file, 'r');
  try {
    const { size, mtimeMs: mtime } = fs.fstatSync(fd);
    const place = cache !== null && reader.id !== null ? keptFile(cache, file) : null;
    const kept = place ? recall<S>(place, reader.id!) : null;
    const same = kept !== null && kept.size === size && kept.mtime === mtime;
    const goesOn = same || (kept !== null && size > kept.size && guardOf(fd, kept.offset) === kept.guard);
    const state = goesOn ? kept.state : reader.start();
    const read = foldLines(fd, goesOn ? kept.offset : 0, size, (l) => reader.line(state, l));
    if (read && place && !same) {
      const { offset } = read;
      keep(place, { reader: reader.id!, size, mtime, offset, guard: guardOf(fd, offset), state });
    }
    // After it is kept: the rest of this line may come by the next reading.
    if (read?.rest) reader.line(state, read.rest);
    return state;
  } finally {
    fs.closeSync(fd);
  }
}

/** Drop what is kept of transcripts that are gone: `files` — every transcript of its folders, none left out. */
export function dropGone(cache: string, files: readonly string[]): void {
  const there = new Set(files.map((f) => keptFile(cache, f)));
  for (const dir of new Set([...there].map((f) => path.dirname(f)))) {
    try {
      for (const name of fs.readdirSync(dir)) {
        const kept = path.join(dir, name);
        if (name.endsWith('.json') && !there.has(kept)) fs.rmSync(kept, { force: true });
      }
    } catch {
      // nothing kept there yet
    }
  }
}

/** Why a file could not be read, in a word; null — it is not there any more. */
export function whyUnread(e: unknown): string | null {
  const code = at(e, 'code');
  return code === 'ENOENT' ? null : typeof code === 'string' ? code : 'an error';
}
