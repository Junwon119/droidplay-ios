import SwiftUI
import UniformTypeIdentifiers

struct APKInstallerView: View {
    @EnvironmentObject var client: DroidPlayClient
    @State private var showingPicker = false

    private var apkContentTypes: [UTType] {
        if let apk = UTType(filenameExtension: "apk") {
            return [apk, .data]
        }
        return [.data]
    }

    var body: some View {
        NavigationStack {
            VStack(spacing: 20) {
                VStack(spacing: 12) {
                    Image(systemName: "arrow.down.app.fill")
                        .font(.system(size: 52))
                        .foregroundStyle(.green)

                    Text("iOS 파일 앱에서 .apk 설치")
                        .font(.title3.bold())

                    Text("iPhone에 저장된 Android .apk 파일을 선택하면 연결된 Android 호스트(Redroid/ADB)에 자동으로 분석·설치합니다.")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.center)
                        .padding(.horizontal)

                    Button {
                        showingPicker = true
                    } label: {
                        Label(client.isUploadingAPK ? "설치 진행 중…" : ".apk 파일 선택하기", systemImage: "folder.badge.plus")
                            .font(.headline)
                            .frame(maxWidth: .infinity)
                            .padding(.vertical, 12)
                    }
                    .buttonStyle(.borderedProminent)
                    .tint(.green)
                    .disabled(client.isUploadingAPK)
                    .padding(.top, 8)
                }
                .padding(24)
                .background(Color(.secondarySystemBackground))
                .clipShape(RoundedRectangle(cornerRadius: 18))
                .padding(.horizontal)

                if client.isUploadingAPK {
                    ProgressView("APK 전송 및 ADB 설치 중…")
                        .padding()
                }

                if let status = client.statusMessage {
                    Label(status, systemImage: "checkmark.circle.fill")
                        .font(.footnote.weight(.medium))
                        .foregroundStyle(.green)
                        .padding(.horizontal)
                }

                if let err = client.errorMessage {
                    Label(err, systemImage: "exclamationmark.triangle.fill")
                        .font(.footnote)
                        .foregroundStyle(.red)
                        .padding(.horizontal)
                }

                Spacer()
            }
            .padding(.top, 24)
            .navigationTitle("APK 설치")
            .fileImporter(
                isPresented: $showingPicker,
                allowedContentTypes: apkContentTypes,
                allowsMultipleSelection: false
            ) { result in
                switch result {
                case .success(let urls):
                    if let url = urls.first {
                        Task { await client.installAPK(fileURL: url) }
                    }
                case .failure(let error):
                    client.errorMessage = error.localizedDescription
                }
            }
        }
    }
}
