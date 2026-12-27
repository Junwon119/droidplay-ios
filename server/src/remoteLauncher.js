const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { startServer, setPin, setRemoteUrl } = require('./index');

const PORT = Number(process.env.PORT || 8787);
const BIN_DIR = path.join(__dirname, '..', 'bin');
const PIN_FILE = path.join(__dirname, '..', 'uploads', 'remote-pin.txt');

function loadOrCreatePin() {
  if (process.env.DROIDPLAY_PIN && process.env.DROIDPLAY_PIN.trim()) {
    return process.env.DROIDPLAY_PIN.trim();
  }
  try {
    if (fs.existsSync(PIN_FILE)) {
      const saved = fs.readFileSync(PIN_FILE, 'utf8').trim();
      if (/^\d{4,12}$/.test(saved)) return saved;
    }
  } catch (_) {}

  const pin = String(crypto.randomInt(100000, 999999));
  try {
    fs.mkdirSync(path.dirname(PIN_FILE), { recursive: true });
    fs.writeFileSync(PIN_FILE, pin, 'utf8');
  } catch (_) {}
  return pin;
}

function getCloudflaredDownloadSpec() {
  if (process.platform === 'win32') {
    return {
      filename: 'cloudflared.exe',
      url: 'https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-windows-amd64.exe',
    };
  }
  if (process.platform === 'linux') {
    const arch = process.arch === 'arm64' ? 'arm64' : 'amd64';
    return {
      filename: 'cloudflared',
      url: `https://github.com/cloudflare/cloudflared/releases/latest/download/cloudflared-linux-${arch}`,
    };
  }
  return null;
}

async function ensureCloudflared() {
  const spec = getCloudflaredDownloadSpec();
  if (!spec) {
    return 'cloudflared';
  }
  fs.mkdirSync(BIN_DIR, { recursive: true });
  const localPath = path.join(BIN_DIR, spec.filename);
  if (fs.existsSync(localPath) && fs.statSync(localPath).size > 1024 * 1024) {
    return localPath;
  }

  console.log('[DroidPlay Remote] 외부 접속용 Cloudflare 터널 클라이언트(cloudflared)를 처음 1회 다운로드합니다...');
  const res = await fetch(spec.url, { redirect: 'follow' });
  if (!res.ok) {
    throw new Error(`cloudflared 다운로드 실패 (HTTP ${res.status})`);
  }
  const arrayBuf = await res.arrayBuffer();
  const tmpPath = `${localPath}.tmp`;
  fs.writeFileSync(tmpPath, Buffer.from(arrayBuf));
  if (process.platform !== 'win32') {
    fs.chmodSync(tmpPath, 0o755);
  }
  fs.renameSync(tmpPath, localPath);
  console.log('[DroidPlay Remote] cloudflared 다운로드 완료!');
  return localPath;
}

async function main() {
  const pin = loadOrCreatePin();
  setPin(pin);
  await startServer(PORT, '0.0.0.0');

  let binPath;
  try {
    binPath = await ensureCloudflared();
  } catch (err) {
    console.error('[DroidPlay Remote] 터널 준비 실패:', err.message);
    console.error('집 Wi-Fi 주소로는 계속 접속 가능합니다.');
    return;
  }

  console.log('[DroidPlay Remote] 외부(5G/LTE) HTTPS 터널을 연결하는 중...');
  const cf = spawn(
    binPath,
    ['tunnel', '--url', `http://127.0.0.1:${PORT}`, '--no-autoupdate'],
    { stdio: ['ignore', 'pipe', 'pipe'] }
  );

  let announced = false;
  const handleOutput = (chunk) => {
    const text = chunk.toString();
    const match = text.match(/https:\/\/[a-z0-9-]+\.trycloudflare\.com/i);
    if (match && !announced) {
      announced = true;
      const url = match[0];
      setRemoteUrl(url);
      console.log('');
      console.log('******************************************************');
      console.log('  [성공] 밖에서도(5G/LTE) 접속 가능한 주소가 열렸습니다!');
      console.log('');
      console.log(`  외부 접속 주소:  ${url}`);
      console.log(`  보안 PIN 번호:   ${pin}`);
      console.log('');
      console.log('  1) 아이폰 Safari에 위 주소를 입력하고 PIN을 넣으세요.');
      console.log('  2) 공유 -> 홈 화면에 추가하면 앱처럼 쓸 수 있습니다.');
      console.log('  3) 밖에서 플레이할 동안 이 창과 블루스택을 켜두세요!');
      console.log('  (PIN을 바꾸려면 server/uploads/remote-pin.txt 수정)');
      console.log('******************************************************');
      console.log('');
    }
  };

  cf.stdout.on('data', handleOutput);
  cf.stderr.on('data', handleOutput);

  cf.on('error', (err) => {
    console.error('[DroidPlay Remote] cloudflared 실행 오류:', err.message);
  });

  cf.on('close', (code) => {
    if (!announced) {
      console.error(`[DroidPlay Remote] 터널이 종료되었습니다 (exit ${code}). 인터넷 연결을 확인해 주세요.`);
    }
  });

  const cleanup = () => {
    try {
      cf.kill();
    } catch (_) {}
    process.exit(0);
  };
  process.on('SIGINT', cleanup);
  process.on('SIGTERM', cleanup);
}

main().catch((err) => {
  console.error('[DroidPlay Remote] 오류:', err);
  process.exit(1);
});
