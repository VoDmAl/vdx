/**
 * The set bundled in the CLI, the baseline `vdx init` writes, and the mirrors in
 * docs/specs/ move together: one tag of vdx-rubric-vodmal (CLAUDE.md, «Внешний
 * репо»). Each new tag was carried into these places by hand.
 */
import { describe, expect, it } from 'vitest';
import * as fs from 'node:fs';
import * as path from 'node:path';
import YAML from 'js-yaml';
import { BUNDLED_RUBRIC_PATH } from '../../src/defaults.ts';
import { DEFAULT_BASELINE } from '../../src/init.ts';
import { loadRubric } from '../../src/rubric.ts';

const repo = path.resolve(path.dirname(BUNDLED_RUBRIC_PATH), '..', '..');
const specs = path.join(repo, 'docs', 'specs');

describe('the bundled set', () => {
  const bundled = loadRubric(BUNDLED_RUBRIC_PATH);

  it('vdx init writes the baseline of the set the CLI scores with', () => {
    expect(DEFAULT_BASELINE).toBe(`github.com/VoDmAl/vdx-rubric-vodmal@v${bundled.metadata.version}`);
  });

  it('the rubric mirror in docs/specs is the bundled set, byte for byte', () => {
    expect(fs.readFileSync(path.join(specs, 'vdx-rubric.example.yaml'), 'utf8')).toBe(
      fs.readFileSync(BUNDLED_RUBRIC_PATH, 'utf8'),
    );
  });

  it('the profile mirror carries the same tag: one tag versions both documents', () => {
    const env = YAML.load(fs.readFileSync(path.join(specs, 'vdx-environment.example.yaml'), 'utf8')) as {
      metadata: { version: string };
    };
    expect(env.metadata.version).toBe(bundled.metadata.version);
  });

  it('knows the classes vdx init --kind takes, content among them (set v1.23.0)', () => {
    expect(Object.keys(bundled.kinds ?? {})).toEqual(expect.arrayContaining(['site', 'sandbox', 'content']));
  });
});
