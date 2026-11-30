// Generate the source inventory without starting a daemon.
import { execFileSync } from 'node:child_process';

const pin = '81854d7c802842f165da86273480f8d73f8021cd';
const source = process.argv[2];
if (!source || process.argv.length !== 3) {
  console.error('Usage: node generate_daemon_rpc_reference.mjs <lotusd source checkout>');
  process.exit(1);
}

function git(...args) {
  return execFileSync('git', ['-C', source, ...args], { encoding: 'utf8' });
}

const groups = new Map();
const seen = new Set();
const registrationTables = git('grep', '-l', '-E',
  'CRPCCommand (vRPCCommands|commands)\\[\\]', pin, '--', 'src')
  .trim().split('\n').map((entry) => entry.slice(pin.length + 1));
for (const path of registrationTables) {
  const contents = git('show', `${pin}:${path}`);
  const wallet = path.startsWith('src/wallet/');
  for (const [, table] of contents.matchAll(
    /\bCRPCCommand (?:vRPCCommands|commands)\[\]\s*=?\s*\{([\s\S]*?)^[ \t]*\};/gm
  )) {
    for (const [, category, method] of table.matchAll(
      /\{\s*"([\w]+)"\s*,\s*(\w+)\s*,?\s*\}/g
    )) {
      if (seen.has(method)) throw new Error(`Duplicate registered method: ${method}`);
      seen.add(method);
      const signature = new RegExp(`\\bRPCHelpMan\\s+${method}\\s*\\(\\s*\\)\\s*\\{`);
      let definition = contents;
      let definitionPath = path;
      if (!signature.test(definition)) {
        const match = git('grep', '-l', '-E', `RPCHelpMan[[:space:]]+${method}\\(\\)[[:space:]]*\\{`, pin, '--', 'src')
          .trim().split('\n');
        if (match.length !== 1) throw new Error(`Ambiguous RPCHelpMan for ${method}`);
        definitionPath = match[0].slice(pin.length + 1);
        definition = git('show', `${pin}:${definitionPath}`);
      }
      const declaration = signature.exec(definition);
      if (!declaration) throw new Error(`Missing RPCHelpMan for ${method} in ${definitionPath}`);
      const body = definition.slice(declaration.index + declaration[0].length);
      const help = body.match(/return\s+RPCHelpMan\s*\{[\s\S]*?(?:RPCExamples|^\})/m)?.[0] ?? '';
      const types = [...new Set(Array.from(help.matchAll(/RPCResult::Type::(\w+)/g), (value) => value[1]))];
      const line = definition.slice(0, declaration.index).split('\n').length;
      const group = wallet ? `Optional wallet build / ${category}` : category;
      if (!groups.has(group)) groups.set(group, []);
      groups.get(group).push({ method, path: definitionPath, line, types });
    }
  }
}

const url = `https://github.com/givelotus/lotusd/blob/${pin}`;
const count = (wallet) => [...groups].filter(([category]) => category.startsWith('Optional wallet build') === wallet)
  .reduce((sum, [, methods]) => sum + methods.length, 0);
console.log(`# Lotus V2 daemon JSON-RPC reference

Inventory for daemon source \`${pin}\` and tree \`${git('rev-parse', `${pin}^{tree}`).trim()}\`. It lists ${count(false)} core registrations and ${count(true)} registrations from the optional compiled-in wallet. The pinned Linux AMD64 candidate was built with \`BUILD_WALLET=OFF\`. Core also includes runtime-dependent methods. For example, mining pool operations need pool configuration, and generation or diagnostics may be gated by chain, flags, or the method's policy.

Lotus daemon JSON-RPC uses the authenticated node RPC interface. The CLI command \`lotus-cli help <method>\` gives exact argument names and types, defaults, return fields and errors described by that daemon. The linked \`RPCHelpMan\` definitions carry the same source metadata. Result type sets below include both top-level and nested types. \`ANY\` means the method does not declare a more specific result type. A dash means the source extractor found no explicit type, so consult the linked help definition. Source links refer to the exact candidate pin and require access to that object.

\`getchainconfig\` reports the full genesis and separate signing ChainID in this build. The optional \`chain.caip2\` addition in private commit \`684e8dcf98b4e6dcc4b112e4cc99e0d0a79b7cbe\` is pending Linux build and qualification. See the [Chronik API reference](chronik-api.md) for the separate indexer interface.

This inventory is generated from the pinned source instead of querying a running daemon. The \`hidden\` group includes internal, test and compatibility commands omitted from general \`help\`. Registration establishes a name and category. It does not attest that the operation is enabled, recommended, or exercised on the release profile.`);
for (const [name, methods] of [...groups].sort(([left], [right]) => left.localeCompare(right, 'en'))) {
  console.log(`\n## ${name} (${methods.length})\n\n| Method and help definition | Documented result types |\n| --- | --- |`);
  for (const { method, path, line, types } of methods.sort((left, right) => left.method.localeCompare(right.method, 'en'))) {
    console.log(`| [\`${method}\`](${url}/${path}#L${line}) | ${types.map((type) => `\`${type}\``).join(', ') || '—'} |`);
  }
}
