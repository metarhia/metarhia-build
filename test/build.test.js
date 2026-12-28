'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { build, link } = require('../metarhia-build.js');

const fixture = (name) => path.join(__dirname, name);

const workspace = (t) => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'builder-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return dir;
};

const writeProject = (dir, name, order) => {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'package.json'), JSON.stringify({ name }));
  fs.writeFileSync(path.join(dir, 'build.json'), JSON.stringify({ order }));
};

const addPackage = (dir, name) => {
  const root = path.join(dir, 'node_modules', name);
  writeProject(root, name, []);
  const source = path.join(root, `${path.basename(name)}.mjs`);
  fs.writeFileSync(source, '');
  return source;
};

const assertBuildMatches = (fixtureName, mjsName) => {
  const dir = fixture(fixtureName);
  const outputFile = path.join(dir, mjsName);
  const expected = fs.readFileSync(outputFile, 'utf8');
  build(dir);
  const actual = fs.readFileSync(outputFile, 'utf8');
  assert.equal(actual, expected);
  execFileSync(process.execPath, ['--check', outputFile]);
};

const assertBuildFails = (fixtureName, message) => {
  const dir = fixture(fixtureName);
  assert.throws(() => build(dir), { message });
  const outputFile = path.join(dir, `${fixtureName}.mjs`);
  assert.equal(fs.existsSync(outputFile), false);
};

test('collection: single file, multi-export', () => {
  assertBuildMatches('collection', 'collection.mjs');
});

test('submodules: intra-package requires stripped, combined export', () => {
  assertBuildMatches('submodules', 'submodules.mjs');
});

test('complex: external requires -> import header, cross-file stripped', () => {
  assertBuildMatches('complex', 'complex.mjs');
});

test('multiline-require: multiline destructuring require stripped', () => {
  assertBuildMatches('multiline-require', 'multiline-require.mjs');
});

test('circular: mutual require stripped', () => {
  assertBuildMatches('circular', 'circular.mjs');
});

test('import-npm: reject an undeclared module object', () => {
  assertBuildFails('import-npm', "import-npm.js: destructure require('metautil')");
});

test('import-node: reject a Node module object', () => {
  assertBuildFails('import-node', "import-node.js: destructure require('node:fs')");
});

test('reject late and unterminated imports before writing', (t) => {
  const dir = workspace(t);
  writeProject(dir, 'app', ['app.js']);
  fs.mkdirSync(path.join(dir, 'lib'));
  const file = path.join(dir, 'lib', 'app.js');
  const first = "const { a } = require('./a.js');";
  const last = "const { b } = require('./b.js')";
  const late = `${first}\nconst keep = a;\n${last};`;
  for (const source of [late, last, `${last}\nconst keep = b;`]) {
    fs.writeFileSync(file, source);
    assert.throws(() => build(dir), /app.js: put require/);
    assert.equal(fs.existsSync(path.join(dir, 'app.mjs')), false);
  }
});

test('build reads both manifests on each call', (t) => {
  const dir = workspace(t);
  fs.mkdirSync(path.join(dir, 'lib'));
  const source = 'const a = 1;\nconst b = 2;\n';
  fs.writeFileSync(path.join(dir, 'lib', 'data.js'), source);
  const app = [
    "const data = require('./data.js');",
    'const { a } = data;',
    'const { b } = data;',
    'const sum = a + b;',
    'module.exports = { sum };',
  ];
  fs.writeFileSync(path.join(dir, 'lib', 'app.js'), app.join('\n'));
  writeProject(dir, 'first', ['data.js']);
  build(dir);
  writeProject(dir, 'second', ['data.js', 'app.js']);
  build(dir);
  const file = path.join(dir, 'second.mjs');
  assert.match(fs.readFileSync(file, 'utf8'), /const sum = a \+ b;/);
  execFileSync(process.execPath, ['--check', file]);
});

test('link checks all targets before replacing any', (t) => {
  const dir = workspace(t);
  addPackage(dir, 'a');
  addPackage(dir, 'b');
  const target = path.join(dir, 'static');
  fs.mkdirSync(target);
  const file = path.join(target, 'b.js');
  fs.writeFileSync(file, 'local');
  assert.throws(() => link(dir, target), /Refusing to replace/);
  assert.equal(fs.readFileSync(file, 'utf8'), 'local');
  assert.deepEqual(fs.readdirSync(target), ['b.js']);
});

test('link rejects packages that share a basename', (t) => {
  const dir = workspace(t);
  addPackage(dir, '@one/sample');
  addPackage(dir, '@two/sample');
  assert.throws(() => link(dir, 'static'), /Duplicate link: sample.js/);
  assert.deepEqual(fs.readdirSync(path.join(dir, 'static')), []);
});

test('link replaces stale and broken symlinks', (t) => {
  const dir = workspace(t);
  const source = addPackage(dir, '@one/sample');
  const file = path.join(dir, 'sample.js');
  fs.symlinkSync(path.join(dir, 'missing'), file);
  link(dir, '.');
  link(dir, '.');
  assert.equal(fs.readlinkSync(file), source);
});

test('import-unknown: unknown file require stripped', () => {
  assertBuildMatches('import-unknown', 'import-unknown.mjs');
});

test('exports: only listed names exported, in listed order', () => {
  assertBuildMatches('exports', 'exports.mjs');
});

test('exports-rename: renamed export listed by public name', () => {
  assertBuildMatches('exports-rename', 'exports-rename.mjs');
});

test('exports-unknown: listed name no module exports is an error', () => {
  assertBuildFails('exports-unknown', `No module exports 'missing'`);
});

test('exports-twice: name listed twice is an error', () => {
  const message = `Name 'run' is listed twice in exports`;
  assertBuildFails('exports-twice', message);
});

test('exports-conflict: different values under a listed name', () => {
  const message = `Modules export different values as 'parse'`;
  assertBuildFails('exports-conflict', message);
});
