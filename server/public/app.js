(() => {
  const els = {
    statusDot: document.getElementById('status-dot'),
    statusLabel: document.getElementById('status-label'),
    runtimeChip: document.getElementById('runtime-chip'),
    dropzone: document.getElementById('apk-dropzone'),
    apkInput: document.getElementById('apk-file-input'),
    progressWrap: document.getElementById('install-progress-wrap'),
    progressLabel: document.getElementById('install-progress-label'),
    progressPct: document.getElementById('install-progress-pct'),
    progressBar: document.getElementById('install-progress-bar'),
    installFeedback: document.getElementById('install-feedback'),
    appList: document.getElementById('app-list'),
    btnRefreshApps: document.getElementById('btn-refresh-apps'),
    activeAppName: document.getElementById('active-app-name'),
    activeAppPkg: document.getElementById('active-app-pkg'),
    telemetry: document.getElementById('telemetry-readout'),
    btnTogglePad: document.getElementById('btn-toggle-pad'),
    btnFullscreen: document.getElementById('btn-fullscreen'),
    btnStopApp: document.getElementById('btn-stop-app'),
    viewportShell: document.getElementById('viewport-shell'),
    adbStreamImg: document.getElementById('adb-stream-img'),
    canvas: document.getElementById('game-canvas'),
    idleOverlay: document.getElementById('idle-overlay'),
    btnQuickLaunch: document.getElementById('btn-quick-launch'),
    gamepadOverlay: document.getElementById('gamepad-overlay'),
    qualitySelect: document.getElementById('quality-select'),
    fpsSelect: document.getElementById('fps-select'),
    pinModal: document.getElementById('pin-modal'),
    pinLoginForm: document.getElementById('pin-login-form'),
    pinInput: document.getElementById('pin-input'),
    pinError: document.getElementById('pin-error'),
    btnAdbModal: document.getElementById('btn-adb-modal'),
    adbModal: document.getElementById('adb-modal'),
    btnCloseModal: document.getElementById('btn-close-modal'),
    adbConnectForm: document.getElementById('adb-connect-form'),
    adbAddressInput: document.getElementById('adb-address-input'),
    adbModalResult: document.getElementById('adb-modal-result'),
    adbCurrentSerial: document.getElementById('adb-current-serial'),
    btnAdbDisconnect: document.getElementById('btn-adb-disconnect'),
  };

  const state = {
    mode: 'demo',
    activeSerial: null,
    apps: [],
    activeApp: null,
    showGamepad: true,
    ws: null,
    latencyMs: 0,
    fps: 60,
    lastFrameUrl: null,
    keysPressed: new Set(),
    token: localStorage.getItem('droidplay_token') || '',
    authenticated: false,
  };

  function formatBytes(bytes) {
    if (!bytes) return 'APK';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function showFeedback(el, msg, type = 'info') {
    el.textContent = msg;
    el.className = `feedback-banner ${type === 'success' ? 'success' : type === 'error' ? 'error' : ''}`;
    el.classList.remove('hidden');
  }

  function openPinModal(errMsg) {
    els.pinModal.classList.remove('hidden');
    if (errMsg) {
      showFeedback(els.pinError, errMsg, 'error');
    } else {
      els.pinError.classList.add('hidden');
    }
    setTimeout(() => els.pinInput.focus(), 50);
  }

  async function apiFetch(url, opts = {}) {
    const headers = new Headers(opts.headers || {});
    if (state.token) {
      headers.set('Authorization', `Bearer ${state.token}`);
    }
    const res = await fetch(url, { ...opts, headers });
    if (res.status === 401) {
      state.authenticated = false;
      openPinModal('PIN 인증이 필요합니다.');
      throw new Error('PIN 인증이 필요합니다.');
    }
    return res;
  }

  // --- API calls ---
  async function refreshStatusAndApps() {
    try {
      const [statusRes, appsRes] = await Promise.all([
        apiFetch('/api/status').then((r) => r.json()),
        apiFetch('/api/apps').then((r) => r.json()),
      ]);

      if (statusRes.ok) {
        state.mode = statusRes.mode;
        state.activeSerial = statusRes.activeSerial;
        state.activeApp = statusRes.activeApp;
        updateConnectionBadge();
      }
      if (appsRes.ok) {
        state.apps = appsRes.apps || [];
        renderAppList();
        syncStageState();
      }
    } catch (err) {
      els.statusLabel.textContent = '인증 또는 연결 필요';
      els.statusDot.classList.remove('online');
    }
  }

  function updateConnectionBadge() {
    if (state.mode === 'adb' && state.activeSerial) {
      els.statusDot.classList.add('online');
      els.statusLabel.textContent = `ADB · ${state.activeSerial}`;
      els.runtimeChip.textContent = 'REAL ANDROID ADB';
      els.adbCurrentSerial.textContent = `연결됨: ${state.activeSerial}`;
    } else {
      els.statusDot.classList.remove('online');
      els.statusLabel.textContent = '가상 데모 · ADB 연결';
      els.runtimeChip.textContent = 'DEMO RUNTIME';
      els.adbCurrentSerial.textContent = '현재 모드: 가상 Android 데모 (ADB 미연결)';
    }
  }

  function renderAppList() {
    els.appList.innerHTML = '';
    if (state.apps.length === 0) {
      const li = document.createElement('li');
      li.className = 'feedback-banner';
      li.textContent = '설치된 APK가 없습니다. 위에서 .apk 파일을 선택해 설치해 보세요.';
      els.appList.appendChild(li);
      return;
    }

    for (const app of state.apps) {
      const isRunning = state.activeApp && state.activeApp.packageName === app.packageName;
      const li = document.createElement('li');
      li.className = `app-item ${isRunning ? 'running' : ''}`;

      const avatar = document.createElement('div');
      avatar.className = 'app-avatar';
      avatar.style.background = app.accent || '#22c55e';
      avatar.textContent = (app.appName || 'A').slice(0, 2).toUpperCase();

      const meta = document.createElement('div');
      meta.className = 'app-meta';
      const title = document.createElement('strong');
      title.textContent = app.appName || app.packageName;
      const sub = document.createElement('small');
      const abi = Array.isArray(app.abis) && app.abis.length ? app.abis[0] : 'apk';
      sub.textContent = `${app.packageName} · v${app.versionName || '1.0'} · ${formatBytes(app.sizeBytes)} · ${abi}`;
      meta.append(title, sub);

      const actions = document.createElement('div');
      actions.className = 'app-actions';

      const playBtn = document.createElement('button');
      playBtn.className = 'play-btn';
      playBtn.type = 'button';
      playBtn.textContent = isRunning ? '실행 중' : '실행';
      playBtn.addEventListener('click', () => launchApp(app.packageName));

      const delBtn = document.createElement('button');
      delBtn.className = 'ghost-btn danger-text';
      delBtn.type = 'button';
      delBtn.textContent = '삭제';
      delBtn.addEventListener('click', () => uninstallApp(app.packageName, app.appName));

      actions.append(playBtn, delBtn);
      li.append(avatar, meta, actions);
      els.appList.appendChild(li);
    }
  }

  function syncStageState() {
    if (state.activeApp) {
      els.activeAppName.textContent = state.activeApp.appName;
      els.activeAppPkg.textContent = state.activeApp.packageName;
      els.idleOverlay.classList.add('hidden');
      els.btnStopApp.classList.remove('hidden');
      els.gamepadOverlay.classList.toggle('hidden', !state.showGamepad);

      if (state.mode === 'adb') {
        els.adbStreamImg.classList.remove('hidden');
        els.canvas.classList.add('hidden');
      } else {
        els.adbStreamImg.classList.add('hidden');
        els.canvas.classList.remove('hidden');
        demoEngine.loadApp(state.activeApp);
      }
    } else {
      els.activeAppName.textContent = '실행 중인 게임 없음';
      els.activeAppPkg.textContent = '왼쪽에서 APK를 설치하거나 게임을 실행하세요';
      els.idleOverlay.classList.remove('hidden');
      els.btnStopApp.classList.add('hidden');
      els.gamepadOverlay.classList.add('hidden');
    }
  }

  async function launchApp(packageName) {
    try {
      if (state.ws && state.ws.readyState === WebSocket.OPEN) {
        const res = await new Promise((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error('실행 응답 시간 초과')), 5000);
          const onMsg = (ev) => {
            if (typeof ev.data !== 'string') return;
            try {
              const m = JSON.parse(ev.data);
              if (m.type === 'launch_result') {
                clearTimeout(timer);
                state.ws.removeEventListener('message', onMsg);
                resolve(m);
              }
            } catch (_) {}
          };
          state.ws.addEventListener('message', onMsg);
          sendWs({ type: 'launch', packageName });
        });
        if (!res.ok) throw new Error(res.error || '앱 실행 실패');
        state.activeApp = res.app;
        els.installFeedback.classList.add('hidden');
        renderAppList();
        syncStageState();
        return;
      }

      const raw = await apiFetch(`/api/apps/${encodeURIComponent(packageName)}/launch`, {
        method: 'POST',
      });
      if (!raw.ok) throw new Error(`실행 요청 실패 (HTTP ${raw.status})`);
      const res = await raw.json();
      if (!res.ok) throw new Error(res.error || '앱 실행 실패');
      state.activeApp = res.app;
      els.installFeedback.classList.add('hidden');
      renderAppList();
      syncStageState();
    } catch (err) {
      showFeedback(els.installFeedback, err.message, 'error');
    }
  }

  async function stopActiveApp() {
    if (!state.activeApp) return;
    const pkg = state.activeApp.packageName;
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      sendWs({ type: 'stop', packageName: pkg });
    } else {
      await apiFetch(`/api/apps/${encodeURIComponent(pkg)}/stop`, {
        method: 'POST',
      }).catch(() => {});
    }
    state.activeApp = null;
    renderAppList();
    syncStageState();
  }

  async function uninstallApp(packageName, appName) {
    try {
      const res = await apiFetch(`/api/apps/${encodeURIComponent(packageName)}`, {
        method: 'DELETE',
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error || '삭제 실패');
      showFeedback(els.installFeedback, `${appName || packageName} 앱이 삭제되었습니다.`, 'success');
      await refreshStatusAndApps();
    } catch (err) {
      showFeedback(els.installFeedback, err.message, 'error');
    }
  }

  // --- Chunked APK Upload & Async Install (supports multi-GB APKs over Cloudflare Tunnel) ---
  function sendChunkWithProgress(uploadId, index, blob, onProgress) {
    return new Promise((resolve, reject) => {
      const xhr = new XMLHttpRequest();
      xhr.open('POST', `/api/apk/upload/${encodeURIComponent(uploadId)}/chunk?index=${index}`);
      xhr.setRequestHeader('Content-Type', 'application/octet-stream');
      if (state.token) {
        xhr.setRequestHeader('Authorization', `Bearer ${state.token}`);
      }
      xhr.upload.onprogress = (ev) => {
        if (ev.lengthComputable && onProgress) onProgress(ev.loaded);
      };
      xhr.onload = () => {
        if (xhr.status === 401) {
          openPinModal('PIN 인증이 만료되었습니다. 다시 입력해 주세요.');
          return reject(new Error('PIN 인증이 필요합니다.'));
        }
        try {
          const data = JSON.parse(xhr.responseText);
          if (xhr.status >= 200 && xhr.status < 300 && data.ok) {
            return resolve(data);
          }
          reject(new Error(data.error || `청크 전송 실패 (HTTP ${xhr.status})`));
        } catch (_) {
          reject(new Error(`청크 전송 실패 (HTTP ${xhr.status})`));
        }
      };
      xhr.onerror = () => reject(new Error('모바일 네트워크 연결이 잠시 끊겼습니다.'));
      xhr.ontimeout = () => reject(new Error('청크 업로드 시간이 초과되었습니다.'));
      xhr.timeout = 90000;
      xhr.send(blob);
    });
  }

  async function uploadApkFile(file) {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith('.apk')) {
      showFeedback(els.installFeedback, '.apk 확장자 파일만 설치할 수 있습니다.', 'error');
      return;
    }

    els.installFeedback.classList.add('hidden');
    els.progressWrap.classList.remove('hidden');
    els.progressLabel.textContent = `${file.name} 분할 업로드 준비 중…`;
    els.progressPct.textContent = '0%';
    els.progressBar.style.width = '0%';

    try {
      const initRes = await apiFetch('/api/apk/upload/init', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: file.name, sizeBytes: file.size }),
      }).then((r) => r.json());

      if (!initRes.ok) {
        throw new Error(initRes.error || '업로드 세션 생성 실패');
      }

      const uploadId = initRes.uploadId;
      const chunkSize = initRes.chunkSize || 12 * 1024 * 1024;
      const totalChunks = Math.max(1, Math.ceil(file.size / chunkSize));

      for (let i = 0; i < totalChunks; i++) {
        const start = i * chunkSize;
        const end = Math.min(file.size, start + chunkSize);
        const slice = file.slice(start, end);

        let lastErr = null;
        for (let attempt = 1; attempt <= 3; attempt++) {
          try {
            const retryTag = attempt > 1 ? ` (재시도 ${attempt}/3)` : '';
            els.progressLabel.textContent = `${file.name} 전송 중 (${i + 1}/${totalChunks})${retryTag}`;
            await sendChunkWithProgress(uploadId, i, slice, (loadedInChunk) => {
              const totalSent = Math.min(file.size, start + loadedInChunk);
              const pct = Math.round((totalSent / Math.max(1, file.size)) * 100);
              els.progressPct.textContent = `${pct}%`;
              els.progressBar.style.width = `${pct}%`;
            });
            lastErr = null;
            break;
          } catch (err) {
            lastErr = err;
            if (attempt < 3) {
              await new Promise((r) => setTimeout(r, 1200 * attempt));
            }
          }
        }
        if (lastErr) throw lastErr;
      }

      els.progressPct.textContent = '100%';
      els.progressBar.style.width = '100%';
      els.progressLabel.textContent = 'APK 패키지 분석 및 Android 설치 중…';

      const finishRes = await apiFetch(`/api/apk/upload/${encodeURIComponent(uploadId)}/finish`, {
        method: 'POST',
      }).then((r) => r.json());
      if (!finishRes.ok) {
        throw new Error(finishRes.error || 'APK 설치 시작 실패');
      }

      // Poll async install job so huge APKs never hit Cloudflare 100s timeout
      let finalData = null;
      for (let poll = 0; poll < 360; poll++) {
        await new Promise((r) => setTimeout(r, 800));
        const jobRes = await apiFetch(`/api/apk/install-jobs/${encodeURIComponent(finishRes.jobId)}`).then((r) => r.json());
        if (jobRes.status === 'done') {
          finalData = jobRes;
          break;
        }
        if (jobRes.status === 'error' || jobRes.ok === false) {
          throw new Error(jobRes.error || 'APK 설치에 실패했습니다.');
        }
        if (jobRes.message) {
          els.progressLabel.textContent = jobRes.message;
        }
      }

      if (!finalData) {
        throw new Error('APK 설치 대기 시간이 초과되었습니다.');
      }

      els.progressWrap.classList.add('hidden');
      const meta = finalData.apk;
      const modeLabel = finalData.mode === 'adb' ? '실제 ADB Android에 설치 완료' : '가상 런타임에 등록 완료';
      showFeedback(
        els.installFeedback,
        `✓ ${meta.appName} (${meta.packageName} v${meta.versionName}, ABI: ${meta.abis.join(', ')}) — ${modeLabel}`,
        'success'
      );
      await refreshStatusAndApps();
      if (finalData.app && finalData.app.packageName) {
        await launchApp(finalData.app.packageName);
      }
    } catch (err) {
      els.progressWrap.classList.add('hidden');
      showFeedback(els.installFeedback, err.message || 'APK 업로드 중 오류가 발생했습니다.', 'error');
    }
  }

  els.apkInput.addEventListener('change', (e) => {
    const file = e.target.files?.[0];
    if (file) uploadApkFile(file);
    e.target.value = '';
  });

  ['dragenter', 'dragover'].forEach((evt) => {
    els.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.dropzone.classList.add('drag-over');
    });
  });

  ['dragleave', 'drop'].forEach((evt) => {
    els.dropzone.addEventListener(evt, (e) => {
      e.preventDefault();
      els.dropzone.classList.remove('drag-over');
    });
  });

  els.dropzone.addEventListener('drop', (e) => {
    const file = e.dataTransfer?.files?.[0];
    if (file) uploadApkFile(file);
  });

  // --- WebSocket Stream & Low-Latency Input ---
  function sendStreamConfig() {
    sendWs({
      type: 'config',
      fps: Number(els.fpsSelect.value) || 15,
      quality: els.qualitySelect ? els.qualitySelect.value : 'mobile',
    });
  }

  function connectWebSocket() {
    if (state.ws && (state.ws.readyState === WebSocket.OPEN || state.ws.readyState === WebSocket.CONNECTING)) {
      return;
    }
    const proto = location.protocol === 'https:' ? 'wss:' : 'ws:';
    const tokenQuery = state.token ? `?token=${encodeURIComponent(state.token)}` : '';
    const ws = new WebSocket(`${proto}//${location.host}/ws/stream${tokenQuery}`);
    ws.binaryType = 'blob';
    state.ws = ws;

    ws.onopen = () => {
      sendStreamConfig();
    };

    ws.onmessage = (ev) => {
      if (ev.data instanceof Blob) {
        const url = URL.createObjectURL(ev.data);
        if (state.lastFrameUrl) URL.revokeObjectURL(state.lastFrameUrl);
        state.lastFrameUrl = url;
        els.adbStreamImg.src = url;
        return;
      }
      try {
        const msg = JSON.parse(ev.data);
        if (msg.type === 'pong' && typeof msg.clientTs === 'number') {
          state.latencyMs = Math.max(1, Date.now() - msg.clientTs);
          updateTelemetry();
        }
      } catch (_) {}
    };

    ws.onclose = (ev) => {
      state.ws = null;
      if (ev.code === 4401) {
        openPinModal('원격 보안 PIN 인증이 필요합니다.');
        return;
      }
      setTimeout(connectWebSocket, 2500);
    };
  }

  function sendWs(payload) {
    if (state.ws && state.ws.readyState === WebSocket.OPEN) {
      state.ws.send(JSON.stringify(payload));
    }
  }

  setInterval(() => {
    sendWs({ type: 'ping', ts: Date.now() });
  }, 2000);

  function updateTelemetry() {
    const fps = state.mode === 'adb' ? Number(els.fpsSelect.value) : state.fps;
    els.telemetry.textContent = `${fps} FPS · ${state.latencyMs} ms`;
  }

  // --- Pointer Touch / Swipe Mapping on Viewport ---
  let pointerStart = null;
  function getNormalizedCoords(e) {
    const target = state.mode === 'adb' ? els.adbStreamImg : els.canvas;
    const rect = target.getBoundingClientRect();
    const nx = Math.max(0, Math.min(1, (e.clientX - rect.left) / rect.width));
    const ny = Math.max(0, Math.min(1, (e.clientY - rect.top) / rect.height));
    return { nx, ny };
  }

  [els.canvas, els.adbStreamImg].forEach((surface) => {
    surface.addEventListener('pointerdown', (e) => {
      if (!state.activeApp) return;
      const coords = getNormalizedCoords(e);
      pointerStart = { ...coords, ts: Date.now() };
      demoEngine.onPointerTap(coords.nx, coords.ny);
    });

    surface.addEventListener('pointerup', (e) => {
      if (!pointerStart || !state.activeApp) return;
      const end = getNormalizedCoords(e);
      const dist = Math.hypot(end.nx - pointerStart.nx, end.ny - pointerStart.ny);
      if (dist < 0.03) {
        sendWs({ type: 'tap', nx: end.nx, ny: end.ny });
      } else {
        sendWs({
          type: 'swipe',
          nx1: pointerStart.nx,
          ny1: pointerStart.ny,
          nx2: end.nx,
          ny2: end.ny,
          durationMs: Math.min(800, Date.now() - pointerStart.ts),
        });
      }
      pointerStart = null;
    });
  });

  // --- Virtual Gamepad & Android Nav Buttons ---
  document.querySelectorAll('[data-key]').forEach((btn) => {
    const key = btn.dataset.key;
    const press = (e) => {
      e.preventDefault();
      btn.classList.add('pressed');
      state.keysPressed.add(key);
      sendWs({ type: 'key', key });
      demoEngine.onKey(key);
    };
    const release = (e) => {
      e.preventDefault();
      btn.classList.remove('pressed');
      state.keysPressed.delete(key);
    };
    btn.addEventListener('pointerdown', press);
    btn.addEventListener('pointerup', release);
    btn.addEventListener('pointerleave', release);
    btn.addEventListener('pointercancel', release);
  });

  // Keyboard shortcuts for desktop testing
  const kbMap = {
    ArrowUp: 'UP',
    ArrowDown: 'DOWN',
    ArrowLeft: 'LEFT',
    ArrowRight: 'RIGHT',
    KeyW: 'UP',
    KeyS: 'DOWN',
    KeyA: 'LEFT',
    KeyD: 'RIGHT',
    Space: 'A',
    KeyJ: 'A',
    KeyK: 'B',
  };
  window.addEventListener('keydown', (e) => {
    const k = kbMap[e.code];
    if (k && state.activeApp && document.activeElement?.tagName !== 'INPUT') {
      e.preventDefault();
      state.keysPressed.add(k);
      sendWs({ type: 'key', key: k });
      demoEngine.onKey(k);
    }
  });
  window.addEventListener('keyup', (e) => {
    const k = kbMap[e.code];
    if (k) state.keysPressed.delete(k);
  });

  // --- Controls & ADB Modal ---
  els.btnRefreshApps.addEventListener('click', refreshStatusAndApps);
  els.btnStopApp.addEventListener('click', stopActiveApp);
  els.btnQuickLaunch.addEventListener('click', () => {
    if (state.apps[0]) launchApp(state.apps[0].packageName);
  });
  els.btnTogglePad.addEventListener('click', () => {
    state.showGamepad = !state.showGamepad;
    els.btnTogglePad.classList.toggle('active', state.showGamepad);
    if (state.activeApp) {
      els.gamepadOverlay.classList.toggle('hidden', !state.showGamepad);
    }
  });
  els.btnFullscreen.addEventListener('click', () => {
    if (!document.fullscreenElement) {
      els.viewportShell.requestFullscreen?.().catch(() => {});
    } else {
      document.exitFullscreen?.().catch(() => {});
    }
  });
  els.fpsSelect.addEventListener('change', () => {
    sendStreamConfig();
    updateTelemetry();
  });
  if (els.qualitySelect) {
    els.qualitySelect.addEventListener('change', sendStreamConfig);
  }

  els.pinLoginForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const pin = els.pinInput.value.trim();
    try {
      const res = await fetch('/api/auth/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ pin }),
      }).then((r) => r.json());
      if (!res.ok) {
        showFeedback(els.pinError, res.error || 'PIN 번호가 올바르지 않습니다.', 'error');
        return;
      }
      state.token = res.token || '';
      if (state.token) localStorage.setItem('droidplay_token', state.token);
      state.authenticated = true;
      els.pinInput.value = '';
      els.pinModal.classList.add('hidden');
      connectWebSocket();
      await refreshStatusAndApps();
    } catch (err) {
      showFeedback(els.pinError, '서버 연결 오류: ' + err.message, 'error');
    }
  });

  els.btnAdbModal.addEventListener('click', () => {
    els.adbModalResult.classList.add('hidden');
    els.adbModal.classList.remove('hidden');
  });
  els.btnCloseModal.addEventListener('click', () => els.adbModal.classList.add('hidden'));
  els.adbModal.addEventListener('click', (e) => {
    if (e.target === els.adbModal) els.adbModal.classList.add('hidden');
  });

  els.adbConnectForm.addEventListener('submit', async (e) => {
    e.preventDefault();
    const address = els.adbAddressInput.value.trim();
    showFeedback(els.adbModalResult, `${address} 연결 시도 중…`);
    try {
      const res = await apiFetch('/api/adb/connect', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ address }),
      }).then((r) => r.json());
      if (!res.ok) throw new Error(res.error);
      showFeedback(
        els.adbModalResult,
        res.connected
          ? `✓ 연결 성공 (${res.target})`
          : `연결 응답: ${res.output || '장치를 찾을 수 없습니다'}`,
        res.connected ? 'success' : 'error'
      );
      await refreshStatusAndApps();
    } catch (err) {
      showFeedback(els.adbModalResult, err.message, 'error');
    }
  });

  els.btnAdbDisconnect.addEventListener('click', async () => {
    await apiFetch('/api/adb/disconnect', { method: 'POST' }).catch(() => {});
    showFeedback(els.adbModalResult, 'ADB 연결이 해제되었습니다. 가상 데모 모드로 전환됩니다.');
    await refreshStatusAndApps();
  });

  // --- Playable Virtual Android Demo Engine (when ADB device is not attached) ---
  const demoEngine = (() => {
    const ctx = els.canvas.getContext('2d');
    const W = els.canvas.width;
    const H = els.canvas.height;
    let appInfo = null;
    let player = { x: W * 0.24, y: H * 0.52, vx: 0, vy: 0, r: 22, boost: 0 };
    let orbs = [];
    let hazards = [];
    let ripples = [];
    let score = 0;
    let frameTick = 0;

    function spawnWorld() {
      score = 0;
      player = { x: W * 0.24, y: H * 0.52, vx: 0, vy: 0, r: 22, boost: 0 };
      orbs = Array.from({ length: 7 }, (_, i) => ({
        x: 340 + i * 130,
        y: 140 + ((i * 173) % (H - 260)),
        r: 13,
      }));
      hazards = Array.from({ length: 4 }, (_, i) => ({
        x: 520 + i * 210,
        y: 160 + ((i * 197) % (H - 300)),
        vy: (i % 2 === 0 ? 1 : -1) * (2.6 + i * 0.5),
        w: 30,
        h: 76,
      }));
      ripples = [];
    }

    function loadApp(app) {
      appInfo = app;
      spawnWorld();
    }

    function onPointerTap(nx, ny) {
      const tx = nx * W;
      const ty = ny * H;
      ripples.push({ x: tx, y: ty, r: 6, alpha: 0.9 });
      const dx = tx - player.x;
      const dy = ty - player.y;
      const len = Math.hypot(dx, dy) || 1;
      player.vx = (dx / len) * 9.5;
      player.vy = (dy / len) * 9.5;
    }

    function onKey(key) {
      if (key === 'A' || key === 'B') {
        player.boost = 18;
        ripples.push({ x: player.x, y: player.y, r: 14, alpha: 0.9 });
      } else if (key === 'HOME') {
        stopActiveApp();
      }
    }

    function tick() {
      requestAnimationFrame(tick);
      if (state.mode === 'adb') return;
      frameTick++;

      const accent = (appInfo && appInfo.accent) || '#22c55e';
      // Background
      ctx.fillStyle = '#0b0f14';
      ctx.fillRect(0, 0, W, H);

      // Subtle track bands
      ctx.fillStyle = 'rgba(255,255,255,0.025)';
      for (let y = 90; y < H; y += 120) {
        ctx.fillRect(0, y, W, 1);
      }

      if (!state.activeApp) return;

      // Controls
      const speed = player.boost > 0 ? 11 : 6.4;
      if (state.keysPressed.has('UP')) player.vy = -speed;
      if (state.keysPressed.has('DOWN')) player.vy = speed;
      if (state.keysPressed.has('LEFT')) player.vx = -speed;
      if (state.keysPressed.has('RIGHT')) player.vx = speed;

      player.x = Math.max(40, Math.min(W - 40, player.x + player.vx));
      player.y = Math.max(82, Math.min(H - 46, player.y + player.vy));
      player.vx *= 0.88;
      player.vy *= 0.88;
      if (player.boost > 0) player.boost--;

      // Orbs
      for (const orb of orbs) {
        const d = Math.hypot(player.x - orb.x, player.y - orb.y);
        if (d < player.r + orb.r + 4) {
          score += 100;
          ripples.push({ x: orb.x, y: orb.y, r: 8, alpha: 1 });
          orb.x = 180 + Math.random() * (W - 280);
          orb.y = 110 + Math.random() * (H - 190);
        }
        ctx.beginPath();
        ctx.arc(orb.x, orb.y, orb.r + Math.sin(frameTick * 0.1) * 2, 0, Math.PI * 2);
        ctx.fillStyle = accent;
        ctx.fill();
      }

      // Hazards
      for (const hz of hazards) {
        hz.y += hz.vy;
        if (hz.y < 88 || hz.y + hz.h > H - 30) hz.vy *= -1;
        ctx.fillStyle = '#f59e0b';
        ctx.beginPath();
        ctx.roundRect(hz.x, hz.y, hz.w, hz.h, 8);
        ctx.fill();

        if (
          player.x + player.r > hz.x &&
          player.x - player.r < hz.x + hz.w &&
          player.y + player.r > hz.y &&
          player.y - player.r < hz.y + hz.h
        ) {
          score = Math.max(0, score - 25);
          player.vx = -7;
        }
      }

      // Ripples
      for (let i = ripples.length - 1; i >= 0; i--) {
        const rp = ripples[i];
        rp.r += 3.2;
        rp.alpha -= 0.045;
        if (rp.alpha <= 0) {
          ripples.splice(i, 1);
          continue;
        }
        ctx.beginPath();
        ctx.arc(rp.x, rp.y, rp.r, 0, Math.PI * 2);
        ctx.strokeStyle = `rgba(255, 255, 255, ${rp.alpha.toFixed(2)})`;
        ctx.lineWidth = 2.5;
        ctx.stroke();
      }

      // Player
      ctx.beginPath();
      ctx.arc(player.x, player.y, player.r, 0, Math.PI * 2);
      ctx.fillStyle = player.boost > 0 ? '#ffffff' : accent;
      ctx.fill();
      ctx.lineWidth = 3;
      ctx.strokeStyle = '#ffffff';
      ctx.stroke();

      // Android HUD Top Strip inside virtual screen
      ctx.fillStyle = 'rgba(12, 14, 18, 0.82)';
      ctx.fillRect(0, 0, W, 56);
      ctx.fillStyle = '#f2f4f7';
      ctx.font = '700 18px "Plus Jakarta Sans", sans-serif';
      ctx.fillText(appInfo ? appInfo.appName : 'Android Game', 24, 34);

      ctx.fillStyle = '#98a2b3';
      ctx.font = '500 13px "JetBrains Mono", monospace';
      ctx.fillText(
        `PKG: ${appInfo ? appInfo.packageName : ''}  ·  DEMO RUNTIME (터치/패드 조작 가능)`,
        280,
        34
      );

      ctx.fillStyle = accent;
      ctx.font = '700 20px "JetBrains Mono", monospace';
      ctx.textAlign = 'right';
      ctx.fillText(`SCORE ${String(score).padStart(5, '0')}`, W - 26, 35);
      ctx.textAlign = 'left';
    }

    spawnWorld();
    requestAnimationFrame(tick);

    return { loadApp, onPointerTap, onKey };
  })();

  // Boot
  async function boot() {
    try {
      const headers = state.token ? { Authorization: `Bearer ${state.token}` } : {};
      const auth = await fetch('/api/auth/status', { headers }).then((r) => r.json());
      if (auth.pinRequired && !auth.authenticated) {
        openPinModal();
        return;
      }
      state.authenticated = true;
      connectWebSocket();
      await refreshStatusAndApps();
    } catch (_) {
      connectWebSocket();
      refreshStatusAndApps();
    }
  }
  boot();
})();
