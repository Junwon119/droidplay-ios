import SwiftUI

struct ContentView: View {
    @EnvironmentObject var client: DroidPlayClient
    @State private var selectedTab = 0

    var body: some View {
        TabView(selection: $selectedTab) {
            LibraryView()
                .tabItem {
                    Label("게임", systemImage: "gamecontroller.fill")
                }
                .tag(0)

            APKInstallerView()
                .tabItem {
                    Label("APK 설치", systemImage: "arrow.down.doc.fill")
                }
                .tag(1)

            SettingsView()
                .tabItem {
                    Label("호스트 설정", systemImage: "server.rack")
                }
                .tag(2)
        }
        .tint(Color(red: 0.13, green: 0.77, blue: 0.37))
        .task {
            await client.refresh()
        }
        .fullScreenCover(item: $client.activeApp) { app in
            GameStreamView(app: app)
                .environmentObject(client)
        }
    }
}
