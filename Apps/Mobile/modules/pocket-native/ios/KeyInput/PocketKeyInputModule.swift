import AVFoundation
import ExpoModulesCore
import MediaPlayer
import UIKit

@Record
struct PocketKeyInputPressEvent {
  var command: String = "toggle"
  var source: String = "volume"
}

/// JS module `PocketKeyInput` (`src/types.ts` `PocketKeyInputNativeModule`): the Bluetooth remote
/// shutter and volume-key record on iPhone (OpenPocketCine `38ae03a`, `d84b86b`; OpenCine
/// `MonitorRemoteShutter`).
///
/// iOS gives apps no volume-button events. While armed (JS arms it only with the live view in
/// front), this observes the system output volume, which a press of a volume key, or a camera
/// remote that pairs as a keyboard and sends volume up, changes. Each change that this module did
/// not make counts as one `toggle` press (presses within 0.6 s count once), and the volume is put
/// straight back to its anchor through a hidden `MPVolumeView`, so the operator's volume does not
/// drift and the next press always moves it. The anchor is the volume at arming, kept between 1/16
/// and 15/16 so both keys always move it. Disarming puts back the volume the operator had.
///
/// Observing the volume needs an active audio session: `.playback` mixing with others when nothing
/// else configured one (a running stream's `.playAndRecord` is kept as it is). Media keys (play /
/// pause) are not taken on iOS; remotes that send only those do nothing here. VERIFY on device:
/// the system volume HUD may flash on each press.
@ExpoModule("PocketKeyInput")
public final class PocketKeyInputModule: Module {
  @Event("onPress")
  var onPress: (PocketKeyInputPressEvent) -> Void

  // ---- main thread ----
  private var armed = false
  private var observation: NSKeyValueObservation?
  private var volumeView: MPVolumeView?
  private var anchor: Float = 0.5
  private var original: Float?
  private var activatedSession = false
  private var ignoreUntil = Date.distantPast
  private var lastPress = Date.distantPast

  private static let selfInflictedWindow: TimeInterval = 0.4
  private static let debounce: TimeInterval = 0.6

  @JS
  func isAvailable() -> Bool {
    true
  }

  @JS
  func arm() {
    DispatchQueue.main.async { self.armOnMain() }
  }

  @JS
  func disarm() {
    DispatchQueue.main.async { self.disarmOnMain() }
  }

  public override func willDestroy() {
    DispatchQueue.main.async { self.disarmOnMain() }
  }

  private func armOnMain() {
    guard !armed else { return }
    let session = AVAudioSession.sharedInstance()
    if session.category != .playAndRecord && session.category != .playback {
      do {
        try session.setCategory(.playback, mode: .default, options: [.mixWithOthers])
        try session.setActive(true)
        activatedSession = true
      } catch {
        return
      }
    } else {
      try? session.setActive(true)
    }
    armed = true
    lastPress = .distantPast
    installVolumeView()
    let volume = session.outputVolume
    original = volume
    anchor = min(max(volume, 1.0 / 16.0), 15.0 / 16.0)
    if anchor != volume { setVolume(anchor) }
    observation = session.observe(\.outputVolume, options: [.new]) { [weak self] _, change in
      guard let value = change.newValue else { return }
      DispatchQueue.main.async { self?.volumeChanged(value) }
    }
  }

  private func disarmOnMain() {
    guard armed else { return }
    armed = false
    observation?.invalidate()
    observation = nil
    if let original { setVolume(original) }
    original = nil
    // Let the restore reach the slider before the view goes.
    let view = volumeView
    volumeView = nil
    DispatchQueue.main.asyncAfter(deadline: .now() + 0.3) { view?.removeFromSuperview() }
    if activatedSession {
      activatedSession = false
      try? AVAudioSession.sharedInstance().setActive(false, options: .notifyOthersOnDeactivation)
    }
  }

  private func volumeChanged(_ value: Float) {
    guard armed else { return }
    let now = Date()
    // Our own re-anchoring reports back too.
    if now < ignoreUntil { return }
    if abs(value - anchor) < 0.001 { return }
    setVolume(anchor)
    guard now.timeIntervalSince(lastPress) >= Self.debounce else { return }
    lastPress = now
    onPress(PocketKeyInputPressEvent(command: "toggle", source: "volume"))
  }

  /// A 1×1 pt, nearly transparent `MPVolumeView` in the key window: present, so the system lets
  /// its slider set the volume, but not visible. Leased only while armed.
  private func installVolumeView() {
    guard volumeView == nil else { return }
    let window = UIApplication.shared.connectedScenes
      .compactMap { $0 as? UIWindowScene }
      .flatMap(\.windows)
      .first { $0.isKeyWindow }
    let view = MPVolumeView(frame: CGRect(x: -100, y: -100, width: 1, height: 1))
    view.alpha = 0.02
    view.isUserInteractionEnabled = false
    window?.addSubview(view)
    volumeView = view
  }

  private func setVolume(_ value: Float) {
    guard let slider = volumeView?.subviews.compactMap({ $0 as? UISlider }).first else { return }
    ignoreUntil = Date().addingTimeInterval(Self.selfInflictedWindow)
    slider.value = value
    slider.sendActions(for: .valueChanged)
  }
}
