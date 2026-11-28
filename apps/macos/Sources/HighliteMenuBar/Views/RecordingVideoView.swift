import AVFoundation
import AppKit
import QuartzCore
import SwiftUI

/// AppKit-backed video surface for the recording review window.
///
/// The review window previously used AVKit's SwiftUI `VideoPlayer`. On macOS
/// 27, creating that representable aborted inside AVKit's own class metadata
/// initialization while the window was being attached. Playback here is a
/// plain `AVPlayerLayer`, so showing the review window never instantiates
/// AVKit's SwiftUI bridge. The surrounding review view already owns the
/// play/pause and scrub controls.
struct RecordingVideoView: NSViewRepresentable {
    let player: AVPlayer

    func makeNSView(context: Context) -> RecordingPlayerSurface {
        let view = RecordingPlayerSurface()
        view.attach(player: player)
        return view
    }

    func updateNSView(_ nsView: RecordingPlayerSurface, context: Context) {
        nsView.attach(player: player)
    }

    static func dismantleNSView(_ nsView: RecordingPlayerSurface, coordinator: ()) {
        // Stop referencing the player while AppKit tears the window down; the
        // draft keeps the player and its time observer alive until the next
        // main-actor turn.
        nsView.detachPlayer()
    }
}

/// Layer-hosting view that renders one `AVPlayer` with aspect-fit scaling.
final class RecordingPlayerSurface: NSView {
    private let playerLayer = AVPlayerLayer()

    override init(frame frameRect: NSRect) {
        super.init(frame: frameRect)
        wantsLayer = true
        layer = playerLayer
        playerLayer.videoGravity = .resizeAspect
        playerLayer.backgroundColor = NSColor.black.cgColor
        updatePlayerLayerFrame()
    }

    @available(*, unavailable)
    required init?(coder: NSCoder) {
        fatalError("RecordingPlayerSurface does not support NSCoding")
    }

    override func setFrameSize(_ newSize: NSSize) {
        super.setFrameSize(newSize)
        updatePlayerLayerFrame()
    }

    override func layout() {
        super.layout()
        updatePlayerLayerFrame()
    }

    private func updatePlayerLayerFrame() {
        // Resizing a layer-hosting view must not animate the video surface.
        CATransaction.begin()
        CATransaction.setDisableActions(true)
        playerLayer.frame = bounds
        CATransaction.commit()
    }

    func attach(player: AVPlayer) {
        playerLayer.player = player
    }

    func detachPlayer() {
        playerLayer.player = nil
    }
}
