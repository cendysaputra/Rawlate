import assert from 'node:assert/strict';
import test from 'node:test';

import { loadTs } from './load.mjs';

const { isInsecureRemoteUrl, isLocalHost, urlHost } = await loadTs('../src/lib/serverUrl.ts');

test('host of a server address', () => {
  assert.equal(urlHost('http://user:pw@Example.COM.:8000/x?y#z'), 'example.com');
  assert.equal(urlHost('http://[fd7a:115c::1]:8000'), 'fd7a:115c::1');
  assert.equal(urlHost('https://192.168.1.5'), '192.168.1.5');
});

test('own network addresses are local', () => {
  for (const host of [
    'localhost',
    'my-pc',
    '127.0.0.1',
    '10.0.0.2',
    '172.16.0.1',
    '172.31.255.255',
    '192.168.1.5',
    '169.254.1.1',
    '100.101.102.103',
    '::1',
    'fd7a:115c:a1e0::1',
    'fe80::1',
    '::ffff:192.168.1.5',
    'pc.local',
    'nas.lan',
    'box.home.arpa',
    'pc.tailnet-abc.ts.net',
  ]) {
    assert.equal(isLocalHost(host), true, host);
  }
  for (const host of ['', '8.8.8.8', '172.32.0.1', '100.128.0.1', '2001:db8::1', 'fc::1', 'example.com', 'local.example.com', '::ffff:8.8.8.8']) {
    assert.equal(isLocalHost(host), false, host);
  }
});

test('http to a public host needs a warning', () => {
  assert.equal(isInsecureRemoteUrl('http://backend.example.com'), true);
  assert.equal(isInsecureRemoteUrl('HTTP://203.0.113.5:8000'), true);
  assert.equal(isInsecureRemoteUrl('https://backend.example.com'), false);
  assert.equal(isInsecureRemoteUrl('http://192.168.1.5:8000'), false);
  assert.equal(isInsecureRemoteUrl('http://localhost:8000'), false);
  assert.equal(isInsecureRemoteUrl(''), false);
});
