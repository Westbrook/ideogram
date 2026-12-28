import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { describe, it } from 'node:test';
import { fileURLToPath } from 'node:url';

const SCRIPT_PATH = fileURLToPath(new URL('../scripts/audit-app-imports.mjs', import.meta.url));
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

describe('audit-app-imports CLI', () => {
  it('prints help text and exits 0 with --help', () => {
    const res = runScript(['--help'], SKILL_DIR);
    assert.equal(res.status, 0, res.stderr);
    assert.ok((res.stdout + res.stderr).trim().length > 0);
  });

  it('passes a clean app fixture with explicit define import, default.css, and used tag from the skill directory', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'en-reve-app-clean-'));
    try {
      mkdirSync(join(appDir, 'src'), { recursive: true });
      writeFileSync(
        join(appDir, 'src/main.ts'),
        [
          "import '@en-reve/tokens/default.css';",
          "import '@en-reve/elements/define/button.js';",
          'export const markup = `<en-button>Save</en-button>`;',
        ].join('\n'),
      );

      const res = runScript([appDir, '--json'], SKILL_DIR);
      assert.equal(res.status, 0, res.stderr);
      const data = parseJsonOutput(res);

      assert.equal(data.ok, true);
      assert.ok(data.filesScanned >= 1);
      assert.deepEqual(data.deepImports, []);
      assert.ok(data.usedTags.includes('en-button'));
      assert.ok(data.registeredTags.includes('en-button'));
      assert.deepEqual(data.unregisteredTags, []);
      assert.equal(data.hasThemeSetup, true);
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });

  it('fails and reports deepImports when importing @en-reve/elements/dist/button.js', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'en-reve-app-deep-'));
    try {
      writeFileSync(
        join(appDir, 'app.ts'),
        [
          "import '@en-reve/tokens/default.css';",
          "import '@en-reve/elements/dist/button.js';",
          'export const view = `<en-button>Click</en-button>`;',
        ].join('\n'),
      );

      const res = runScript([appDir, '--json'], tmpdir());
      assert.notEqual(res.status, 0);
      const data = parseJsonOutput(res);

      assert.equal(data.ok, false);
      assert.equal(data.deepImports.length, 1);
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });

  it('fails on unregistered <en-button-group> unless --allow-unregistered is passed', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'en-reve-app-unreg-'));
    try {
      writeFileSync(
        join(appDir, 'index.html'),
        [
          '<!doctype html>',
          '<html><body>',
          '<en-button-group><en-button>One</en-button></en-button-group>',
          '<script type="module">',
          "import '@en-reve/tokens/default.css';",
          "import '@en-reve/elements/define/button.js';",
          '</script>',
          '</body></html>',
        ].join('\n'),
      );

      const failRes = runScript([appDir, '--json'], SKILL_DIR);
      assert.notEqual(failRes.status, 0);
      const failData = parseJsonOutput(failRes);
      assert.equal(failData.ok, false);
      assert.ok(failData.unregisteredTags.includes('en-button-group'));

      const allowRes = runScript([appDir, '--allow-unregistered', '--json'], SKILL_DIR);
      assert.equal(allowRes.status, 0, allowRes.stderr);
      const allowData = parseJsonOutput(allowRes);
      assert.equal(allowData.ok, true);
      assert.ok(allowData.unregisteredTags.includes('en-button-group'));
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });

  it('detects theme setup from @import in .css files without scanning CSS for tags or JS imports', () => {
    const appDir = mkdtempSync(join(tmpdir(), 'en-reve-app-css-'));
    try {
      mkdirSync(join(appDir, 'src'), { recursive: true });
      writeFileSync(
        join(appDir, 'src/style.css'),
        "@import '@en-reve/tokens/default.css';\n/* <en-not-a-tag> */\n",
      );
      writeFileSync(
        join(appDir, 'src/main.ts'),
        [
          "import '@en-reve/elements/define/button.js';",
          'export const markup = `<en-button>Save</en-button>`;',
        ].join('\n'),
      );

      const res = runScript([appDir, '--json'], SKILL_DIR);
      assert.equal(res.status, 0, res.stderr);
      const data = parseJsonOutput(res);

      assert.equal(data.ok, true);
      assert.equal(data.hasThemeSetup, true);
      assert.deepEqual(data.unregisteredTags, []);
      assert.ok(!data.usedTags.includes('en-not-a-tag'));
    } finally {
      rmSync(appDir, { recursive: true, force: true });
    }
  });

  it('exits non-zero for a missing target path', () => {
    const missingPath = join(tmpdir(), 'en-reve-app-does-not-exist-xyz');
    const res = runScript([missingPath, '--json'], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });

  it('exits non-zero when no target path argument is provided', () => {
    const res = runScript([], SKILL_DIR);
    assert.notEqual(res.status, 0);
  });
});
