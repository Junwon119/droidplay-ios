import SwiftUI

struct LibraryView: View {
    @EnvironmentObject var client: DroidPlayClient

    var body: some View {
        NavigationStack {
            List {
                Section {
                    HStack {
                        Circle()
                            .fill(client.mode == "adb" ? Color.green : (client.mode == "offline" ? Color.red : Color.orange))
                            .frame(width: 9, height: 9)
                        Text(statusText)
                            .font(.subheadline.weight(.medium))
                        Spacer()
                        Button("새로고침") {
                            Task { await client.refresh() }
                        }
                        .font(.caption.weight(.semibold))
                    }
                }

                if let err = client.errorMessage {
                    Section {
                        Text(err)
                            .font(.footnote)
                            .foregroundStyle(.red)
                    }
                }

                Section("설치된 Android 게임 (\(client.apps.count))") {
                    if client.apps.isEmpty {
                        Text("설치된 APK가 없습니다. 'APK 설치' 탭에서 .apk 파일을 선택해 설치하세요.")
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    } else {
                        ForEach(client.apps) { app in
                            HStack(spacing: 12) {
                                RoundedRectangle(cornerRadius: 10)
                                    .fill(Color.green.opacity(0.2))
                                    .frame(width: 44, height: 44)
                                    .overlay(
                                        Text(String(app.appName.prefix(2)).uppercased())
                                            .font(.headline)
                                            .foregroundStyle(.green)
                                    )

                                VStack(alignment: .leading, spacing: 3) {
                                    Text(app.appName)
                                        .font(.headline)
                                        .lineLimit(1)
                                    Text(app.packageName)
                                        .font(.caption.monospaced())
                                        .foregroundStyle(.secondary)
                                        .lineLimit(1)
                                }

                                Spacer()

                                Button("실행") {
                                    Task { await client.launch(app: app) }
                                }
                                .buttonStyle(.borderedProminent)
                                .tint(.green)
                            }
                            .padding(.vertical, 4)
                            .swipeActions(edge: .trailing) {
                                Button(role: .destructive) {
                                    Task { await client.uninstall(app: app) }
                                } label: {
                                    Label("삭제", systemImage: "trash")
                                }
                            }
                        }
                    }
                }
            }
            .navigationTitle("DroidPlay")
            .refreshable {
                await client.refresh()
            }
        }
    }

    private var statusText: String {
        switch client.mode {
        case "adb":
            return "ADB 연결됨 (\(client.activeSerial ?? "Android"))"
        case "demo":
            return "호스트 연결됨 (가상 데모 모드)"
        default:
            return "호스트 서버 미연결 (설정 탭 확인)"
        }
    }
}
