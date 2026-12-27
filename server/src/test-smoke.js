const assert = require('assert');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFileSync } = require('child_process');
const WebSocket = require('ws');
const { server, setPin } = require('./index');

function createSampleApk(targetPath) {
  // Build a real ZIP archive with APK structure (AndroidManifest.xml, classes.dex, lib/arm64-v8a/libgame.so)
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'apk-test-'));
  fs.writeFileSync(path.join(tmpDir, 'AndroidManifest.xml'), 'dummy-manifest');
  fs.writeFileSync(path.join(tmpDir, 'classes.dex'), 'dex\n035\0');
  fs.mkdirSync(path.join(tmpDir, 'lib', 'arm64-v8a'), { recursive: true });
  fs.writeFileSync(path.join(tmpDir, 'lib', 'arm64-v8a', 'libgame.so'), 'ELF');

  execFileSync(
    'python3',
    [
      '-c',
      `import zipfile, os, sys
src, dst = sys.argv[1], sys.argv[2]
with zipfile.ZipFile(dst, 'w', zipfile.ZIP_DEFLATED) as zf:
    for root, _, files in os.walk(src):
        for f in files:
            p = os.path.join(root, f)
            zf.write(p, os.path.relpath(p, src))`,
      tmpDir,
      targetPath,
    ],
    { stdio: 'pipe' }
  );
  fs.rmSync(tmpDir, { recursive: true, force: true });
}

async function run() {
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const { port } = server.address();
  const base = `http://127.0.0.1:${port}`;
  console.log(`[test] Server booted on ${base}`);

  try {
    // 1. Status & apps
    const status = await fetch(`${base}/api/status`).then((r) => r.json());
    assert.strictEqual(status.ok, true);
    assert.ok(['adb', 'demo'].includes(status.mode));
    console.log(`[test] /api/status OK (mode=${status.mode})`);

    const appsBefore = await fetch(`${base}/api/apps`).then((r) => r.json());
    assert.strictEqual(appsBefore.ok, true);
    assert.ok(Array.isArray(appsBefore.apps));

    // 2. Upload & install sample APK
    const sampleApkPath = path.join(os.tmpdir(), `GalaxyQuest-${Date.now()}.apk`);
    createSampleApk(sampleApkPath);
    const form = new FormData();
    const apkBytes = fs.readFileSync(sampleApkPath);
    form.append('apk', new Blob([apkBytes], { type: 'application/vnd.android.package-archive' }), 'GalaxyQuest.apk');

    const installRes = await fetch(`${base}/api/apk/install`, {
      method: 'POST',
      body: form,
    }).then((r) => r.json());
    fs.unlinkSync(sampleApkPath);

    assert.strictEqual(installRes.ok, true, `Install failed: ${JSON.stringify(installRes)}`);
    assert.strictEqual(installRes.apk.hasManifest, true);
    assert.strictEqual(installRes.apk.dexCount, 1);
    assert.ok(installRes.apk.abis.includes('arm64-v8a'), 'Expected arm64-v8a ABI');
    const pkg = installRes.app.packageName;
    console.log(`[test] /api/apk/install OK (pkg=${pkg}, abis=${installRes.apk.abis.join(',')})`);

    // 3. Reject non-APK upload
    const badForm = new FormData();
    badForm.append('apk', new Blob(['hello']), 'not-an-app.txt');
    const badRes = await fetch(`${base}/api/apk/install`, { method: 'POST', body: badForm });
    assert.strictEqual(badRes.status, 400);
    console.log('[test] Reject non-APK upload OK');

    // 4. Launch app
    const launchRes = await fetch(`${base}/api/apps/${encodeURIComponent(pkg)}/launch`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.strictEqual(launchRes.ok, true);
    assert.strictEqual(launchRes.app.packageName, pkg);
    console.log('[test] /api/apps/:pkg/launch OK');

    // 5. WebSocket stream hello + ping/pong + key input ack
    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/stream`);
      let gotHello = false;
      let gotPong = false;
      let gotAck = false;
      const timer = setTimeout(() => reject(new Error('WS timeout')), 5000);

      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'hello') {
          gotHello = true;
          ws.send(JSON.stringify({ type: 'ping', ts: Date.now() }));
          ws.send(JSON.stringify({ type: 'key', key: 'A' }));
        } else if (msg.type === 'pong') {
          gotPong = true;
        } else if (msg.type === 'input_ack') {
          gotAck = true;
        }
        if (gotHello && gotPong && gotAck) {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    console.log('[test] WebSocket /ws/stream hello + ping/pong + input_ack OK');

    // 6. Stop & uninstall sample app to keep catalog clean
    const stopRes = await fetch(`${base}/api/apps/${encodeURIComponent(pkg)}/stop`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.strictEqual(stopRes.ok, true);

    const delRes = await fetch(`${base}/api/apps/${encodeURIComponent(pkg)}`, {
      method: 'DELETE',
    }).then((r) => r.json());
    assert.strictEqual(delRes.ok, true);
    console.log('[test] Stop & uninstall cleanup OK');

    // 7. PIN protection for external remote tunnel mode
    setPin('246810');
    const blockedStatus = await fetch(`${base}/api/status`);
    assert.strictEqual(blockedStatus.status, 401);

    const wrongLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '000000' }),
    });
    assert.strictEqual(wrongLogin.status, 401);

    const okLogin = await fetch(`${base}/api/auth/login`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ pin: '246810' }),
    }).then((r) => r.json());
    assert.strictEqual(okLogin.ok, true);
    assert.ok(okLogin.token && okLogin.token.length >= 32);

    const authedStatus = await fetch(`${base}/api/status`, {
      headers: { Authorization: `Bearer ${okLogin.token}` },
    }).then((r) => r.json());
    assert.strictEqual(authedStatus.ok, true);
    assert.strictEqual(authedStatus.pinProtected, true);

    await new Promise((resolve, reject) => {
      const ws = new WebSocket(`ws://127.0.0.1:${port}/ws/stream?token=${encodeURIComponent(okLogin.token)}`);
      const timer = setTimeout(() => reject(new Error('Authed WS timeout')), 5000);
      ws.on('message', (data) => {
        const msg = JSON.parse(data.toString());
        if (msg.type === 'hello') {
          clearTimeout(timer);
          ws.close();
          resolve();
        }
      });
      ws.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
    setPin('');
    console.log('[test] PIN lock + token login + authenticated WS OK');

    // 8. Chunked upload + idempotent retry + async install job polling
    const chunkedApkPath = path.join(os.tmpdir(), `ChunkedRPG-${Date.now()}.apk`);
    createSampleApk(chunkedApkPath);
    const fullBytes = fs.readFileSync(chunkedApkPath);
    fs.unlinkSync(chunkedApkPath);

    const init = await fetch(`${base}/api/apk/upload/init`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ filename: 'ChunkedRPG.apk', sizeBytes: fullBytes.length }),
    }).then((r) => r.json());
    assert.strictEqual(init.ok, true);

    const mid = Math.floor(fullBytes.length / 2);
    const part0 = fullBytes.subarray(0, mid);
    const part1 = fullBytes.subarray(mid);

    const c0 = await fetch(`${base}/api/apk/upload/${init.uploadId}/chunk?index=0`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part0,
    }).then((r) => r.json());
    assert.strictEqual(c0.ok, true);

    // Retry chunk 0 (idempotency test)
    const c0Retry = await fetch(`${base}/api/apk/upload/${init.uploadId}/chunk?index=0`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part0,
    }).then((r) => r.json());
    assert.strictEqual(c0Retry.ok, true);
    assert.strictEqual(c0Retry.receivedBytes, part0.length);

    const c1 = await fetch(`${base}/api/apk/upload/${init.uploadId}/chunk?index=1`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/octet-stream' },
      body: part1,
    }).then((r) => r.json());
    assert.strictEqual(c1.ok, true);
    assert.strictEqual(c1.receivedBytes, fullBytes.length);

    const fin = await fetch(`${base}/api/apk/upload/${init.uploadId}/finish`, {
      method: 'POST',
    }).then((r) => r.json());
    assert.strictEqual(fin.ok, true);
    assert.ok(fin.jobId);

    let jobDone = null;
    for (let i = 0; i < 30; i++) {
      await new Promise((r) => setTimeout(r, 100));
      const j = await fetch(`${base}/api/apk/install-jobs/${fin.jobId}`).then((r) => r.json());
      if (j.status === 'done') {
        jobDone = j;
        break;
      }
      assert.notStrictEqual(j.status, 'error', `Chunked install failed: ${j.error}`);
    }
    assert.ok(jobDone && jobDone.ok, 'Expected chunked install job to complete');
    assert.strictEqual(jobDone.apk.hasManifest, true);
    await fetch(`${base}/api/apps/${encodeURIComponent(jobDone.app.packageName)}`, { method: 'DELETE' });
    console.log('[test] Chunked upload + retry + async install job OK');

    console.log('ALL TESTS PASSED');
  } finally {
    server.close();
  }
}

run().catch((err) => {
  console.error('TEST FAILED:', err);
  process.exit(1);
});
