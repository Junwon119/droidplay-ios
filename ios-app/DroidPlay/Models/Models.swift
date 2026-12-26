import Foundation

struct ScreenSize: Codable {
    let width: Int
    let height: Int
}

struct AndroidApp: Codable, Identifiable, Equatable {
    var id: String { packageName }
    let packageName: String
    let appName: String
    let versionName: String?
    let sizeBytes: Int?
    let abis: [String]?
    let source: String?
    let accent: String?
}

struct StatusResponse: Codable {
    let ok: Bool
    let mode: String?
    let activeSerial: String?
    let screenSize: ScreenSize?
    let activeApp: AndroidApp?
    let error: String?
}

struct AppsResponse: Codable {
    let ok: Bool
    let mode: String?
    let apps: [AndroidApp]?
    let activeApp: AndroidApp?
    let error: String?
}

struct ApkMetadata: Codable {
    let packageName: String
    let appName: String
    let versionName: String
    let abis: [String]
    let sizeBytes: Int
}

struct InstallResponse: Codable {
    let ok: Bool
    let mode: String?
    let output: String?
    let apk: ApkMetadata?
    let app: AndroidApp?
    let error: String?
}

struct LaunchResponse: Codable {
    let ok: Bool
    let mode: String?
    let app: AndroidApp?
    let error: String?
}
