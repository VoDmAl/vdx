import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

/**
 * A run of the tests has a temporary folder of its own, and fails when a test left a `vdx-*` folder in it: 956 of
 * them had gathered in $TMPDIR of m3 by 2026-12-23. The folder itself goes with the run.
 */
export default function setup(): () => void {
  const before = process.env['TMPDIR'];
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vdx-run-'));
  process.env['TMPDIR'] = dir;
  return () => {
    const left = fs.readdirSync(dir).filter((name) => name.startsWith('vdx-'));
    fs.rmSync(dir, { recursive: true, force: true });
    if (before === undefined) delete process.env['TMPDIR'];
    else process.env['TMPDIR'] = before;
    if (left.length === 0) return;
    process.exitCode = 1; // vitest prints what a teardown throws and exits 0
    throw new Error(
      `tests left ${left.length} temporary folders — make them with tmpDir (tests/unit/tmp.ts): ${left.join(', ')}`,
    );
  };
}
