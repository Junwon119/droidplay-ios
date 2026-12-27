const fs = require('fs');
const path = require('path');
const { execFile, spawn } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

const DATA_FILE = path.join(__dirname, '..', 'uploads', 'installed-apps.json');

function resolveAdbBinary() {
  const isWin = process.platform === 'win32';
  const localAppData = process.env.LOCALAPPDATA || '';
  const programFiles = process.env.ProgramFiles || 'C:\\Program Files';
  const programFilesX86 = process.env['ProgramFiles(x86)'] || 'C:\\Program Files (x86)';

  const candidates = [
    process.env.ADB_PATH,
    ...(isWin
      ? [
          path.join(__dirname, '..', 'platform-tools', 'adb.exe'),
          path.join(localAppData, 'Android', 'Sdk', 'platform-tools', 'adb.exe'),
          path.join(programFiles, 'BlueStacks_nxt', 'HD-Adb.exe'),
          path.join(programFiles, 'BlueStacks', 'HD-Adb.exe'),
          'C:\\LDPlayer\\LDPlayer9\\adb.exe',
          'C:\\LDPlayer\\LDPlayer4.0\\adb.exe',
          path.join(programFiles, 'Netease', 'MuMuPlayerGlobal-12.0', 'shell', 'adb.exe'),
          path.join(programFiles, 'Netease', 'MuMu Player 12', 'shell', 'adb.exe'),
          path.join(programFilesX86, 'Nox', 'bin', 'nox_adb.exe'),
          'adb.exe',
        ]
      : ['/opt/android-sdk/platform-tools/adb', '/usr/bin/adb']),
    'adb',
  ].filter(Boolean);

  for (const c of candidates) {
    if (c === 'adb' || c === 'adb.exe' || fs.existsSync(c)) return c;
  }
  return isWin ? 'adb.exe' : 'adb';
}

class AdbManager {
  constructor() {
    this.adbBin = resolveAdbBinary();
    this.activeSerial = null;
    this.screenSize = { width: 1280, height: 720 };
    this.activeApp = null;
    this.demoApps = this._loadDemoApps();
  }

  _loadDemoApps() {
    try {
      if (fs.existsSync(DATA_FILE)) {
        const parsed = JSON.parse(fs.readFileSync(DATA_FILE, 'utf8'));
        if (Array.isArray(parsed) && parsed.length > 0) return parsed;
      }
    } catch (_) {
      // Fallback to default seed apps
    }
    return [
      {
        packageName: 'com.droidplay.neonrunner',
        appName: 'Neon Circuit Runner',
        versionName: '2.4.1',
        sizeBytes: 48234496,
        abis: ['arm64-v8a'],
        installedAt: new Date().toISOString(),
        source: 'builtin-demo',
        genre: 'Arcade',
        accent: '#22c55e',
      },
      {
        packageName: 'com.droidplay.starforge',
        appName: 'Starforge Tactics',
        versionName: '1.8.0',
        sizeBytes: 112197632,
        abis: ['arm64-v8a', 'x86_64'],
        installedAt: new Date().toISOString(),
        source: 'builtin-demo',
        genre: 'Action',
        accent: '#f59e0b',
      },
    ];
  }

  _saveDemoApps() {
    try {
      fs.mkdirSync(path.dirname(DATA_FILE), { recursive: true });
      fs.writeFileSync(DATA_FILE, JSON.stringify(this.demoApps, null, 2));
    } catch (err) {
      console.error('Failed to persist demo app catalog:', err.message);
    }
  }

  async _runAdb(args, opts = {}) {
    const fullArgs = this.activeSerial && !opts.noSerial
      ? ['-s', this.activeSerial, ...args]
      : args;
    return execFileAsync(this.adbBin, fullArgs, {
      timeout: opts.timeout || 30000,
      maxBuffer: opts.maxBuffer || 16 * 1024 * 1024,
      encoding: opts.encoding ?? 'utf8',
    });
  }

  async listDevices() {
    try {
      const { stdout } = await this._runAdb(['devices', '-l'], {
        noSerial: true,
        timeout: 5000,
      });
      const lines = stdout
        .split('\n')
        .map((l) => l.trim())
        .filter((l) => l && !l.startsWith('List of devices') && !l.startsWith('*'));

      const devices = lines
        .map((line) => {
          const parts = line.split(/\s+/);
          const serial = parts[0];
          const state = parts[1] || 'unknown';
          const modelMatch = line.match(/model:([^\s]+)/);
          return {
            serial,
            state,
            model: modelMatch ? modelMatch[1].replace(/_/g, ' ') : 'Android Device',
          };
        })
        .filter((d) => d.state === 'device');

      if (devices.length > 0) {
        if (!this.activeSerial || !devices.some((d) => d.serial === this.activeSerial)) {
          this.activeSerial = devices[0].serial;
          await this.refreshScreenSize();
        }
      } else {
        this.activeSerial = null;
      }
      return devices;
    } catch (_) {
      this.activeSerial = null;
      return [];
    }
  }

  async connectTcp(address) {
    const cleaned = String(address || '').trim();
    if (!/^[a-zA-Z0-9._-]+(:\d{1,5})?$/.test(cleaned)) {
      throw new Error('올바른 호스트:포트 형식을 입력하세요 (예: 127.0.0.1:5555)');
    }
    const target = cleaned.includes(':') ? cleaned : `${cleaned}:5555`;
    const { stdout, stderr } = await this._runAdb(['connect', target], {
      noSerial: true,
      timeout: 10000,
    });
    const out = `${stdout}\n${stderr}`.trim();
    const devices = await this.listDevices();
    const connected = devices.some((d) => d.serial === target);
    if (connected) {
      this.activeSerial = target;
      await this.refreshScreenSize();
    }
    return { target, output: out, connected, devices };
  }

  async disconnectTcp(address) {
    const args = address ? ['disconnect', address] : ['disconnect'];
    await this._runAdb(args, { noSerial: true, timeout: 5000 }).catch(() => {});
    await this.listDevices();
    return { connected: Boolean(this.activeSerial) };
  }

  async refreshScreenSize() {
    if (!this.activeSerial) {
      this.screenSize = { width: 1280, height: 720 };
      return this.screenSize;
    }
    try {
      const { stdout } = await this._runAdb(['shell', 'wm', 'size'], { timeout: 5000 });
      const m = stdout.match(/(\d+)x(\d+)/);
      if (m) {
        this.screenSize = { width: parseInt(m[1], 10), height: parseInt(m[2], 10) };
      }
    } catch (_) {
      // keep default
    }
    return this.screenSize;
  }

  async getStatus() {
    const devices = await this.listDevices();
    const mode = this.activeSerial ? 'adb' : 'demo';
    return {
      mode,
      adbBinary: this.adbBin,
      activeSerial: this.activeSerial,
      devices,
      screenSize: this.screenSize,
      activeApp: this.activeApp,
    };
  }

  async listApps() {
    const devices = await this.listDevices();
    if (devices.length > 0 && this.activeSerial) {
      try {
        const { stdout } = await this._runAdb(['shell', 'pm', 'list', 'packages', '-3'], {
          timeout: 10000,
        });
        const pkgs = stdout
          .split('\n')
          .map((l) => l.replace(/^package:/, '').trim())
          .filter(Boolean);

        return pkgs.map((pkg) => {
          const cached = this.demoApps.find((a) => a.packageName === pkg);
          return {
            packageName: pkg,
            appName: cached ? cached.appName : pkg.split('.').pop(),
            versionName: cached ? cached.versionName : 'Android',
            sizeBytes: cached ? cached.sizeBytes : 0,
            abis: cached ? cached.abis : ['device'],
            installedAt: cached ? cached.installedAt : new Date().toISOString(),
            source: 'adb-device',
            genre: 'Android APK',
            accent: '#22c55e',
          };
        });
      } catch (err) {
        console.error('ADB pm list packages error:', err.message);
      }
    }
    return this.demoApps;
  }

  async installApk(filePath, apkMeta) {
    const devices = await this.listDevices();
    if (devices.length > 0 && this.activeSerial) {
      const { stdout, stderr } = await this._runAdb(['install', '-r', '-g', filePath], {
        timeout: 360000,
      });
      const out = `${stdout}\n${stderr}`.trim();
      if (!/Success/i.test(out)) {
        throw new Error(`ADB APK 설치 실패: ${out}`);
      }
      // Cache pretty metadata for UI display
      this._upsertLocalCatalog(apkMeta, 'adb-device');
      return {
        mode: 'adb',
        output: out,
        app: apkMeta,
      };
    }

    // No physical/Redroid Android device attached yet: register in virtual demo container
    const record = this._upsertLocalCatalog(apkMeta, 'apk-demo');
    return {
      mode: 'demo',
      output:
        '실제 ADB 장치가 연결되어 있지 않아 가상 Android 데모 런타임에 등록되었습니다. (Docker Redroid 또는 ADB 연결 시 동일 APK가 실제 Android에 즉시 설치됩니다)',
      app: record,
    };
  }

  _upsertLocalCatalog(apkMeta, source) {
    const palette = ['#22c55e', '#f59e0b', '#38bdf8', '#f97316', '#14b8a6'];
    const accent = palette[Math.abs(apkMeta.packageName.length) % palette.length];
    const record = {
      packageName: apkMeta.packageName,
      appName: apkMeta.appName,
      versionName: apkMeta.versionName || '1.0.0',
      versionCode: apkMeta.versionCode || '1',
      minSdk: apkMeta.minSdk || '24',
      targetSdk: apkMeta.targetSdk || '34',
      abis: apkMeta.abis || ['arm64-v8a'],
      sizeBytes: apkMeta.sizeBytes || 0,
      sha256: apkMeta.sha256 || '',
      installedAt: new Date().toISOString(),
      source,
      genre: 'Installed APK',
      accent,
    };
    const idx = this.demoApps.findIndex((a) => a.packageName === record.packageName);
    if (idx >= 0) {
      this.demoApps[idx] = record;
    } else {
      this.demoApps.unshift(record);
    }
    this._saveDemoApps();
    return record;
  }

  async uninstallApp(packageName) {
    if (!/^[a-zA-Z0-9._-]+$/.test(packageName)) {
      throw new Error('유효하지 않은 패키지 이름입니다.');
    }
    const devices = await this.listDevices();
    if (devices.length > 0 && this.activeSerial) {
      const { stdout, stderr } = await this._runAdb(['uninstall', packageName], {
        timeout: 30000,
      });
      const out = `${stdout}\n${stderr}`.trim();
      this.demoApps = this.demoApps.filter((a) => a.packageName !== packageName);
      this._saveDemoApps();
      if (this.activeApp && this.activeApp.packageName === packageName) {
        this.activeApp = null;
      }
      return { mode: 'adb', output: out };
    }

    this.demoApps = this.demoApps.filter((a) => a.packageName !== packageName);
    this._saveDemoApps();
    if (this.activeApp && this.activeApp.packageName === packageName) {
      this.activeApp = null;
    }
    return { mode: 'demo', output: 'Success (demo runtime)' };
  }

  async launchApp(packageName) {
    if (!/^[a-zA-Z0-9._-]+$/.test(packageName)) {
      throw new Error('유효하지 않은 패키지 이름입니다.');
    }
    const apps = await this.listApps();
    const targetApp = apps.find((a) => a.packageName === packageName) || {
      packageName,
      appName: packageName.split('.').pop(),
      versionName: '1.0',
      accent: '#22c55e',
    };

    const devices = await this.listDevices();
    if (devices.length > 0 && this.activeSerial) {
      await this._runAdb(
        ['shell', 'monkey', '-p', packageName, '-c', 'android.intent.category.LAUNCHER', '1'],
        { timeout: 15000 }
      );
      this.activeApp = targetApp;
      return { mode: 'adb', app: targetApp };
    }

    this.activeApp = targetApp;
    return { mode: 'demo', app: targetApp };
  }

  async stopApp(packageName) {
    if (this.activeSerial && packageName && /^[a-zA-Z0-9._-]+$/.test(packageName)) {
      await this._runAdb(['shell', 'am', 'force-stop', packageName], {
        timeout: 10000,
      }).catch(() => {});
    }
    this.activeApp = null;
    return { stopped: true };
  }

  async sendInput(event) {
    if (!this.activeSerial) {
      // Demo mode handles input client-side + echoes ack
      return { mode: 'demo', handled: true };
    }

    const w = this.screenSize.width || 1280;
    const h = this.screenSize.height || 720;

    if (event.type === 'tap') {
      const x = Math.round(Math.max(0, Math.min(1, Number(event.nx) || 0)) * w);
      const y = Math.round(Math.max(0, Math.min(1, Number(event.ny) || 0)) * h);
      await this._runAdb(['shell', 'input', 'tap', String(x), String(y)], { timeout: 3000 });
    } else if (event.type === 'swipe') {
      const x1 = Math.round(Math.max(0, Math.min(1, Number(event.nx1) || 0)) * w);
      const y1 = Math.round(Math.max(0, Math.min(1, Number(event.ny1) || 0)) * h);
      const x2 = Math.round(Math.max(0, Math.min(1, Number(event.nx2) || 0)) * w);
      const y2 = Math.round(Math.max(0, Math.min(1, Number(event.ny2) || 0)) * h);
      const duration = Math.max(50, Math.min(2000, Math.round(Number(event.durationMs) || 180)));
      await this._runAdb(
        ['shell', 'input', 'swipe', String(x1), String(y1), String(x2), String(y2), String(duration)],
        { timeout: 5000 }
      );
    } else if (event.type === 'key') {
      const keyMap = {
        BACK: '4',
        HOME: '3',
        RECENTS: '187',
        UP: '19',
        DOWN: '20',
        LEFT: '21',
        RIGHT: '22',
        A: '96',
        B: '97',
        X: '99',
        Y: '100',
        L1: '102',
        R1: '103',
        START: '108',
      };
      const code = keyMap[String(event.key || '').toUpperCase()];
      if (code) {
        await this._runAdb(['shell', 'input', 'keyevent', code], { timeout: 3000 });
      }
    }
    return { mode: 'adb', handled: true };
  }

  _spawnAdbBinary(args, timeoutMs = 4000) {
    return new Promise((resolve, reject) => {
      if (!this.activeSerial) {
        return reject(new Error('No ADB device connected'));
      }
      const proc = spawn(this.adbBin, ['-s', this.activeSerial, ...args]);
      const chunks = [];
      let errText = '';
      const timer = setTimeout(() => {
        proc.kill('SIGKILL');
        reject(new Error('screencap timeout'));
      }, timeoutMs);

      proc.stdout.on('data', (d) => chunks.push(d));
      proc.stderr.on('data', (d) => {
        errText += d.toString();
      });
      proc.on('close', (code) => {
        clearTimeout(timer);
        if (code !== 0 || chunks.length === 0) {
          return reject(new Error(errText || `screencap exited ${code}`));
        }
        resolve(Buffer.concat(chunks));
      });
      proc.on('error', (err) => {
        clearTimeout(timer);
        reject(err);
      });
    });
  }

  captureScreenPng() {
    return this._spawnAdbBinary(['exec-out', 'screencap', '-p'], 4000);
  }

  async captureFrame(quality = 'mobile') {
    let sharpLib = null;
    try {
      sharpLib = require('sharp');
    } catch (_) {
      sharpLib = null;
    }

    if (quality === 'png' || !sharpLib) {
      return this.captureScreenPng();
    }

    const maxWidth = quality === 'hd' ? 1280 : 960;
    const jpegQuality = quality === 'hd' ? 76 : 60;

    // Fast path: raw uncompressed RGBA framebuffer avoids slow Android-side PNG compression
    if (this._rawScreencapSupported !== false) {
      try {
        const raw = await this._spawnAdbBinary(['exec-out', 'screencap'], 3500);
        if (raw.length >= 16) {
          const width = raw.readUInt32LE(0);
          const height = raw.readUInt32LE(4);
          const format = raw.readUInt32LE(8);
          const pixelBytes = width * height * 4;
          const headerLen = raw.length - pixelBytes;

          if (
            width > 0 &&
            width <= 4096 &&
            height > 0 &&
            height <= 4096 &&
            (format === 1 || format === 2) &&
            (headerLen === 12 || headerLen === 16)
          ) {
            this.screenSize = { width, height };
            const pixels = raw.subarray(headerLen, headerLen + pixelBytes);
            return await sharpLib(pixels, {
              raw: { width, height, channels: 4 },
            })
              .resize({ width: maxWidth, withoutEnlargement: true })
              .jpeg({ quality: jpegQuality, mozjpeg: false })
              .toBuffer();
          }
        }
        this._rawScreencapSupported = false;
      } catch (_) {
        this._rawScreencapSupported = false;
      }
    }

    // Fallback: screencap -p compressed to JPEG on host CPU
    const png = await this.captureScreenPng();
    const img = sharpLib(png);
    const meta = await img.metadata().catch(() => null);
    if (meta && meta.width && meta.height) {
      this.screenSize = { width: meta.width, height: meta.height };
    }
    return img
      .resize({ width: maxWidth, withoutEnlargement: true })
      .jpeg({ quality: jpegQuality, mozjpeg: false })
      .toBuffer();
  }
}

module.exports = { AdbManager };
