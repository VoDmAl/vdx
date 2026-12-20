import { afterEach, beforeEach, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import { settle } from '../../src/settle.ts';
import { bin, deps, here, logs, m3, projDir, setUp, tearDown } from './two-machines.ts';

beforeEach(setUp);
afterEach(tearDown);

// vdx take on lft, 2026-12-20: the paths waited 18 minutes behind a scan of the whole shelf, and the files on their way
// to m3 were given no time at all — exit 4, a moment before they were there.
it('a scan longer than the limit leaves the wait its whole time', () => {
  fs.writeFileSync(path.join(bin(m3), 'settle.json'), JSON.stringify({ lag: 3 }));
  const d = deps();
  let clock = 0;
  const done = settle(
    [
      {
        path: projDir(here),
        machines: [
          { label: 'here', host: null },
          { label: 'm3', host: 'm3' },
        ],
      },
    ],
    'proj',
    {
      home: here,
      run: (m, script) => {
        if (script.includes('/rest/db/scan')) clock += 18 * 60_000;
        return m.host ? d.ssh([m.host, script]) : d.sh(script);
      },
      log: d.log,
      sleep: (ms) => (clock += ms),
      now: () => clock,
    },
  );
  expect(done, logs.join('\n')).toEqual({ ok: true, waited: true });
  expect(logs.join('\n')).toContain('m3 has not yet what here announced; waiting');
});
