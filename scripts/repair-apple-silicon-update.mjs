import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import OSS from 'ali-oss';
import { validateManifest } from '../release-manifest.js';
import { verifyUpdaterSignature } from './publish-release.mjs';

const [directory, configPath] = process.argv.slice(2);
const config = JSON.parse(readFileSync(configPath, 'utf8'));
const version = config.version;
const publicKey = config.plugins.updater.pubkey;
const original = `Task-Sprite-${version}-macos-aarch64.app.tar.gz`;
const filename = original.replace('.app.tar.gz', '-r2.app.tar.gz');
const bytes = readFileSync(join(directory, filename));
const signature = readFileSync(join(directory, filename + '.sig'), 'utf8').trim();
verifyUpdaterSignature(bytes, signature, publicKey);

const env = process.env;
const origin = new URL(env.OSS_ENDPOINT);
const endpoint = new URL(origin.origin);
endpoint.hostname = endpoint.hostname.slice(env.OSS_BUCKET.length + 1);
const client = new OSS({
  region: env.OSS_REGION,
  bucket: env.OSS_BUCKET,
  endpoint: endpoint.origin,
  accessKeyId: env.OSS_ACCESS_KEY_ID,
  accessKeySecret: env.OSS_ACCESS_KEY_SECRET,
  secure: true,
  authorizationV4: true,
  timeout: 300000,
});

const prefix = 'task-sprite/releases/';
const latestKey = prefix + 'latest.json';
const updaterKey = prefix + 'updater.json';
const assetKey = prefix + version + '/' + filename;
const url = new URL(assetKey, origin).href;
const [latest, updater] = await Promise.all(
  [latestKey, updaterKey].map(async key => JSON.parse((await client.get(key)).content.toString())),
);
validateManifest(latest);
assert.equal(latest.version, version, 'The website release changed');
assert.equal(updater.version, version, 'The updater release changed');
assert.equal(latest.updaterPublicKey, publicKey, 'The production signing identity changed');

const update = latest.updates.find(item => item.platform === 'macos' && item.arch === 'aarch64');
const existing = updater.platforms['darwin-aarch64'];
const allowedUrls = [url, new URL(prefix + version + '/' + original, origin).href];
assert.ok(allowedUrls.includes(update?.url) && allowedUrls.includes(existing?.url), 'Unexpected Apple Silicon source');

try {
  const remote = await client.get(assetKey);
  assert.ok(Buffer.from(remote.content).equals(bytes), 'Corrected package already exists with different bytes');
} catch (error) {
  if (error.status !== 404) throw error;
  await client.put(assetKey, bytes, { headers: {
    'x-oss-forbid-overwrite': 'true',
    'x-oss-object-acl': 'public-read',
    'Cache-Control': 'public,max-age=31536000,immutable',
    'Content-Type': 'application/octet-stream',
  } });
}
assert.ok(Buffer.from((await client.get(assetKey)).content).equals(bytes), 'Corrected package read-back failed');

Object.assign(update, { filename, url, size: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex'), signature });
updater.platforms['darwin-aarch64'] = { url, signature };
for (const [key, payload] of [[latestKey, latest], [updaterKey, updater]]) {
  const json = Buffer.from(JSON.stringify(payload, null, 2) + '\n');
  await client.put(key, json, { headers: {
    'x-oss-object-acl': 'public-read', 'Cache-Control': 'no-cache', 'Content-Type': 'application/json; charset=utf-8',
  } });
  assert.ok(Buffer.from((await client.get(key)).content).equals(json), 'Release pointer read-back failed');
}
console.log(`Published the corrected Apple Silicon updater for ${version}.`);
