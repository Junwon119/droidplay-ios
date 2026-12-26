# DroidPlay — iOS용 Android APK 설치 및 게임 실행 앱

iPhone/iPad(iOS)에서 `.apk` 파일을 직접 선택해 Android 런타임(Docker Redroid 또는 ADB 연결 Android 호스트)에 설치하고, 저지연 화면 스트리밍과 터치·가상 게임패드·물리 컨트롤러로 플레이할 수 있는 통합 프로젝트입니다.

## 구성 요소

1. **`server/` — Android APK 호스트 & 스트리밍 서버 (Node.js)**
   - `aapt2` + ZIP 인스펙터로 업로드된 `.apk` 파일의 패키지명, 앱 이름, 버전, ABI(`arm64-v8a` 등) 자동 분석
   - 실제 `adb install -r`, `pm list packages -3`, `monkey` 실행, `screencap` 실시간 WebSocket 스트리밍, 터치/스와이프/게임패드 키 주입 지원
   - ADB 장치가 아직 연결되지 않은 환경에서도 APK 설치·실행 흐름을 즉시 테스트할 수 있는 가상 데모 모드 내장
2. **`server/public/` — iOS Safari / 홈 화면 앱(PWA)**
   - iOS Safari에서 열고 **공유 → 홈 화면에 추가**하면 별도 서명 없이 전체화면 앱처럼 실행
   - iOS 파일 앱에서 `.apk` 업로드 → 설치 진행률 표시 → 원탭 실행 → 가상 D-Pad/ABXY 조작
3. **`ios-app/` — iOS 네이티브 SwiftUI 앱 (XcodeGen + `.ipa` 자동 빌드)**
   - `.fileImporter`로 iPhone 파일 앱에서 `.apk` 직접 선택 및 설치
   - `GameController` 프레임워크 지원 (PS5 DualSense / Xbox / Backbone / MFi 컨트롤러)
   - GitHub에 푸시하면 `.github/workflows/build-ios-ipa.yml`가 macOS에서 `DroidPlay-unsigned.ipa`를 자동 빌드 (AltStore / SideStore / Sideloadly / TrollStore로 iPhone에 설치 가능)
4. **`docker-compose.yml` — Redroid(Android 13) + DroidPlay 서버 원클릭 구성**

## 빠른 실행

### 1) 로컬/서버에서 DroidPlay 호스트 실행
```bash
cd server
npm install
npm start
# 기본 포트: http://0.0.0.0:8787
```

### 2) 실제 Android 13(Redroid)과 함께 실행 (Linux Docker 호스트)
```bash
docker compose up -d
```
실행 후 웹 UI 상단의 **ADB 연결** 버튼에서 `redroid:5555`(또는 `127.0.0.1:5555`)를 연결하면 업로드하는 `.apk`가 실제 Android 13 컨테이너에 설치되고 화면이 iOS로 스트리밍됩니다.

### 3) iOS 네이티브 `.ipa` 빌드
- **Mac + Xcode가 있는 경우:**
  ```bash
  cd ios-app
  brew install xcodegen
  xcodegen generate
  open DroidPlay.xcodeproj
  ```
- **Mac이 없는 경우:** 이 프로젝트를 GitHub 저장소에 올리면 Actions 탭에서 `DroidPlay-unsigned.ipa`가 자동 생성됩니다.
