@preconcurrency import AVFoundation
import Observation
import SwiftUI
import VirviARKit

/// The BEATs the signed-in account can scan attendees for, live now or starting within a day (`AppBeatApi.hosting()`).
/// Empty on any error: the Hosting section just doesn't show.
@MainActor
@Observable
final class HostingModel {
    static let TITLE = "Hosting"

    private(set) var beats: [AppHostedBeat] = []
    @ObservationIgnored private let api: AppBeatApi
    /// Bumped by each load and by `clear()`, so a list answering after a newer load or a sign-out is dropped.
    @ObservationIgnored private var generation = 0

    init(api: AppBeatApi) { self.api = api }

    func load() async {
        generation += 1
        let mine = generation
        let answer = await api.hosting()
        guard mine == generation else { return }
        switch answer {
        case .ok(let list): beats = list
        case .error: beats = []
        }
    }

    func beat(_ id: String) -> AppHostedBeat? { beats.first { $0.beatId == id } }

    /// The account changed (signed out, or someone else signed in): the last account's BEATs go at once.
    func clear() {
        generation += 1
        beats = []
    }

    /// The send screen's model for one of these BEATs.
    func sender(_ beat: AppHostedBeat) -> HostSendModel { HostSendModel(beat: beat, api: api) }
}

/// Scan attendees from the app (the website's "Scan attendees", same route): a scanned wallet QR or BEAT pass claims at
/// once, as at the door on the website; a scanned .eth name, or anything typed, is looked up first and claims only once
/// the host has seen the wallet and tapped Claim. Then the next attendee.
@MainActor
@Observable
final class HostSendModel {
    static let TITLE = "Scan attendees"
    static let PROMPT = "Scan each attendee's wallet QR code or BEAT pass to claim their BEAT, or type their address or .eth name."
    static let CLAIMED = "Claimed for %@"
    static let WAITING = "Claimed. It waits on their Virvi account until they link a wallet."
    static let PASS = "Their BEAT pass"
    static let NEXT = "Next attendee"
    static let LOOK_UP = "Look up"
    static let CLAIM = "Claim"
    static let TYPED_PLACEHOLDER = "0x… or name.eth"

    /// Who a looked-up code is, on the confirm card; `code` is what was scanned or typed.
    struct Who: Equatable {
        var wallet: String?
        var name: String?
        var pass: Bool
        var code: String
    }

    enum Phase: Equatable {
        case scanning
        case looking
        case confirm(Who)
        case claiming
        case claimed(String)
        case failed(String)
    }

    var typed = ""
    private(set) var phase: Phase = .scanning
    private(set) var used: Int
    let supplyCap: Int
    let beatId: String
    @ObservationIgnored private let api: AppBeatApi
    /// The last code the camera gave: while it is refused, the same code in view isn't asked about again.
    @ObservationIgnored private var lastScan: String?
    /// The code of the attendee just claimed for: still held up after "Next attendee", so it is ignored until another shows.
    @ObservationIgnored private var served: String?
    /// The scanned code being looked up, confirmed or claimed (nil when typed).
    @ObservationIgnored private var source: String?
    /// Bumped when the screen is put away, so an answer arriving afterwards doesn't bring the old attendee back.
    @ObservationIgnored private var generation = 0

    init(beat: AppHostedBeat, api: AppBeatApi) {
        beatId = beat.beatId
        used = beat.used
        supplyCap = beat.supplyCap
        self.api = api
    }

    /// A `.eth` name, bare or as an `ethereum:` link: looked up and confirmed before it claims.
    static func isName(_ raw: String) -> Bool {
        var s = raw.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        if s.hasPrefix("ethereum:") { s.removeFirst("ethereum:".count) }
        if let cut = s.firstIndex(where: { $0 == "?" || $0 == "@" || $0 == "/" }) { s = String(s[..<cut]) }
        return s.hasSuffix(".eth")
    }

    /// Only while waiting for an attendee: a lookup, a confirm card or a result on screen ignores the camera.
    private var takesInput: Bool {
        switch phase {
        case .scanning, .failed: return true
        default: return false
        }
    }

    /// A code the camera read. The camera reports a code in view over and over, so only one is handled at a time.
    func scanned(_ raw: String) async {
        guard takesInput, raw != served else { return }
        if case .failed = phase, raw == lastScan { return }
        served = nil
        lastScan = raw
        source = raw
        if Self.isName(raw) { await look(raw) } else { await claim(raw, shown: nil) }
    }

    /// The typed address, .eth name or pasted link: looked up, then confirmed.
    func submitTyped() async {
        let s = typed.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !s.isEmpty, takesInput else { return }
        source = nil
        await look(s)
    }

    private func look(_ code: String) async {
        phase = .looking
        let gen = generation
        let answer = await api.checkScan(beatId, code: code)
        guard gen == generation else { return }
        switch answer {
        case .ok(let c): phase = .confirm(Who(wallet: c.wallet, name: c.name, pass: c.pass, code: code))
        case .error(let e): phase = .failed(e.message)
        }
    }

    /// Claims for the attendee on the confirm card: by the wallet shown (so a name can't point somewhere else by now),
    /// or by the pass.
    func confirm() async {
        guard case .confirm(let who) = phase else { return }
        await claim(who.wallet ?? who.code, shown: who)
    }

    private func claim(_ code: String, shown: Who?) async {
        phase = .claiming
        let gen = generation
        let answer = await api.scan(beatId, code: code)
        if case .ok = answer { used += 1 }
        guard gen == generation else { return }
        switch answer {
        case .ok(let r):
            served = source
            if r.waiting { phase = .claimed(Self.WAITING) }
            else { phase = .claimed(String(format: Self.CLAIMED, shown?.name ?? r.name ?? r.wallet ?? shown?.wallet.map(shortWallet) ?? "")) }
        case .error(let e): phase = .failed(e.message)
        }
    }

    /// The screen was closed: the next time it opens, it starts at the camera, not on this attendee's card.
    /// A claim already on its way is left to finish.
    func dismissed() {
        if case .claiming = phase { return }
        generation += 1
        next()
    }

    /// Back to the camera for the next attendee (also how a refusal or a confirm card is put away).
    func next() {
        typed = ""
        lastScan = nil
        source = nil
        phase = .scanning
    }
}

enum HostCopy {
    static let LIVE = "Live"
    static let STARTS_AT = "Starts at %@"
    static let OPENS_WHEN_LIVE = "Opens when the BEAT starts."
    static let SENT_COUNT = "%d / %d claimed"
    static let CAMERA_OFF = "Allow camera access in Settings to scan, or type the address or .eth name."
    static let DONE = "Done"

    static func count(used: Int, cap: Int) -> String { String(format: SENT_COUNT, used, cap) }

    static let ENDED = "Ended · still open for claims"

    /// "Live", "Ended · still open for claims", or when it starts ("Starts at 6:00 PM", with the day when it isn't today).
    static func when(_ beat: AppHostedBeat, now: Date = Date()) -> String {
        if beat.isOver(at: now) { return ENDED }
        if beat.isLive(at: now) { return LIVE }
        guard let date = AppBeatApi.date(beat.startsAt) else { return String(format: STARTS_AT, beat.startsAt) }
        let time = Calendar.current.isDateInToday(date)
            ? date.formatted(date: .omitted, time: .shortened)
            : date.formatted(.dateTime.weekday(.abbreviated).hour().minute())
        return String(format: STARTS_AT, time)
    }
}

/// A hosted BEAT in the Hosting section.
struct HostedBeatRow: View {
    let beat: AppHostedBeat

    var body: some View {
        HStack(spacing: 12) {
            BeatThumb(url: beat.imageUrl)
            VStack(alignment: .leading, spacing: 2) {
                Text(beat.name).font(.headline)
                Text("\(HostCopy.when(beat)) · \(HostCopy.count(used: beat.used, cap: beat.supplyCap))")
                    .font(.subheadline).foregroundStyle(beat.isLive(at: Date()) ? .green : .secondary)
            }
            Spacer(minLength: 0)
            Image(systemName: "chevron.right").font(.footnote.weight(.semibold)).foregroundStyle(.tertiary)
        }
        .contentShape(Rectangle())
    }
}

struct BeatThumb: View {
    let url: String
    var body: some View {
        AsyncImage(url: URL(string: url)) { image in
            image.resizable().scaledToFill()
        } placeholder: {
            Image(systemName: "star.circle").font(.system(size: 28)).foregroundStyle(.secondary)
        }
        .frame(width: 52, height: 52)
        .clipShape(RoundedRectangle(cornerRadius: 10))
    }
}

/// A hosted BEAT's page: its picture, whether it's live, how many are out, and "Scan attendees" once it's live.
struct HostBeatPage: View {
    let beat: AppHostedBeat
    let hosting: HostingModel
    @State private var model: HostSendModel?
    @State private var sending = false

    var body: some View {
        let used = model?.used ?? beat.used
        // Checked again every few seconds, so a page opened before the start turns its button on when it begins
        TimelineView(.periodic(from: .now, by: 5)) { context in
            let live = beat.isLive(at: context.date)
            ScrollView {
                VStack(spacing: 16) {
                    AsyncImage(url: URL(string: beat.imageUrl)) { image in
                        image.resizable().scaledToFit()
                    } placeholder: { Color.clear.frame(height: 1) }
                        .frame(maxHeight: 280)
                        .clipShape(RoundedRectangle(cornerRadius: 16))
                    Text(beat.name).font(.title2.weight(.semibold)).multilineTextAlignment(.center)
                    Text(HostCopy.when(beat, now: context.date)).font(.headline).foregroundStyle(live ? .green : .secondary)
                    Text(HostCopy.count(used: used, cap: beat.supplyCap)).font(.subheadline).foregroundStyle(.secondary)
                    Button { sending = true } label: {
                        Label(HostSendModel.TITLE, systemImage: "qrcode.viewfinder").frame(maxWidth: .infinity)
                    }
                    .buttonStyle(.borderedProminent)
                    .controlSize(.large)
                    .disabled(!live)
                    if !live { Text(HostCopy.OPENS_WHEN_LIVE).font(.footnote).foregroundStyle(.secondary) }
                }
                .padding(16)
            }
        }
        .navigationBarTitleDisplayMode(.inline)
        .onAppear { if model == nil { model = hosting.sender(beat) } }
        .sheet(isPresented: $sending, onDismiss: { model?.dismissed() }) {
            if let model { SendToWalletView(model: model) { sending = false } }
        }
    }
}

/// The scan screen: the camera on top, the typed address under it, then who it is and Claim, or how it went.
struct SendToWalletView: View {
    @Bindable var model: HostSendModel
    let done: () -> Void
    @State private var cameraAllowed = AVCaptureDevice.authorizationStatus(for: .video) != .denied
        && AVCaptureDevice.authorizationStatus(for: .video) != .restricted

    var body: some View {
        NavigationStack {
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Text(HostSendModel.PROMPT).font(.subheadline).foregroundStyle(.secondary)
                    scanner
                    HStack {
                        TextField(HostSendModel.TYPED_PLACEHOLDER, text: $model.typed)
                            .textInputAutocapitalization(.never)
                            .autocorrectionDisabled()
                            .keyboardType(.asciiCapable)
                            .submitLabel(.search)
                            .onSubmit { Task { await model.submitTyped() } }
                            .textFieldStyle(.roundedBorder)
                        Button(HostSendModel.LOOK_UP) { Task { await model.submitTyped() } }
                            .buttonStyle(.bordered)
                            .disabled(model.typed.trimmingCharacters(in: .whitespaces).isEmpty || busy)
                    }
                    status
                    Text(HostCopy.count(used: model.used, cap: model.supplyCap))
                        .font(.footnote).foregroundStyle(.secondary).frame(maxWidth: .infinity)
                }
                .padding(16)
            }
            .navigationTitle(HostSendModel.TITLE)
            .navigationBarTitleDisplayMode(.inline)
            .toolbar { ToolbarItem(placement: .confirmationAction) { Button(HostCopy.DONE, action: done) } }
        }
    }

    private var busy: Bool {
        switch model.phase {
        case .looking, .claiming: return true
        default: return false
        }
    }

    @ViewBuilder private var scanner: some View {
        Group {
            if cameraAllowed {
                QRScannerView { code in Task { await model.scanned(code) } }
            } else {
                Text(HostCopy.CAMERA_OFF).font(.footnote).foregroundStyle(.secondary).padding()
                    .frame(maxWidth: .infinity, maxHeight: .infinity)
                    .background(Color(.secondarySystemBackground))
            }
        }
        .frame(height: 260)
        .clipShape(RoundedRectangle(cornerRadius: 16))
        .task {
            if AVCaptureDevice.authorizationStatus(for: .video) == .notDetermined {
                cameraAllowed = await AVCaptureDevice.requestAccess(for: .video)
            }
        }
    }

    @ViewBuilder private var status: some View {
        switch model.phase {
        case .scanning: EmptyView()
        case .looking, .claiming: ProgressView().frame(maxWidth: .infinity)
        case .confirm(let who):
            card {
                if who.pass { Text(HostSendModel.PASS).font(.headline) }
                if let name = who.name { Text(name).font(.headline) }
                if let wallet = who.wallet {
                    Text(shortWallet(wallet)).font(.system(.body, design: .monospaced)).foregroundStyle(.secondary)
                }
                HStack {
                    Button(HostSendModel.CLAIM) { Task { await model.confirm() } }.buttonStyle(.borderedProminent)
                    Button(HostSendModel.NEXT) { model.next() }.buttonStyle(.bordered)
                }
                .controlSize(.large)
            }
        case .claimed(let text):
            card {
                Label(text, systemImage: "checkmark.circle.fill").font(.headline).foregroundStyle(.green)
                Button(HostSendModel.NEXT) { model.next() }.buttonStyle(.borderedProminent).controlSize(.large)
            }
        case .failed(let message):
            card {
                Text(message)
                Button(HostSendModel.NEXT) { model.next() }.buttonStyle(.bordered)
            }
        }
    }

    private func card<C: View>(@ViewBuilder _ content: () -> C) -> some View {
        VStack(alignment: .leading, spacing: 10, content: content)
            .padding(14)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color(.secondarySystemBackground), in: RoundedRectangle(cornerRadius: 14))
    }
}

/// The phone's back camera reading QR codes only, for the send screen. It runs while it is on screen and stops when it
/// goes (the Scan tab's AR camera is already off while the BEATs tab is up). Codes come on the main thread.
struct QRScannerView: UIViewRepresentable {
    let found: @MainActor (String) -> Void

    func makeCoordinator() -> Coordinator { Coordinator(found: found) }

    func makeUIView(context: Context) -> PreviewView {
        let view = PreviewView()
        view.backgroundColor = .black
        view.previewLayer.videoGravity = .resizeAspectFill
        view.previewLayer.session = context.coordinator.session
        context.coordinator.start()
        return view
    }

    func updateUIView(_ uiView: PreviewView, context: Context) { context.coordinator.found = found }

    static func dismantleUIView(_ uiView: PreviewView, coordinator: Coordinator) { coordinator.stop() }

    final class PreviewView: UIView {
        override class var layerClass: AnyClass { AVCaptureVideoPreviewLayer.self }
        var previewLayer: AVCaptureVideoPreviewLayer { layer as! AVCaptureVideoPreviewLayer }
    }

    final class Coordinator: NSObject, AVCaptureMetadataOutputObjectsDelegate, @unchecked Sendable {
        let session = AVCaptureSession()
        var found: @MainActor (String) -> Void
        private let queue = DispatchQueue(label: "io.virvi.ar.qr")

        init(found: @escaping @MainActor (String) -> Void) {
            self.found = found
            super.init()
            let output = AVCaptureMetadataOutput()
            guard let device = AVCaptureDevice.default(.builtInWideAngleCamera, for: .video, position: .back),
                  let input = try? AVCaptureDeviceInput(device: device),
                  session.canAddInput(input), session.canAddOutput(output) else { return }
            session.beginConfiguration()
            session.addInput(input)
            session.addOutput(output)
            if output.availableMetadataObjectTypes.contains(.qr) { output.metadataObjectTypes = [.qr] }
            output.setMetadataObjectsDelegate(self, queue: .main)
            session.commitConfiguration()
        }

        func start() {
            let session = session
            queue.async { if !session.isRunning, !session.inputs.isEmpty { session.startRunning() } }
        }

        func stop() {
            let session = session
            queue.async { if session.isRunning { session.stopRunning() } }
        }

        func metadataOutput(_ output: AVCaptureMetadataOutput, didOutput metadataObjects: [AVMetadataObject], from connection: AVCaptureConnection) {
            guard let code = metadataObjects.compactMap({ ($0 as? AVMetadataMachineReadableCodeObject)?.stringValue }).first else { return }
            MainActor.assumeIsolated { found(code) }
        }
    }
}
