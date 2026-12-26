import Foundation
import UIKit

@MainActor
final class DroidPlayClient: ObservableObject {
    @Published var serverURL: String {
        didSet { UserDefaults.standard.set(serverURL, forKey: "droidplay_server_url") }
    }
    @Published var mode: String = "offline"
    @Published var activeSerial: String?
    @Published var apps: [AndroidApp] = []
    @Published var activeApp: AndroidApp?
    @Published var latestFrame: UIImage?
    @Published var isUploadingAPK: Bool = false
    @Published var statusMessage: String?
    @Published var errorMessage: String?

    private var webSocketTask: URLSessionWebSocketTask?
    private let session = URLSession(configuration: .default)

    init() {
        self.serverURL = UserDefaults.standard.string(forKey: "droidplay_server_url") ?? "http://192.168.0.10:8787"
    }

    private func endpoint(_ path: String) throws -> URL {
        let base = serverURL.trimmingCharacters(in: .whitespacesAndNewlines).trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let url = URL(string: "\(base)\(path)") else {
            throw URLError(.badURL)
        }
        return url
    }

    func refresh() async {
        errorMessage = nil
        do {
            let statusURL = try endpoint("/api/status")
            let (sData, _) = try await session.data(from: statusURL)
            let status = try JSONDecoder().decode(StatusResponse.self, from: sData)
            self.mode = status.mode ?? "demo"
            self.activeSerial = status.activeSerial
            self.activeApp = status.activeApp

            let appsURL = try endpoint("/api/apps")
            let (aData, _) = try await session.data(from: appsURL)
            let appsResp = try JSONDecoder().decode(AppsResponse.self, from: aData)
            self.apps = appsResp.apps ?? []
        } catch {
            self.mode = "offline"
            self.errorMessage = "서버 연결 실패: \(error.localizedDescription)"
        }
    }

    func installAPK(fileURL: URL) async {
        isUploadingAPK = true
        errorMessage = nil
        statusMessage = "APK 업로드 및 검증 중…"
        defer { isUploadingAPK = false }

        let granted = fileURL.startAccessingSecurityScopedResource()
        defer {
            if granted { fileURL.stopAccessingSecurityScopedResource() }
        }

        do {
            let fileData = try Data(contentsOf: fileURL)
            let filename = fileURL.lastPathComponent
            let url = try endpoint("/api/apk/install")

            let boundary = "Boundary-\(UUID().uuidString)"
            var request = URLRequest(url: url)
            request.httpMethod = "POST"
            request.setValue("multipart/form-data; boundary=\(boundary)", forHTTPHeaderField: "Content-Type")

            var body = Data()
            body.append("--\(boundary)\r\n".data(using: .utf8)!)
            body.append("Content-Disposition: form-data; name=\"apk\"; filename=\"\(filename)\"\r\n".data(using: .utf8)!)
            body.append("Content-Type: application/vnd.android.package-archive\r\n\r\n".data(using: .utf8)!)
            body.append(fileData)
            body.append("\r\n--\(boundary)--\r\n".data(using: .utf8)!)

            let (respData, _) = try await session.upload(for: request, from: body)
            let decoded = try JSONDecoder().decode(InstallResponse.self, from: respData)
            if decoded.ok, let apk = decoded.apk {
                statusMessage = "\(apk.appName) (\(apk.packageName)) 설치 완료"
                await refresh()
            } else {
                errorMessage = decoded.error ?? "APK 설치에 실패했습니다."
            }
        } catch {
            errorMessage = "APK 설치 오류: \(error.localizedDescription)"
        }
    }

    func launch(app: AndroidApp) async {
        do {
            guard let encodedPkg = app.packageName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return }
            var req = URLRequest(url: try endpoint("/api/apps/\(encodedPkg)/launch"))
            req.httpMethod = "POST"
            let (data, _) = try await session.data(for: req)
            let decoded = try JSONDecoder().decode(LaunchResponse.self, from: data)
            if decoded.ok {
                self.activeApp = decoded.app ?? app
                connectStream()
            } else {
                self.errorMessage = decoded.error ?? "실행 실패"
            }
        } catch {
            self.errorMessage = error.localizedDescription
        }
    }

    func stopActiveApp() async {
        guard let pkg = activeApp?.packageName,
              let encodedPkg = pkg.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return }
        var req = URLRequest(url: (try? endpoint("/api/apps/\(encodedPkg)/stop")) ?? URL(string: "http://localhost")!)
        req.httpMethod = "POST"
        _ = try? await session.data(for: req)
        disconnectStream()
        activeApp = nil
    }

    func uninstall(app: AndroidApp) async {
        guard let encodedPkg = app.packageName.addingPercentEncoding(withAllowedCharacters: .urlPathAllowed) else { return }
        do {
            var req = URLRequest(url: try endpoint("/api/apps/\(encodedPkg)"))
            req.httpMethod = "DELETE"
            _ = try await session.data(for: req)
            await refresh()
        } catch {
            errorMessage = error.localizedDescription
        }
    }

    func connectStream() {
        disconnectStream()
        let base = serverURL
            .trimmingCharacters(in: .whitespacesAndNewlines)
            .replacingOccurrences(of: "https://", with: "wss://")
            .replacingOccurrences(of: "http://", with: "ws://")
            .trimmingCharacters(in: CharacterSet(charactersIn: "/"))
        guard let wsURL = URL(string: "\(base)/ws/stream") else { return }
        let task = session.webSocketTask(with: wsURL)
        self.webSocketTask = task
        task.resume()
        receiveLoop()
    }

    func disconnectStream() {
        webSocketTask?.cancel(with: .normalClosure, reason: nil)
        webSocketTask = nil
    }

    private func receiveLoop() {
        webSocketTask?.receive { [weak self] result in
            guard let self else { return }
            switch result {
            case .success(let message):
                if case .data(let data) = message, let img = UIImage(data: data) {
                    Task { @MainActor in
                        self.latestFrame = img
                    }
                }
                Task { @MainActor in
                    self.receiveLoop()
                }
            case .failure:
                break
            }
        }
    }

    func sendTap(nx: Double, ny: Double) {
        sendJSON(["type": "tap", "nx": nx, "ny": ny])
    }

    func sendSwipe(nx1: Double, ny1: Double, nx2: Double, ny2: Double, durationMs: Int = 180) {
        sendJSON([
            "type": "swipe",
            "nx1": nx1, "ny1": ny1,
            "nx2": nx2, "ny2": ny2,
            "durationMs": durationMs
        ])
    }

    func sendKey(_ key: String) {
        let generator = UIImpactFeedbackGenerator(style: .light)
        generator.impactOccurred()
        sendJSON(["type": "key", "key": key])
    }

    private func sendJSON(_ payload: [String: Any]) {
        guard let task = webSocketTask,
              let data = try? JSONSerialization.data(withJSONObject: payload),
              let text = String(data: data, encoding: .utf8) else { return }
        task.send(.string(text)) { _ in }
    }
}
