import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/inspect-theme-hook.mjs', import.meta.url));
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

describe('inspect-theme-hook CLI', () => {
  it('prints help text and exits 0 with --help', () => {
    const res = runScript(['--help'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    assert.ok((res.stdout + res.stderr).trim().length > 0);
  });

  it('resolves token id color.action from the skill directory', () => {
    const res = runScript(['color.action', '--json'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.query, 'color.action');
    assert.equal(data.found, true);
    assert.equal(data.tokenId, 'color.action');
    assert.equal(data.cssProperty, '--en-color-action');
    assert.ok(data.kind);
    assert.ok(data.sources);
  });

  it('resolves CSS custom property --en-canvas-background from an arbitrary cwd with --root', () => {
    const res = runScript(['--en-canvas-background', '--root', REPO_ROOT, '--json'], tmpdir());
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.query, '--en-canvas-background');
    assert.equal(data.found, true);
    assert.equal(data.cssProperty, '--en-canvas-background');
    assert.ok(data.sources);
  });

  it('reports css-authoring management for packages/styles/src/css/surface.css', () => {
    const res = runScript(['--css-file', 'packages/styles/src/css/surface.css', '--json'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(typeof data.cssAuthoring, 'object');
    assert.ok(data.cssAuthoring !== null);
    assert.equal(data.cssAuthoring.managedByCssAuthoring, true);
  });

  it('exits non-zero for an unknown theme hook', () => {
    const res = runScript(['--en-does-not-exist-xyz', '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when called with no arguments', () => {
    const res = runScript([], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when --css-file points to a missing file', () => {
    const res = runScript(['--css-file', 'packages/styles/src/css/missing-file.css', '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when --root points to an empty directory', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'en-reve-theme-empty-'));
    try {
      const res = runScript(['color.action', '--root', emptyDir, '--json'], SKILL_DIR);
      assert.notEqual(res.status, 0);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
