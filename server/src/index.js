const http = require('http');
const fs = require('fs');
const path = require('path');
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

const app = express();
const adb = new AdbManager();

app.use(cors());
app.use(express.json({ limit: '4mb' }));
app.use(express.static(path.join(__dirname, '..', 'public')));

const storage = multer.diskStorage({
  destination: (_req, _file, cb) => cb(null, UPLOAD_DIR),
  filename: (_req, file, cb) => {
    const safe = path.basename(file.originalname).replace(/[^a-zA-Z0-9._-]/g, '_');
    cb(null, `${Date.now()}-${safe}`);
  },
});

const upload = multer({
  storage,
  limits: { fileSize: 1024 * 1024 * 1024 }, // up to 1GB APK
  fileFilter: (_req, file, cb) => {
    if (!file.originalname.toLowerCase().endsWith('.apk')) {
      return cb(new Error('.apk 파일만 업로드할 수 있습니다.'));
    }
    cb(null, true);
  },
});

// --- REST API ---

app.get('/api/status', async (_req, res) => {
  try {
    const status = await adb.getStatus();
    res.json({ ok: true, ...status });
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
      // Remove uploaded APK temp file after install to keep disk clean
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

wss.on('connection', async (ws) => {
  let streaming = true;
  let targetFps = 12;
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
    ts: Date.now(),
  });

  // Real ADB frame pump (when a real Android/Redroid device is connected)
  const pumpFrame = async () => {
    if (!streaming || ws.readyState !== ws.OPEN) return;
    if (adb.activeSerial && !inFlight) {
      inFlight = true;
      try {
        const png = await adb.captureScreenPng();
        if (ws.readyState === ws.OPEN) {
          ws.send(png, { binary: true });
        }
      } catch (_) {
        // Ignore transient capture errors
      } finally {
        inFlight = false;
      }
    }
    if (streaming && ws.readyState === ws.OPEN) {
      const intervalMs = Math.max(40, Math.round(1000 / Math.max(1, Math.min(30, targetFps))));
      setTimeout(pumpFrame, intervalMs);
    }
  };
  pumpFrame();

  ws.on('message', async (raw) => {
    try {
      const msg = JSON.parse(raw.toString());
      if (msg.type === 'ping') {
        sendJson({ type: 'pong', clientTs: msg.ts, serverTs: Date.now() });
      } else if (msg.type === 'config' && typeof msg.fps === 'number') {
        targetFps = Math.max(1, Math.min(30, msg.fps));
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

const os = require('os');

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

if (require.main === module) {
  server.listen(PORT, HOST, async () => {
    console.log('');
    console.log('======================================================');
    console.log('  DroidPlay Host Server 실행 완료!');
    console.log(`  PC 접속 주소:     http://localhost:${PORT}`);
    const lanIps = getLanIPv4Addresses();
    if (lanIps.length > 0) {
      for (const ip of lanIps) {
        console.log(`  iPhone 입력 주소: http://${ip}:${PORT}`);
      }
    }
    console.log(`  ADB 경로:         ${adb.adbBin}`);
    console.log('======================================================');

    // Auto-detect running local Android emulators (BlueStacks, LDPlayer, MuMu, Redroid)
    const devices = await adb.listDevices();
    if (devices.length === 0) {
      for (const target of ['127.0.0.1:5555', '127.0.0.1:5565', '127.0.0.1:7555', '127.0.0.1:16384']) {
        try {
          const res = await adb.connectTcp(target);
          if (res.connected) {
            console.log(`[DroidPlay] Android 에뮬레이터 자동 연결됨: ${target}`);
            break;
          }
        } catch (_) {}
      }
    } else {
      console.log(`[DroidPlay] Android 장치 연결됨: ${devices.map((d) => d.serial).join(', ')}`);
    }
  });
}

module.exports = { app, server, adb };
