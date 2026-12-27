const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { execFile } = require('child_process');
const { promisify } = require('util');

const execFileAsync = promisify(execFile);

function findAapt2() {
  const isWin = process.platform === 'win32';
  const exe = isWin ? 'aapt2.exe' : 'aapt2';
  const candidates = [];
  const sdkRoots = [
    process.env.ANDROID_HOME,
    process.env.ANDROID_SDK_ROOT,
    isWin && process.env.LOCALAPPDATA
      ? path.join(process.env.LOCALAPPDATA, 'Android', 'Sdk')
      : '/opt/android-sdk',
  ].filter(Boolean);

  for (const sdkRoot of sdkRoots) {
    const buildToolsDir = path.join(sdkRoot, 'build-tools');
    if (fs.existsSync(buildToolsDir)) {
      const versions = fs.readdirSync(buildToolsDir).sort().reverse();
      for (const v of versions) {
        const bin = path.join(buildToolsDir, v, exe);
        if (fs.existsSync(bin)) candidates.push(bin);
      }
    }
  }
  candidates.push(exe);
  return candidates;
}

/**
 * Inspect ZIP central directory filenames using bounded fd reads (zero external deps)
 * so multi-GB game APKs are validated in milliseconds without loading into RAM.
 */
function inspectApkZipEntries(filePath) {
  const fd = fs.openSync(filePath, 'r');
  try {
    const stat = fs.fstatSync(fd);
    const fileSize = stat.size;
    if (fileSize < 22) {
      throw new Error('파일이 너무 작아 유효한 APK(ZIP)가 아닙니다.');
    }

    const head = Buffer.alloc(4);
    fs.readSync(fd, head, 0, 4, 0);
    if (head[0] !== 0x50 || head[1] !== 0x4b) {
      throw new Error('유효한 APK(ZIP) 헤더가 아닙니다. (.apk 파일을 선택해 주세요)');
    }

    const tailLen = Math.min(fileSize, 65557);
    const tailOffset = fileSize - tailLen;
    const tail = Buffer.alloc(tailLen);
    fs.readSync(fd, tail, 0, tailLen, tailOffset);

    let eocdPos = -1;
    for (let i = tailLen - 22; i >= 0; i--) {
      if (
        tail[i] === 0x50 &&
        tail[i + 1] === 0x4b &&
        tail[i + 2] === 0x05 &&
        tail[i + 3] === 0x06
      ) {
        eocdPos = i;
        break;
      }
    }

    const entries = [];
    if (eocdPos !== -1) {
      const cdSize = tail.readUInt32LE(eocdPos + 12);
      const cdOffset = tail.readUInt32LE(eocdPos + 16);
      // Cap central directory buffer to 32MB safety ceiling
      if (cdSize > 0 && cdSize <= 32 * 1024 * 1024 && cdOffset + cdSize <= fileSize) {
        const cdBuf = Buffer.alloc(cdSize);
        fs.readSync(fd, cdBuf, 0, cdSize, cdOffset);
        let pos = 0;
        while (pos + 46 <= cdBuf.length) {
          if (
            cdBuf[pos] !== 0x50 ||
            cdBuf[pos + 1] !== 0x4b ||
            cdBuf[pos + 2] !== 0x01 ||
            cdBuf[pos + 3] !== 0x02
          ) {
            break;
          }
          const nameLen = cdBuf.readUInt16LE(pos + 28);
          const extraLen = cdBuf.readUInt16LE(pos + 30);
          const commentLen = cdBuf.readUInt16LE(pos + 32);
          const name = cdBuf.toString('utf8', pos + 46, pos + 46 + nameLen);
          entries.push(name);
          pos += 46 + nameLen + extraLen + commentLen;
        }
      }
    }

    const hasManifest = entries.includes('AndroidManifest.xml');
    const dexCount = entries.filter((e) => /^classes\d*\.dex$/.test(e)).length;
    const abis = new Set();
    for (const e of entries) {
      const m = e.match(/^lib\/([^/]+)\//);
      if (m) abis.add(m[1]);
    }

    return {
      entryCount: entries.length,
      hasManifest,
      dexCount,
      abis: Array.from(abis),
    };
  } finally {
    fs.closeSync(fd);
  }
}

function hashFileStream(filePath) {
  return new Promise((resolve, reject) => {
    const hash = crypto.createHash('sha256');
    const stream = fs.createReadStream(filePath);
    stream.on('data', (chunk) => hash.update(chunk));
    stream.on('end', () => resolve(hash.digest('hex').slice(0, 16)));
    stream.on('error', reject);
  });
}

async function parseWithAapt2(filePath) {
  for (const bin of findAapt2()) {
    try {
      const { stdout } = await execFileAsync(bin, ['dump', 'badging', filePath], {
        timeout: 25000,
        maxBuffer: 4 * 1024 * 1024,
      });

      const pkgMatch = stdout.match(
        /package:\s+name='([^']+)'\s+versionCode='([^']*)'\s+versionName='([^']*)'/
      );
      const labelMatch =
        stdout.match(/application-label-ko:'([^']+)'/) ||
        stdout.match(/application-label:'([^']+)'/);
      const minSdkMatch = stdout.match(/sdkVersion:'([^']+)'/);
      const targetSdkMatch = stdout.match(/targetSdkVersion:'([^']+)'/);
      const nativeMatch = stdout.match(/native-code:\s*(.+)/);
      const activityMatch = stdout.match(/launchable-activity:\s+name='([^']+)'/);

      const nativeAbis = nativeMatch
        ? nativeMatch[1]
            .split(/\s+/)
            .map((s) => s.replace(/'/g, '').trim())
            .filter(Boolean)
        : [];

      return {
        packageName: pkgMatch ? pkgMatch[1] : null,
        versionCode: pkgMatch ? pkgMatch[2] : '1',
        versionName: pkgMatch ? pkgMatch[3] : '1.0',
        appName: labelMatch ? labelMatch[1] : null,
        minSdk: minSdkMatch ? minSdkMatch[1] : null,
        targetSdk: targetSdkMatch ? targetSdkMatch[1] : null,
        launchableActivity: activityMatch ? activityMatch[1] : null,
        nativeAbis,
        parsedBy: 'aapt2',
      };
    } catch (_) {
      // Try next candidate or fallback to ZIP metadata
    }
  }
  return null;
}

async function parseApkFile(filePath, originalFilename = 'app.apk') {
  const stat = fs.statSync(filePath);
  const zipInfo = inspectApkZipEntries(filePath);
  const [sha256, aaptInfo] = await Promise.all([
    hashFileStream(filePath),
    parseWithAapt2(filePath),
  ]);

  const baseName = path
    .basename(originalFilename, path.extname(originalFilename))
    .replace(/[^a-zA-Z0-9가-힣._ -]/g, '')
    .trim();
  const safeSlug = baseName
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '.')
    .replace(/^\.+|\.+$/g, '') || 'game';

  const packageName = (aaptInfo && aaptInfo.packageName) || `com.droidplay.${safeSlug}`;
  const appName = (aaptInfo && aaptInfo.appName) || baseName || packageName;
  const abis =
    aaptInfo && aaptInfo.nativeAbis.length > 0 ? aaptInfo.nativeAbis : zipInfo.abis;

  return {
    packageName,
    appName,
    versionName: (aaptInfo && aaptInfo.versionName) || '1.0.0',
    versionCode: (aaptInfo && aaptInfo.versionCode) || '1',
    minSdk: (aaptInfo && aaptInfo.minSdk) || '24',
    targetSdk: (aaptInfo && aaptInfo.targetSdk) || '34',
    launchableActivity: (aaptInfo && aaptInfo.launchableActivity) || null,
    abis: abis.length > 0 ? abis : ['universal'],
    hasManifest: zipInfo.hasManifest,
    dexCount: zipInfo.dexCount,
    entryCount: zipInfo.entryCount,
    sizeBytes: stat.size,
    sha256,
    parsedBy: aaptInfo ? 'aapt2' : 'zip-inspector',
  };
}

module.exports = { parseApkFile };
