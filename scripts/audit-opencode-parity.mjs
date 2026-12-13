#!/usr/bin/env node
// Read-only inventory of the frozen public OpenCode source. Never imports plugin code.
import { spawnSync } from 'node:child_process';
import { resolve } from 'node:path';
const pin = 'a59a37957670dd72821cc6735d509bd7186e80fb';
if (process.argv.length !== 3) {
  console.error('Usage: node scripts/audit-opencode-parity.mjs /path/to/local/opencode-stragy-market');
  process.exit(1);
}
const repo = resolve(process.argv[2]);
const git = (...args) => {
  const r = spawnSync('git', ['-C', repo, ...args], { encoding:'utf8', maxBuffer: 8 * 1024 * 1024 });
  if (r.status !== 0 || r.error) throw new Error('Cannot read the exact local source snapshot: ' + args[0]);
  return r.stdout;
};
const tree = git('ls-tree','-r','--name-only',pin).trimEnd().split('\n');
const excluded = tree.filter(path => /(?:^|\/)\.env(?:\.|$)|\.(?:db|sqlite|pem|key)$/i.test(path));
const files = new Map(tree.filter(path => !excluded.includes(path)).map(path => [path,git('show',pin + ':' + path)]));
const source = name => {
  if (!files.has(name)) throw new Error('Missing expected source artifact: ' + name);
  return files.get(name);
};
const matches = (s, expression, group = 1) => Array.from(s.matchAll(expression), item => item[group]);
const line = (s, index) => s.slice(0,index).split('\n').length;
const unique = values => [...new Set(values)].sort();
const plugin = source('plugin/index.ts');
const market = source('api/src/market-server.ts');
const registration = source('api/src/shared/contracts/featureRegistry.ts');
const registeredRoutes = Array.from(market.matchAll(/\bapp\.(get|post|put|patch|delete|all)\(['"]([^'"]+)['"]/g), item => ({
  method:item[1].toUpperCase(), path:item[2], line:line(market,item.index),
}));
const registeredTools = Array.from(plugin.matchAll(/editor\.add\(\{\s*name: "([^"]+)"/g), item => ({
  name:'market_' + item[1], line:line(plugin,item.index) + 1,
}));
const registry = registration.slice(registration.indexOf('export const FEATURE_REGISTRY:'));
const featureSpecs = Array.from(registry.matchAll(/^    id: '([^']+)',[\s\S]*?^  \},/gm), spec => {
  const entry = spec[0], text = (regex) => regex.exec(entry)?.[1] ?? null;
  const method = text(/method: '([^']+)'/), path = text(/path: '([^']+)'/);
  const guide = text(/guide: '([^']+)'/);
  return {
    id:spec[1], line:line(registration,registration.indexOf(entry)),
    argsSchema:text(/inputs: specsForProperties\((\w+)\)/), method, path,
    action:text(/action: '([^']+)'/), matchedRoute:method ? registeredRoutes.some(r=>r.method===method&&r.path===path) : null,
    guide, guideTracked:guide ? files.has(guide) : null,
    triggers:matches(text(/triggers: \[(.*?)\]/) ?? '',/'([^']+)'/g),
  };
});
const schemas = matches(source('api/src/server/config.ts'),/^  ([A-Z_0-9]+): z\./gm);
const envDotted = unique([...files.values()].flatMap(s=>matches(s,/(?<!\w)(?:process\.env|env)\.([A-Z_][A-Z_0-9]+)/g)));
const provider = source('api/src/server/ai/provider.ts');
const broker = source('api/src/server/data/angelClient.ts');
const providerSelectors = matches(provider,/keyEnv: '([A-Z_0-9]+)'/g);
const brokerAliases = Array.from(broker.matchAll(/\['(ANGEL_[A-Z_]+)', '(SMARTAPI_[A-Z_]+)'\]/g), match=>match.slice(1,3));
const smoke = source('api/scripts/smoke.mjs');
const smokeRoutes = Array.from(smoke.matchAll(/\bawait call\((['\\"`])([^'"\x60?$]+).*?(?:, \{|[)\n])/g), item=>({
  path:item[2],line:line(smoke,item.index),
}));
console.log(JSON.stringify({
  source:pin, trackedFiles:tree.length, indexedFiles:files.size, excluded,
  indexedBytes:[...files.values()].reduce((n,text)=>n+Buffer.byteLength(text,'utf8'),0),
  trackedPaths:tree, docs:[...files.keys()].filter(f=>/\.md$/i.test(f)),
  registeredRoutes, registeredTools, featureSpecs,
  plugins:{agents:matches(plugin,/editor\.update\("([^"]+)"/g), options:unique(matches(plugin,/ctx\.options\.(\w+)/g))},
  scopes:{registryGuides:featureSpecs.filter(x=>x.guide).length, registryUnboundRoutes:featureSpecs.filter(x=>x.matchedRoute===false).length},
  config:{schemaKeys:schemas, dottedReads:envDotted, dynamicProviderSelectors:providerSelectors, dynamicBrokerAliases:brokerAliases,
    uniqueNames:unique([...schemas,...envDotted,...providerSelectors,...brokerAliases.flat()])},
  catalogs:{
    templates:matches(source('api/src/shared/strategy/templates.ts'),/^    id: '([^']+)'/gm),
    patterns:matches(source('api/src/server/ai/patterns.ts'),/^    key: '([^']+)'/gm),
    indicators:matches(source('api/src/shared/strategy/registry.ts'),/^  ([A-Z_]+): \{/gm),
    universes:matches(source('api/src/shared/data/symbols.ts'),/\bid: '([A-Z_0-9]+)'/g),
  },
  checks:{smokeRoutes,typecheckCommands:matches(source('.github/workflows/ci.yml'),/^\s+- run: (npm run typecheck)$/gm).length,
    trackedTests:[...files.keys()].filter(f=>/\.test\.|\.spec\.|(?:^|\/)tests?\//i.test(f)),
    trackedFixtures:[...files.keys()].filter(f=>/(?:^|\/)fixtures?\//i.test(f)),
  },
},null,2));
