import AVFoundation
import AppKit
import XCTest
@testable import HighliteMenuBar

@MainActor
final class RecordingVideoViewTests: XCTestCase {
    func testSurfaceRendersTheDraftPlayerInAnAVPlayerLayer() {
        _ = NSApplication.shared
        let player = AVPlayer()
        let surface = RecordingPlayerSurface(
            frame: NSRect(x: 0, y: 0, width: 640, height: 360)
        )

        surface.attach(player: player)
        surface.layout()

        guard let layer = surface.layer as? AVPlayerLayer else {
            return XCTFail("The review surface must be backed by an AVPlayerLayer")
        }
        XCTAssertTrue(layer.player === player)
        XCTAssertEqual(layer.videoGravity, .resizeAspect)
        XCTAssertEqual(layer.frame.size, surface.bounds.size)
    }

    func testDetachStopsTheSurfaceFromReferencingThePlayer() {
        _ = NSApplication.shared
        let player = AVPlayer()
        let surface = RecordingPlayerSurface()

        surface.attach(player: player)
        surface.detachPlayer()

        XCTAssertNil((surface.layer as? AVPlayerLayer)?.player)
    }
}
