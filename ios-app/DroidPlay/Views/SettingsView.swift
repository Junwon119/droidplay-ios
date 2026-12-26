import SwiftUI

struct SettingsView: View {
    @EnvironmentObject var client: DroidPlayClient

    var body: some View {
        NavigationStack {
            Form {
                Section("DroidPlay 호스트 서버") {
                    TextField("http://192.168.0.10:8787", text: $client.serverURL)
                        .keyboardType(.URL)
                        .textInputAutocapitalization(.never)
                        .autocorrectionDisabled(true)
                        .font(.body.monospaced())

                    Button("연결 테스트 및 새로고침") {
                        Task { await client.refresh() }
                    }
                    .foregroundStyle(.green)
                }

                Section("동작 방식 안내") {
                    Text("iOS는 자체적으로 Android APK(ART/Linux 바이너리)를 실행할 수 없습니다. DroidPlay는 Docker Redroid 또는 PC/서버의 Android 런타임에 APK를 설치·실행하고, iPhone으로 화면 스트리밍과 터치·게임패드 입력을 실시간 연결합니다.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .navigationTitle("호스트 설정")
        }
    }
}
