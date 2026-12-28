import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/audit-a11y-surface.mjs', import.meta.url));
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

describe('audit-a11y-surface CLI', () => {
  it('prints help text and exits 0 with --help', () => {
    const res = runScript(['--help'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    assert.ok((res.stdout + res.stderr).trim().length > 0);
  });

  it('audits en-checkbox cleanly from the skill directory', () => {
    const res = runScript(['en-checkbox', '--json'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.tagName, 'en-checkbox');
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.findings));
    assert.equal(typeof data.recommendedCommand, 'string');
    assert.ok(data.recommendedCommand.length > 0);
  });

  it('audits en-button-group cleanly from an arbitrary working directory with --root', () => {
    const res = runScript(['en-button-group', '--root', REPO_ROOT, '--json'], tmpdir());
    assert.equal(res.status, 0, res.stderr);
    const data = parseJsonOutput(res);

    assert.equal(data.tagName, 'en-button-group');
    assert.equal(data.ok, true);
    assert.ok(Array.isArray(data.findings));
    assert.equal(typeof data.recommendedCommand, 'string');
  });

  it('flags aria-hidden-in-label and exits non-zero on a synthetic broken template', () => {
    const tmpRoot = mkdtempSync(join(tmpdir(), 'en-reve-a11y-fixture-'));
    try {
      mkdirSync(join(tmpRoot, 'packages/elements/src/checkbox'), { recursive: true });
      mkdirSync(join(tmpRoot, 'packages/elements/src/definitions'), { recursive: true });
      mkdirSync(join(tmpRoot, 'packages/elements/src/define'), { recursive: true });

      writeFileSync(join(tmpRoot, 'packages/elements/package.json'), JSON.stringify({ name: '@en-reve/elements' }));
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/checkbox.ts'),
        "export { EnCheckbox } from './checkbox/index.js';\n",
      );
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/checkbox/index.ts'),
        "export { EnCheckbox } from './element.js';\n",
      );
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/checkbox/element.ts'),
        "import { choiceTemplate } from './template.js';\nexport class EnCheckbox { render() { return choiceTemplate(); } }\n",
      );
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/checkbox/template.ts'),
        [
          "import { html } from 'lit';",
          'export function choiceTemplate() {',
          '  return html`<label><input><span id="label-text" aria-hidden="true">X</span></label>`;',
          '}',
        ].join('\n'),
      );
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/definitions/checkbox.ts'),
        "import { EnCheckbox } from '../checkbox.js';\nexport const checkboxDefinition = { tagName: 'en-checkbox', elementClass: EnCheckbox };\n",
      );
      writeFileSync(
        join(tmpRoot, 'packages/elements/src/define/checkbox.ts'),
        "import { checkboxDefinition } from '../definitions/checkbox.js';\nregisterDefinition(customElements, checkboxDefinition);\n",
      );

      const res = runScript(['en-checkbox', '--root', tmpRoot, '--json'], SKILL_DIR);
      assert.notEqual(res.status, 0);
      const data = parseJsonOutput(res);
      assert.equal(data.tagName, 'en-checkbox');
      assert.equal(data.ok, false);
      assert.ok(Array.isArray(data.findings));
      assert.ok(
        data.findings.some((finding) => finding.rule === 'aria-hidden-in-label'),
        `Expected aria-hidden-in-label finding in ${JSON.stringify(data.findings)}`,
      );
    } finally {
      rmSync(tmpRoot, { recursive: true, force: true });
    }
  });

  it('exits non-zero for an unknown tag', () => {
    const res = runScript(['en-does-not-exist', '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when no tag argument is provided', () => {
    const res = runScript([], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when --root has no element files', () => {
    const emptyDir = mkdtempSync(join(tmpdir(), 'en-reve-a11y-empty-'));
    try {
      const res = runScript(['en-checkbox', '--root', emptyDir, '--json'], SKILL_DIR);
      assert.notEqual(res.status, 0);
    } finally {
      rmSync(emptyDir, { recursive: true, force: true });
    }
  });
});
