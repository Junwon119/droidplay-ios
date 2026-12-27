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
 * Inspect ZIP central directory filenames lightly (zero external deps)
 * to confirm APK structure (AndroidManifest.xml, classes.dex, lib/ ABIs).
 */
function inspectApkZipEntries(filePath) {
  const buf = fs.readFileSync(filePath);
  if (buf.length < 22) {
    throw new Error('파일이 너무 작아 유효한 APK(ZIP)가 아닙니다.');
  }
  // Check PK\x03\x04 local header or PK\x05\x06 EOCD
  if (buf[0] !== 0x50 || buf[1] !== 0x4b) {
    throw new Error('유효한 APK(ZIP) 헤더가 아닙니다. (.apk 파일을 선택해 주세요)');
  }

  // Locate End of Central Directory (EOCD) signature 0x06054b50 from end
  let eocdOffset = -1;
  const minOffset = Math.max(0, buf.length - 65557);
  for (let i = buf.length - 22; i >= minOffset; i--) {
    if (
      buf[i] === 0x50 &&
      buf[i + 1] === 0x4b &&
      buf[i + 2] === 0x05 &&
      buf[i + 3] === 0x06
    ) {
      eocdOffset = i;
      break;
    }
  }

  const entries = [];
  if (eocdOffset !== -1) {
    const cdSize = buf.readUInt32LE(eocdOffset + 12);
    const cdOffset = buf.readUInt32LE(eocdOffset + 16);
    let pos = cdOffset;
    const end = Math.min(buf.length, cdOffset + cdSize);

    while (pos + 46 <= end) {
      if (
        buf[pos] !== 0x50 ||
        buf[pos + 1] !== 0x4b ||
        buf[pos + 2] !== 0x01 ||
        buf[pos + 3] !== 0x02
      ) {
        break;
      }
      const nameLen = buf.readUInt16LE(pos + 28);
      const extraLen = buf.readUInt16LE(pos + 30);
      const commentLen = buf.readUInt16LE(pos + 32);
      const name = buf.toString('utf8', pos + 46, pos + 46 + nameLen);
      entries.push(name);
      pos += 46 + nameLen + extraLen + commentLen;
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
}

async function parseWithAapt2(filePath) {
  for (const bin of findAapt2()) {
    try {
      const { stdout } = await execFileAsync(bin, ['dump', 'badging', filePath], {
        timeout: 15000,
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
  const sha256 = crypto
    .createHash('sha256')
    .update(fs.readFileSync(filePath))
    .digest('hex')
    .slice(0, 16);

  const zipInfo = inspectApkZipEntries(filePath);
  const aaptInfo = await parseWithAapt2(filePath);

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
