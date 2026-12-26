#!/usr/bin/env node
'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { between } = require('metautil');

const COMMENTS = /\/\/.*|\/\*[\s\S]*?\*\//g;
const HEADER = /(?:\s+|\/\/[^\n]*|\/\*[\s\S]*?\*\/)*/y;
const REQUIRE =
  /const\s+(\{[^}]*\}|[\w$]+)\s*=\s*require\((['"])([^'"]+)\2\)\s*;/y;
const UNPACK = /\s*const\s+\{[^}]*\}\s*=\s*([\w$]+)\s*;/y;
const LATE_REQUIRE = /(?:^|[;=\n])\s*require\s*\(/;

const readJson = (file) => JSON.parse(fs.readFileSync(file, 'utf8'));
const isBuiltin = (p) => p.startsWith('node:');
const isInternal = (p) => p.startsWith('.');
const trim = (s) => s.trim();
const notEmpty = (s) => s.length > 0;

const parseRequireCalls = (source, filename) => {
  const requires = [];
  let end = 0;
  while (end < source.length) {
    HEADER.lastIndex = end;
    HEADER.exec(source);
    REQUIRE.lastIndex = HEADER.lastIndex;
    const match = REQUIRE.exec(source);
    if (!match) break;
    end = REQUIRE.lastIndex;
    const binding = match[1];
    const modulePath = match[3];
    if (binding.startsWith('{')) {
      const names = binding.slice(1, -1).split(',').map(trim).filter(notEmpty);
      requires.push({ modulePath, names });
      continue;
    }
    // A local module can be unpacked in several consecutive declarations.
    const start = end;
    while (isInternal(modulePath)) {
      UNPACK.lastIndex = end;
      const unpack = UNPACK.exec(source);
      if (!unpack || unpack[1] !== binding) break;
      end = UNPACK.lastIndex;
    }
    if (end === start) {
      throw new Error(`${filename}: destructure require('${modulePath}')`);
    }
  }
  const body = source.slice(end);
  if (LATE_REQUIRE.test(body.replace(COMMENTS, ''))) {
    const rule = 'put require declarations first and end each with a semicolon';
    throw new Error(`${filename}: ${rule}`);
  }
  return { requires, body };
};

const parseExports = (content) => {
  const idx = content.indexOf('module.exports');
  if (idx === -1) return { names: [], body: content };
  const start = content.lastIndexOf('\n', idx) + 1;
  const afterEq = content.indexOf('=', idx) + 2;
  const closeBracePos = content.indexOf('}', afterEq);
  const inner = between(content.slice(afterEq), '{', '}');
  const names = inner.split(',').map(trim).filter(notEmpty);
  let end = closeBracePos + 1;
  if (content[end] === ';') end++;
  if (content[end] === '\n') end++;
  const body = content.slice(0, start) + content.slice(end);
  return { names, body };
};

const parseExport = (item) => {
  const parts = item.replace(COMMENTS, '').split(':').map(trim);
  const name = parts[0];
  const local = parts[1] ?? name;
  return { name, local };
};

const selectExports = (exportNames, publicNames) => {
  const locals = new Map();
  for (const item of exportNames) {
    const { name, local } = parseExport(item);
    const isConflict = locals.has(name) && locals.get(name) !== local;
    if (isConflict && publicNames.includes(name)) {
      throw new Error(`Modules export different values as '${name}'`);
    }
    locals.set(name, local);
  }
  const selected = new Map();
  for (const name of publicNames) {
    if (selected.has(name)) {
      throw new Error(`Name '${name}' is listed twice in exports`);
    }
    const local = locals.get(name);
    if (!local) throw new Error(`No module exports '${name}'`);
    selected.set(name, local === name ? name : `${local} as ${name}`);
  }
  return [...selected.values()];
};

const processFile = (libDir, filename) => {
  const filePath = path.join(libDir, filename);
  let content = fs.readFileSync(filePath, 'utf8');
  const strictPrefix = `'use strict';\n`;
  if (content.startsWith(strictPrefix)) {
    content = content.slice(strictPrefix.length);
    if (content.startsWith('\n')) content = content.slice(1);
  }
  const { requires, body: noRequires } = parseRequireCalls(content, filename);
  const { names: exportNames, body: noExports } = parseExports(noRequires);
  const externals = new Map();
  for (const { modulePath, names } of requires) {
    if (!isBuiltin(modulePath) && !isInternal(modulePath)) {
      if (!externals.has(modulePath)) externals.set(modulePath, new Set());
      for (const name of names) externals.get(modulePath).add(name);
    }
  }
  let body = noExports;
  while (body.startsWith('\n')) body = body.slice(1);
  body = body.trimEnd();
  return { body, exportNames, externals };
};

const build = (cwd) => {
  const buildJsonPath = path.resolve(cwd, 'build.json');
  const packageJsonPath = path.resolve(cwd, 'package.json');
  const { order, exports: publicNames } = readJson(buildJsonPath);
  const { name } = readJson(packageJsonPath);
  const packageName = name.split('/').pop();
  const outputFile = path.join(cwd, `${packageName}.mjs`);
  const libDir = path.join(cwd, 'lib');
  const processedFiles = [];
  const externals = new Map();
  for (const filename of order) {
    const result = processFile(libDir, filename);
    processedFiles.push({ filename, ...result });
    for (const [pkg, names] of result.externals) {
      if (!externals.has(pkg)) externals.set(pkg, new Set());
      for (const name of names) externals.get(pkg).add(name);
    }
  }
  let output = '';
  if (externals.size > 0) {
    for (const [pkg, names] of externals) {
      const named = [...names].join(', ');
      output += `import { ${named} } from './${pkg}.js';\n`;
    }
    output += '\n';
  }
  for (const { filename, body } of processedFiles) {
    output += `// ${filename}\n\n${body}\n\n`;
  }
  let exports = processedFiles.flatMap((f) => f.exportNames);
  if (publicNames) exports = selectExports(exports, publicNames);
  if (exports.length > 0) {
    output += 'export {\n';
    for (const name of exports) output += `  ${name},\n`;
    output += '};\n';
  }
  fs.writeFileSync(outputFile, output, 'utf8');
};

const link = (cwd, targetPath) => {
  const nodeModulesDir = path.join(cwd, 'node_modules');
  if (!fs.existsSync(nodeModulesDir)) {
    console.log('No node_modules found.');
    return;
  }
  const targetDir = path.resolve(cwd, targetPath);
  if (!fs.existsSync(targetDir)) {
    fs.mkdirSync(targetDir, { recursive: true });
  }
  const packageDirs = [];
  for (const name of fs.readdirSync(nodeModulesDir)) {
    const full = path.join(nodeModulesDir, name);
    const isScoped = name.startsWith('@') && fs.statSync(full).isDirectory();
    if (isScoped) {
      for (const sub of fs.readdirSync(full)) {
        packageDirs.push(path.join(full, sub));
      }
    } else if (fs.statSync(full).isDirectory()) {
      packageDirs.push(full);
    }
  }
  const targets = new Map();
  for (const pkgDir of packageDirs) {
    const buildJsonPath = path.join(pkgDir, 'build.json');
    if (!fs.existsSync(buildJsonPath)) continue;
    let packageName;
    try {
      const pkgJsonPath = path.resolve(pkgDir, 'package.json');
      const pkgJson = readJson(pkgJsonPath);
      packageName = pkgJson.name.split('/').pop();
    } catch {
      continue;
    }
    const sourceName = `${packageName}.mjs`;
    const sourceFile = path.join(pkgDir, sourceName);
    if (!fs.existsSync(sourceFile)) {
      console.log(`Skip ${packageName}: ${sourceName} not found.`);
      continue;
    }
    const linkName = `${packageName}.js`;
    if (targets.has(linkName)) throw new Error(`Duplicate link: ${linkName}`);
    const linkPath = path.join(targetDir, linkName);
    const stat = fs.lstatSync(linkPath, { throwIfNoEntry: false });
    if (stat && !stat.isSymbolicLink()) {
      throw new Error(`Refusing to replace ${linkPath}`);
    }
    targets.set(linkName, { sourceFile, linkPath, replace: !!stat });
  }
  for (const linkName of targets.keys()) {
    const { sourceFile, linkPath, replace } = targets.get(linkName);
    if (replace) fs.unlinkSync(linkPath);
    fs.symlinkSync(path.resolve(sourceFile), linkPath);
    const relativeSource = path.relative(cwd, sourceFile);
    console.log(`Linked: ${linkName} -> ${relativeSource}`);
  }
};

const main = () => {
  const cwd = process.cwd();
  const mode = process.argv[2];
  try {
    if (mode === 'link') {
      const defaultTarget = './application/static';
      const targetPath = process.argv[3] || defaultTarget;
      link(cwd, targetPath);
    } else {
      build(cwd);
      console.log('Bundle created successfully.');
    }
  } catch (err) {
    console.error(`Build error: ${err.message}`);
    process.exit(1);
  }
};

if (require.main === module) main();

module.exports = { build, link };
