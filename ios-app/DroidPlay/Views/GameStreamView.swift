import SwiftUI
import GameController

struct GameStreamView: View {
    @EnvironmentObject var client: DroidPlayClient
    let app: AndroidApp

    @State private var showPad = true
    @State private var dragStart: CGPoint?
    @State private var dragStartTime: Date = .now

    var body: some View {
        ZStack {
            Color.black.ignoresSafeArea()

            // Live Android Screen Stream + Touch Input Capture
            GeometryReader { geo in
                ZStack {
                    if let frame = client.latestFrame {
                        Image(uiImage: frame)
                            .resizable()
                            .scaledToFit()
                            .frame(width: geo.size.width, height: geo.size.height)
                    } else {
                        VStack(spacing: 12) {
                            ProgressView()
                                .tint(.green)
                            Text("\(app.appName) 스트림 연결 중…")
                                .font(.headline)
                            Text("호스트에 ADB(Redroid)가 연결되어 있으면 실시간 Android 화면이 표시됩니다.")
                                .font(.caption)
                                .foregroundStyle(.secondary)
                                .multilineTextAlignment(.center)
                                .padding(.horizontal, 32)
                        }
                    }
                }
                .contentShape(Rectangle())
                .gesture(
                    DragGesture(minimumDistance: 0)
                        .onChanged { value in
                            if dragStart == nil {
                                dragStart = value.startLocation
                                dragStartTime = .now
                            }
                        }
                        .onEnded { value in
                            let start = dragStart ?? value.startLocation
                            let end = value.location
                            let w = max(1, geo.size.width)
                            let h = max(1, geo.size.height)
                            let dist = hypot(end.x - start.x, end.y - start.y)

                            if dist < 12 {
                                client.sendTap(nx: end.x / w, ny: end.y / h)
                            } else {
                                let ms = Int(min(800, max(60, Date().timeIntervalSince(dragStartTime) * 1000)))
                                client.sendSwipe(
                                    nx1: start.x / w, ny1: start.y / h,
                                    nx2: end.x / w, ny2: end.y / h,
                                    durationMs: ms
                                )
                            }
                            dragStart = nil
                        }
                )
            }

            // Top HUD Controls
            VStack {
                HStack(spacing: 10) {
                    Text(app.appName)
                        .font(.caption.bold())
                        .padding(.horizontal, 10)
                        .padding(.vertical, 6)
                        .background(.ultraThinMaterial)
                        .clipShape(Capsule())

                    Spacer()

                    Button(showPad ? "패드 숨김" : "패드 표시") {
                        showPad.toggle()
                    }
                    .font(.caption.bold())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(.ultraThinMaterial)
                    .clipShape(Capsule())

                    Button("뒤로") {
                        client.sendKey("BACK")
                    }
                    .font(.caption.bold())
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(.ultraThinMaterial)
                    .clipShape(Capsule())

                    Button("종료") {
                        Task { await client.stopActiveApp() }
                    }
                    .font(.caption.bold())
                    .foregroundStyle(.red)
                    .padding(.horizontal, 10)
                    .padding(.vertical, 6)
                    .background(.ultraThinMaterial)
                    .clipShape(Capsule())
                }
                .padding(.horizontal, 16)
                .padding(.top, 8)

                Spacer()

                // Virtual Gamepad Overlay
                if showPad {
                    HStack(alignment: .bottom) {
                        // D-Pad
                        VStack(spacing: 6) {
                            padButton("▲", key: "UP")
                            HStack(spacing: 34) {
                                padButton("◀", key: "LEFT")
                                padButton("▶", key: "RIGHT")
                            }
                            padButton("▼", key: "DOWN")
                        }
                        Spacer()
                        // ABXY
                        VStack(spacing: 6) {
                            padButton("Y", key: "Y")
                            HStack(spacing: 34) {
                                padButton("X", key: "X")
                                padButton("B", key: "B")
                            }
                            padButton("A", key: "A")
                        }
                    }
                    .padding(.horizontal, 24)
                    .padding(.bottom, 20)
                }
            }
        }
        .statusBarHidden(true)
        .onAppear {
            bindPhysicalControllers()
        }
    }

    private func padButton(_ title: String, key: String) -> some View {
        Button {
            client.sendKey(key)
        } label: {
            Text(title)
                .font(.headline.bold())
                .frame(width: 48, height: 48)
                .background(Color.white.opacity(0.16))
                .foregroundStyle(.white)
                .clipShape(Circle())
                .overlay(Circle().stroke(Color.white.opacity(0.28), lineWidth: 1))
        }
    }

    private func bindPhysicalControllers() {
        for controller in GCController.controllers() {
            guard let gp = controller.extendedGamepad else { continue }
            gp.buttonA.pressedChangedHandler = { _, _, pressed in
                if pressed { Task { @MainActor in client.sendKey("A") } }
            }
            gp.buttonB.pressedChangedHandler = { _, _, pressed in
                if pressed { Task { @MainActor in client.sendKey("B") } }
            }
            gp.buttonX.pressedChangedHandler = { _, _, pressed in
                if pressed { Task { @MainActor in client.sendKey("X") } }
            }
            gp.buttonY.pressedChangedHandler = { _, _, pressed in
                if pressed { Task { @MainActor in client.sendKey("Y") } }
            }
        }
    }
}
