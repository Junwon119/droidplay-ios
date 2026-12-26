import SwiftUI

@main
struct DroidPlayApp: App {
    @StateObject private var client = DroidPlayClient()

    var body: some Scene {
        WindowGroup {
            ContentView()
                .environmentObject(client)
                .preferredColorScheme(.dark)
        }
    }
}
