const http = require('http');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const express = require('express');
const cors = require('cors');
const multer = require('multer');
const { WebSocketServer } = require('ws');
const { AdbManager } = require('./adbManager');
const { parseApkFile } = require('./apkParser');

const PORT = Number(process.env.PORT || 8787);
const HOST = process.env.HOST || '0.0.0.0';
const UPLOAD_DIR = path.join(__dirname, '..', 'uploads');
fs.mkdirSync(UPLOAD_DIR, { recursive: true });

// Optional PIN protection (automatically enabled when started in remote tunnel mode)
let activePin = (process.env.DROIDPLAY_PIN || '').trim();
const sessionSecret = crypto.randomBytes(32).toString('hex');
let publicRemoteUrl = null;

function computeTokenForPin(pin) {
  return crypto.createHmac('sha256', sessionSecret).update(`dp:${pin}`).digest('hex');
}

function parseCookies(cookieHeader) {
  const out = {};
  if (!cookieHeader) return out;
  for (const part of cookieHeader.split(';')) {
    const idx = part.indexOf('=');
    if (idx > 0) {
      out[part.slice(0, idx).trim()] = decodeURIComponent(part.slice(idx + 1).trim());
    }
  }
  return out;
}

function extractRequestToken(req) {
  const auth = req.headers.authorization || '';
  if (auth.startsWith('Bearer ')) return auth.slice(7).trim();
  if (req.headers['x-droidplay-token']) return String(req.headers['x-droidplay-token']).trim();
  const cookies = parseCookies(req.headers.cookie || '');
  if (cookies.dp_token) return cookies.dp_token;
  try {
    const u = new URL(req.url, 'http://localhost');
    const q = u.searchParams.get('token');
    if (q) return q;
  } catch (_) {}
  return '';
}

function isAuthorized(req) {
  if (!activePin) return true;
  const expected = computeTokenForPin(activePin);
  const supplied = extractRequestToken(req);
  if (!supplied || supplied.length !== expected.length) return false;
  return crypto.timingSafeEqual(Buffer.from(supplied), Buffer.from(expected));
}

function verifyPin(candidate) {
  if (!activePin) return true;
  const a = Buffer.from(String(candidate || '').trim());
  const b = Buffer.from(activePin);
  if (a.length !== b.length) return false;
  return crypto.timingSafeEqual(a, b);
}

const app = express();
const adb = new AdbManager();

app.use(cors());
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

// --- Auth Endpoints (public) ---

app.get('/api/auth/status', (req, res) => {
  res.json({
    ok: true,
    pinRequired: Boolean(activePin),
    authenticated: isAuthorized(req),
  });
});

app.post('/api/auth/login', (req, res) => {
  if (!activePin) {
    return res.json({ ok: true, pinRequired: false, token: '' });
  }
  const pin = req.body?.pin;
  if (!verifyPin(pin)) {
    return res.status(401).json({ ok: false, error: 'PIN 번호가 일치하지 않습니다.' });
  }
  const token = computeTokenForPin(activePin);
  res.setHeader('Set-Cookie', `dp_token=${token}; Path=/; HttpOnly; SameSite=Lax; Max-Age=604800`);
  res.json({ ok: true, pinRequired: true, token });
});

app.post('/api/auth/logout', (_req, res) => {
  res.setHeader('Set-Cookie', 'dp_token=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0');
  res.json({ ok: true });
});

// Protect all other /api/* endpoints when DROIDPLAY_PIN is set
app.use('/api', (req, res, next) => {
  if (isAuthorized(req)) return next();
  res.status(401).json({ ok: false, error: '접속 PIN 인증이 필요합니다.', authRequired: true });
});

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 },
  fileFilter: (_req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.apk')) {
      return cb(new Error('.apk 파일만 업로드할 수 있습니다.'));
    }
    cb(null, true);
  },
});

// --- Protected REST API ---

app.get('/api/status', async (_req, res) => {
  try {
    const status = await adb.getStatus();
    res.json({
      ok: true,
      ...status,
      pinProtected: Boolean(activePin),
      remoteUrl: publicRemoteUrl,
    });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

app.post('/api/adb/connect', async (req, res) => {
  try {
    const result = await adb.connectTcp(req.body?.address);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/adb/disconnect', async (req, res) => {
  try {
    const result = await adb.disconnectTcp(req.body?.address);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.get('/api/apps', async (_req, res) => {
  try {
    const apps = await adb.listApps();
    const status = await adb.getStatus();
    res.json({ ok: true, mode: status.mode, apps, activeApp: status.activeApp });
  } catch (err) {
    res.status(500).json({ ok: false, error: err.message });
  }
});

// Chunked APK upload sessions & async install jobs (bypasses Cloudflare 100MB / 100s limits)
const uploadSessions = new Map();
const installJobs = new Map();
const CHUNK_SIZE_BYTES = 12 * 1024 * 1024; // 12 MB per chunk

app.post('/api/apk/upload/init', (req, res) => {
  const originalName = String(req.body?.filename || '').trim();
  const sizeBytes = Number(req.body?.sizeBytes || 0);
  if (!originalName || !originalName.toLowerCase().endsWith('.apk')) {
    return res.status(400).json({ ok: false, error: '.apk 파일만 업로드할 수 있습니다.' });
  }
  const uploadId = crypto.randomBytes(12).toString('hex');
  const safe = path.basename(originalName).replace(/[^a-zA-Z0-9._-]/g, '_');
  const filePath = path.join(UPLOAD_DIR, `chunked-${uploadId}-${safe}`);
  fs.writeFileSync(filePath, Buffer.alloc(0));

  uploadSessions.set(uploadId, {
    uploadId,
    originalName,
    filePath,
    sizeBytes,
    receivedBytes: 0,
    nextIndex: 0,
    createdAt: Date.now(),
  });

  res.json({ ok: true, uploadId, chunkSize: CHUNK_SIZE_BYTES });
});

app.post(
  '/api/apk/upload/:uploadId/chunk',
  express.raw({ type: '*/*', limit: '25mb' }),
  (req, res) => {
    const session = uploadSessions.get(req.params.uploadId);
    if (!session) {
      return res.status(404).json({ ok: false, error: '업로드 세션을 찾을 수 없습니다.' });
    }
    const index = Number(req.query.index ?? session.nextIndex);
    if (!Buffer.isBuffer(req.body) || req.body.length === 0) {
      return res.status(400).json({ ok: false, error: '빈 청크 데이터입니다.' });
    }
    // Idempotent retry handling if client re-sends the previous chunk after a network drop
    if (index === session.nextIndex - 1) {
      return res.json({ ok: true, receivedBytes: session.receivedBytes, nextIndex: session.nextIndex });
    }
    if (index !== session.nextIndex) {
      return res.status(409).json({
        ok: false,
        error: `청크 순서 불일치 (기대: ${session.nextIndex}, 수신: ${index})`,
      });
    }

    try {
      fs.appendFileSync(session.filePath, req.body);
      session.receivedBytes += req.body.length;
      session.nextIndex += 1;
      res.json({ ok: true, receivedBytes: session.receivedBytes, nextIndex: session.nextIndex });
    } catch (err) {
      res.status(500).json({ ok: false, error: err.message });
    }
  }
);

app.post('/api/apk/upload/:uploadId/finish', (req, res) => {
  const session = uploadSessions.get(req.params.uploadId);
  if (!session) {
    return res.status(404).json({ ok: false, error: '업로드 세션을 찾을 수 없습니다.' });
  }
  uploadSessions.delete(req.params.uploadId);

  const jobId = crypto.randomBytes(10).toString('hex');
  const job = {
    jobId,
    status: 'parsing',
    message: 'APK 패키지 구조 및 ABI 분석 중…',
    createdAt: Date.now(),
  };
  installJobs.set(jobId, job);

  // Run parse + adb install asynchronously so Cloudflare never hits its 100s HTTP timeout
  (async () => {
    try {
      const apkMeta = await parseApkFile(session.filePath, session.originalName);
      job.status = 'installing';
      job.message = `${apkMeta.appName} Android에 설치 중… (큰 게임은 1~2분 걸릴 수 있습니다)`;
      const installResult = await adb.installApk(session.filePath, apkMeta);
      job.status = 'done';
      job.result = {
        ok: true,
        mode: installResult.mode,
        output: installResult.output,
        apk: apkMeta,
        app: installResult.app,
      };
    } catch (err) {
      job.status = 'error';
      job.error = err.message || 'APK 설치 중 오류가 발생했습니다.';
    } finally {
      fs.unlink(session.filePath, () => {});
    }
  })();

  res.json({ ok: true, jobId });
});

app.get('/api/apk/install-jobs/:jobId', (req, res) => {
  const job = installJobs.get(req.params.jobId);
  if (!job) {
    return res.status(404).json({ ok: false, error: '설치 작업 정보를 찾을 수 없습니다.' });
  }
  if (job.status === 'done') {
    return res.json({ ok: true, status: 'done', ...job.result });
  }
  if (job.status === 'error') {
    return res.json({ ok: false, status: 'error', error: job.error });
  }
  return res.json({ ok: true, status: job.status, message: job.message });
});

app.post('/api/apk/install', (req, res) => {
  upload.single('apk')(req, res, async (uploadErr) => {
    if (uploadErr) {
      return res.status(400).json({ ok: false, error: uploadErr.message });
    }
    if (!req.file) {
      return res.status(400).json({ ok: false, error: 'APK 파일이 첨부되지 않았습니다.' });
    }

    const filePath = req.file.path;
    try {
      const apkMeta = await parseApkFile(filePath, req.file.originalname);
      const installResult = await adb.installApk(filePath, apkMeta);
      res.json({
        ok: true,
        mode: installResult.mode,
        output: installResult.output,
        apk: apkMeta,
        app: installResult.app,
      });
    } catch (err) {
      res.status(400).json({ ok: false, error: err.message });
    } finally {
      fs.unlink(filePath, () => {});
    }
  });
});

app.post('/api/apps/:packageName/launch', async (req, res) => {
  try {
    const result = await adb.launchApp(req.params.packageName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/apps/:packageName/stop', async (req, res) => {
  try {
    const result = await adb.stopApp(req.params.packageName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.delete('/api/apps/:packageName', async (req, res) => {
  try {
    const result = await adb.uninstallApp(req.params.packageName);
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

app.post('/api/input', async (req, res) => {
  try {
    const result = await adb.sendInput(req.body || {});
    res.json({ ok: true, ...result });
  } catch (err) {
    res.status(400).json({ ok: false, error: err.message });
  }
});

// --- HTTP + WebSocket Server ---

const server = http.createServer(app);
const wss = new WebSocketServer({ server, path: '/ws/stream' });

wss.on('connection', async (ws, req) => {
  if (!isAuthorized(req)) {
    ws.close(4401, 'Unauthorized');
    return;
  }

  let streaming = true;
  let targetFps = 15;
  let streamQuality = 'mobile'; // 'mobile' | 'hd' | 'png'
  let inFlight = false;

  const sendJson = (obj) => {
    if (ws.readyState === ws.OPEN) {
      ws.send(JSON.stringify(obj));
    }
  };

  const status = await adb.getStatus();
  sendJson({
    type: 'hello',
    mode: status.mode,
    screenSize: status.screenSize,
    activeApp: status.activeApp,
    quality: streamQuality,
    ts: Date.now(),
  });

  const pumpFrame = async () => {
    if (!streaming || ws.readyState !== ws.OPEN) return;
    if (adb.activeSerial && !inFlight) {
      inFlight = true;
      try {
        const frame = await adb.captureFrame(streamQuality);
        if (ws.readyState === ws.OPEN) {
          ws.send(frame, { binary: true });
        }
      } catch (_) {
        // Ignore transient capture errors
      } finally {
        inFlight = false;
      }
    }
    if (streaming && ws.readyState === ws.OPEN) {
      const intervalMs = Math.max(33, Math.round(1000 / Math.max(1, Math.min(30, targetFps))));
      setTimeout(pumpFrame, intervalMs);
    }
  };
  pumpFrame();

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping') {
        sendJson({ type: 'pong', clientTs: msg.ts, serverTs: Date.now() });
      } else if (msg.type === 'config') {
        if (typeof msg.fps === 'number') {
          targetFps = Math.max(1, Math.min(30, msg.fps));
        }
        if (['mobile', 'hd', 'png'].includes(msg.quality)) {
          streamQuality = msg.quality;
        }
      } else if (msg.type === 'tap' || msg.type === 'swipe' || msg.type === 'key') {
        const r = await adb.sendInput(msg);
        sendJson({ type: 'input_ack', event: msg.type, mode: r.mode, ts: Date.now() });
      } else if (msg.type === 'launch' && msg.packageName) {
        try {
          const r = await adb.launchApp(msg.packageName);
          sendJson({ type: 'launch_result', ok: true, mode: r.mode, app: r.app });
        } catch (err) {
          sendJson({ type: 'launch_result', ok: false, error: err.message });
        }
      } else if (msg.type === 'stop') {
        await adb.stopApp(msg.packageName || adb.activeApp?.packageName);
        sendJson({ type: 'stop_result', ok: true });
      }
    } catch (_) {
      // Ignore malformed messages
    }
  });

  ws.on('close', () => {
    streaming = false;
  });
});

function getLanIPv4Addresses() {
  const nets = os.networkInterfaces();
  const ips = [];
  for (const name of Object.keys(nets)) {
    for (const net of nets[name] || []) {
      if (net.family === 'IPv4' && !net.internal) {
        ips.push(net.address);
      }
    }
  }
  return ips;
}

async function autoConnectEmulators() {
  const devices = await adb.listDevices();
  if (devices.length === 0) {
    for (const target of ['127.0.0.1:5555', '127.0.0.1:5565', '127.0.0.1:5575', '127.0.0.1:7555', '127.0.0.1:16384']) {
      try {
        const res = await adb.connectTcp(target);
        if (res.connected) {
          console.log(`[DroidPlay] Android 에뮬레이터 자동 연결됨: ${target}`);
          return target;
        }
      } catch (_) {}
    }
    return null;
  }
  console.log(`[DroidPlay] Android 장치 연결됨: ${devices.map((d) => d.serial).join(', ')}`);
  return devices[0].serial;
}

function setPin(pin) {
  activePin = String(pin || '').trim();
}

function setRemoteUrl(url) {
  publicRemoteUrl = url || null;
}

function startServer(port = PORT, host = HOST) {
  return new Promise((resolve, reject) => {
    server.once('error', (err) => {
      if (err.code === 'EADDRINUSE') {
        console.error('');
        console.error(`[오류] 포트 ${port}이(가) 이미 사용 중입니다!`);
        console.error('이전에 켜둔 검은 DroidPlay CMD 창을 먼저 닫고 다시 실행해 주세요.');
        console.error('');
        process.exit(1);
      }
      reject(err);
    });
    server.listen(port, host, async () => {
      console.log('');
      console.log('======================================================');
      console.log('  DroidPlay Host Server 실행 완료!');
      console.log(`  PC 접속 주소:     http://localhost:${port}`);
      for (const ip of getLanIPv4Addresses()) {
        console.log(`  집 Wi-Fi 주소:    http://${ip}:${port}`);
      }
      console.log(`  ADB 경로:         ${adb.adbBin}`);
      if (activePin) {
        console.log(`  보안 PIN 잠금:    활성화됨 (${activePin})`);
      }
      console.log('======================================================');
      await autoConnectEmulators();
      resolve(server);
    });
  });
}

if (require.main === module) {
  startServer(PORT, HOST);
}

module.exports = {
  app,
  server,
  adb,
  startServer,
  setPin,
  setRemoteUrl,
  autoConnectEmulators,
};
