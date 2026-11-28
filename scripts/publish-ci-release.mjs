import {readFileSync,writeFileSync} from 'node:fs';
import {resolve,join,dirname} from 'node:path';
import {spawnSync} from 'node:child_process';

const [directory,configFile,publisherScript] = process.argv.slice(2);
if (!directory || !configFile || !publisherScript) {
  throw Error('Expected artifact directory, native configuration and publisher script');
}
const config = JSON.parse(readFileSync(configFile));
const pkg = JSON.parse(readFileSync('package.json'));
if (pkg.version !== config.version) throw Error('package.json and tauri.conf.json version mismatch');

const assets = [
  {platform:'macos',arch:'aarch64',ext:'dmg'},
  {platform:'macos',arch:'x86_64',ext:'dmg'},
  {platform:'windows',arch:'x86_64',ext:'exe'},
].map(({ext,...asset})=>({...asset,filename:`Task-Sprite-${config.version}-${asset.platform}-${asset.arch}.${ext}`}));

const updates = assets.map(asset=>({...asset,filename:asset.platform === 'macos' ? asset.filename.replace(/\.dmg$/,'.app.tar.gz') : asset.filename}));
// Both Windows installers must pass the same installation and startup check.
assets.push({platform:'windows',arch:'x86_64',variant:'offline',filename:`Task-Sprite-${config.version}-windows-x86_64-offline.exe`});

for (const asset of assets) {
  const target = [asset.platform, asset.arch, asset.variant].filter(Boolean).join('-');
  const marker = JSON.parse(readFileSync(join(directory,`${target}-verified.json`)));
  if (marker.version !== config.version || marker.startup !== 'passed') throw Error('Unverified release target');
}

const committed = spawnSync('git',['-C',dirname(resolve(configFile)),'log','-1','--format=%cI'],{encoding:'utf8'});
if (committed.status !== 0 || !Number.isFinite(Date.parse(committed.stdout.trim()))) {
  throw Error('Release source timestamp unavailable');
}
const subject = spawnSync('git',['-C',dirname(resolve(configFile)),'log','-1','--format=%s'],{encoding:'utf8'});
const notes = (typeof pkg.releaseNotes === 'string' && pkg.releaseNotes.trim()) || subject.stdout.trim() || `Task Sprite v${config.version}`;

const input = {
  version: config.version,
  publishedAt: committed.stdout.trim(),
  notes,
  updaterPublicKey: config.plugins.updater.pubkey,
  assets,
  updates,
};
const filename = resolve(directory,'release-input.json');
writeFileSync(filename,JSON.stringify(input,null,2)+'\n');
const result = spawnSync(process.execPath,[resolve(publisherScript),filename,resolve(directory),'--env'],{stdio:'inherit'});
if (result.status !== 0) process.exit(result.status || 1);
