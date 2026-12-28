import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/inspect-component.mjs', import.meta.url));
const SKILL_DIR = fileURLToPath(new URL('..', import.meta.url));
const REPO_ROOT = fileURLToPath(new URL('../../../', import.meta.url));

function runScript(args, cwd = REPO_ROOT) {
  return spawnSync(process.execPath, [SCRIPT_PATH, ...args], {
    cwd,
    encoding: 'utf8',
  });
}

function parseJsonOutput(res) {
  assert.ok(res.stdout.trim().length > 0, `Expected JSON on stdout, got stderr: ${res.stderr}`);
  return JSON.parse(res.stdout);
}

describe('inspect-component CLI', () => {
  it('prints help text and exits 0 with --help', () => {
    const res = runScript(['--help'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    assert.ok((res.stdout + res.stderr).trim().length > 0);
  });

  it('inspects en-button as JSON from the skill directory', () => {
    const res = runScript(['en-button', '--json'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.tagName, 'en-button');
    assert.equal(data.className, 'EnButton');
    assert.equal(typeof data.imports, 'object');
    assert.ok(data.imports !== null);
    assert.equal(typeof data.imports.class, 'string');
    assert.equal(typeof data.imports.define, 'string');
    assert.equal(typeof data.imports.definition, 'string');
    assert.ok(data.imports.define.includes('define/button.js'), `Unexpected define import: ${data.imports.define}`);
    assert.ok(Array.isArray(data.attributes));
    assert.ok(Array.isArray(data.properties));
    assert.ok(Array.isArray(data.events));
    assert.ok(Array.isArray(data.slots));
    assert.ok(Array.isArray(data.cssParts));
    assert.ok(Array.isArray(data.cssProperties));
  });

  it('inspects en-button-group as JSON from an arbitrary working directory with --root', () => {
    const res = runScript(['en-button-group', '--root', REPO_ROOT, '--json'], tmpdir());
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.tagName, 'en-button-group');
    assert.equal(data.className, 'EnButtonGroup');
    assert.ok(data.imports.define.includes('define/button-group.js'));
    assert.ok(Array.isArray(data.attributes));
    assert.ok(Array.isArray(data.properties));
    assert.ok(Array.isArray(data.events));
    assert.ok(Array.isArray(data.slots));
    assert.ok(Array.isArray(data.cssParts));
    assert.ok(Array.isArray(data.cssProperties));
  });

  it('exits non-zero for an unknown tag', () => {
    const res = runScript(['en-nonexistent-xyz', '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero for an invalid tag format without en- prefix', () => {
    const res = runScript(['button', '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when no tag argument is provided', () => {
    const res = runScript([], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when --root points to a directory missing element artifacts', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'en-reve-consume-missing-'));
    try {
      const res = runScript(['en-button', '--root', emptyDir, '--json'], SKILL_DIR);
      assert.notEqual(res.status, 0);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
