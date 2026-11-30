import Foundation
import XCTest
import VirviARKit
@testable import VirviAR

/// Scan attendees from the app: a scanned wallet or pass claims at once; a name or anything typed is looked up and
/// confirmed first; then the next attendee.
@MainActor
final class HostSendTests: XCTestCase {
    private let base = URL(string: "https://virvi.test")!
    private let wallet = "0xabc0000000000000000000000000000000000001"
    private var transport: FakeTransport!
    private var api: AppBeatApi!

    private struct NoAttest: Attester {
        func assertion(for body: Data) async throws -> String { throw AttestUnsupported() }
    }

    override func setUp() async throws {
        transport = FakeTransport()
        let session = AppSession(baseUrl: base, transport: transport,
                                 store: MemorySessionStore(AppTokens(accessToken: "a1", refreshToken: "r1", userName: "Sam")))
        api = AppBeatApi(baseUrl: base, transport: transport, session: session, attest: NoAttest())
    }

    private func beat(used: Int = 3, cap: Int = 50) -> AppHostedBeat {
        AppHostedBeat(beatId: "b1", name: "Opening Night", imageUrl: "https://virvi.test/b1.png",
                      startsAt: "2026-11-27T18:00:00.000Z", endsAt: "2026-11-27T23:00:00.000Z", live: true, used: used, supplyCap: cap)
    }

    private func model() -> HostSendModel { HostSendModel(beat: beat(), api: api) }

    private func checkAnswers(wallet: String? = "0xabc0000000000000000000000000000000000001", name: String? = "steve.eth", pass: Bool = false) {
        transport.on("/scan/check") { _ in (200, ["wallet": wallet.map { $0 as Any } ?? NSNull(), "name": name.map { $0 as Any } ?? NSNull(), "pass": pass]) }
    }

    private func claimAnswers(wallet: String? = "0xabc0…0001", name: String? = nil, waiting: Bool = false) {
        transport.on("/scan") { _ in (200, ["result": "claimed", "wallet": wallet.map { $0 as Any } ?? NSNull(), "name": name.map { $0 as Any } ?? NSNull(), "waiting": waiting]) }
    }

    private func code(_ r: URLRequest) -> String? {
        ((try? JSONSerialization.jsonObject(with: r.httpBody ?? Data())) as? [String: Any])?["code"] as? String
    }

    func testTheHostPageSaysLiveEndedOrWhenItStarts() {
        let b = beat()
        XCTAssertEqual(HostCopy.when(b, now: AppBeatApi.date("2026-11-27T19:00:00.000Z")!), HostCopy.LIVE)
        XCTAssertEqual(HostCopy.when(b, now: AppBeatApi.date("2026-11-28T00:30:00.000Z")!), HostCopy.ENDED)
        XCTAssertTrue(HostCopy.when(b, now: AppBeatApi.date("2026-11-27T17:00:00.000Z")!).hasPrefix("Starts at "))
    }

    func testOnlyNamesAreLookedUpFirst() {
        XCTAssertTrue(HostSendModel.isName("Steve.ETH"))
        XCTAssertTrue(HostSendModel.isName("ethereum:steve.eth@1"))
        XCTAssertTrue(HostSendModel.isName(" pay.steve.eth?value=0 "))
        XCTAssertFalse(HostSendModel.isName(wallet))
        XCTAssertFalse(HostSendModel.isName("ethereum:\(wallet)@137"))
        XCTAssertFalse(HostSendModel.isName("virvi-pass:abc"))
        XCTAssertFalse(HostSendModel.isName("steve.eth.com"))
    }

    func testAScannedWalletClaimsAtOnceWithTheCodeAsScannedAndCountsIt() async {
        claimAnswers()
        let m = model()
        await m.scanned("ethereum:\(wallet)@137")
        XCTAssertEqual(code(transport.requests[0]), "ethereum:\(wallet)@137")
        XCTAssertEqual(transport.count("/scan/check"), 0)
        XCTAssertEqual(m.phase, .claimed(String(format: HostSendModel.CLAIMED, "0xabc0…0001")))
        XCTAssertEqual(m.used, 4)
    }

    func testAScannedPassThatWaitsForAWalletSaysSo() async {
        claimAnswers(wallet: nil, waiting: true)
        let m = model()
        await m.scanned("virvi-pass:u1.1.sig")
        XCTAssertEqual(m.phase, .claimed(HostSendModel.WAITING))
    }

    func testAScannedNameShowsItsWalletAndClaimsByTheWalletOnlyOnClaim() async {
        checkAnswers()
        claimAnswers(name: nil)
        let m = model()
        await m.scanned("steve.eth")
        XCTAssertEqual(m.phase, .confirm(.init(wallet: wallet, name: "steve.eth", pass: false, code: "steve.eth")))
        XCTAssertEqual(transport.count("/scan"), 0, "nothing claimed until the host says so")
        await m.confirm()
        XCTAssertEqual(code(transport.requests.last!), wallet, "the wallet shown, not the name again")
        XCTAssertEqual(m.phase, .claimed(String(format: HostSendModel.CLAIMED, "steve.eth")))
    }

    func testTypingIsAlwaysLookedUpFirstAndAPassClaimsByItsCode() async {
        checkAnswers(wallet: nil, name: nil, pass: true)
        claimAnswers()
        let m = model()
        m.typed = "  virvi-pass:u1.1.sig "
        await m.submitTyped()
        XCTAssertEqual(code(transport.requests[0]), "virvi-pass:u1.1.sig")
        XCTAssertEqual(m.phase, .confirm(.init(wallet: nil, name: nil, pass: true, code: "virvi-pass:u1.1.sig")))
        await m.confirm()
        XCTAssertEqual(code(transport.requests.last!), "virvi-pass:u1.1.sig")
    }

    func testTheServersReasonIsShown() async {
        transport.on("/scan") { _ in (409, ["error": "already_claimed", "message": "This person has already claimed this BEAT."]) }
        let m = model()
        await m.scanned(wallet)
        XCTAssertEqual(m.phase, .failed("This person has already claimed this BEAT."))
        XCTAssertEqual(m.used, 3)
    }

    func testTheSameRefusedCodeIsNotAskedAgainAndAgain() async {
        transport.on("/scan") { _ in (400, ["error": "bad_code", "message": "That isn't a wallet."]) }
        let m = model()
        await m.scanned("https://virvi.io")
        await m.scanned("https://virvi.io")
        XCTAssertEqual(transport.count("/scan"), 1)
    }

    func testOneScanAtATime() async {
        let released = Box(false)
        transport.on("/scan") { _ in
            while !released.value { try await Task.sleep(nanoseconds: 1_000_000) }
            return (200, ["result": "claimed", "wallet": "0xabc0…0001", "waiting": false])
        }
        let m = model()
        let first = Task { await m.scanned(self.wallet) }
        while m.phase == .scanning { await Task.yield() }
        await m.scanned("0xabc0000000000000000000000000000000000002")
        released.value = true
        await first.value
        XCTAssertEqual(transport.count("/scan"), 1)
    }

    func testTheAttendeeJustServedIsntClaimedAgainButTheNextOneIs() async {
        claimAnswers()
        let m = model()
        await m.scanned(wallet)
        m.next()
        await m.scanned(wallet)
        XCTAssertEqual(transport.count("/scan"), 1, "the served attendee's code still in view")
        XCTAssertEqual(m.phase, .scanning)
        await m.scanned("0xabc0000000000000000000000000000000000002")
        XCTAssertEqual(transport.count("/scan"), 2)
    }

    func testClosingTheScreenPutsTheAttendeeAway() async {
        checkAnswers()
        let m = model()
        m.typed = "steve.eth"
        await m.submitTyped()
        m.dismissed()
        XCTAssertEqual(m.phase, .scanning)
        XCTAssertEqual(m.typed, "")
        await m.confirm()
        XCTAssertEqual(transport.count("/scan"), 0, "reopening shows no old confirm card to claim from")
    }

    func testALookupThatAnswersAfterTheScreenClosedIsDropped() async {
        let released = Box(false)
        let wallet = self.wallet
        transport.on("/scan/check") { _ in
            while !released.value { try await Task.sleep(nanoseconds: 1_000_000) }
            return (200, ["wallet": wallet, "name": "steve.eth", "pass": false])
        }
        let m = model()
        let first = Task { await m.scanned("steve.eth") }
        while m.phase == .scanning { await Task.yield() }
        m.dismissed()
        released.value = true
        await first.value
        XCTAssertEqual(m.phase, .scanning)
    }

    private func beatsList() -> [String: Any] {
        let now = Date()
        let f = ISO8601DateFormatter()
        return ["__array": [[
            "id": "b1", "name": "Opening Night", "imageUrl": "https://virvi.test/b1.png", "status": "live", "retired": false,
            "startsAt": f.string(from: now.addingTimeInterval(-3600)), "endsAt": f.string(from: now.addingTimeInterval(3600)),
            "supplyCap": 50, "allowedClaims": NSNull(), "waitingCount": 0, "counts": ["claimed": 3, "minting": 0, "minted": 0, "failed": 0],
        ]]]
    }

    func testTheHostingListIsTheAccountsScannableBeatsAndEmptyOnAnError() async {
        let list = beatsList()
        transport.on("/api/beats/scannable") { _ in (200, list) }
        let h = HostingModel(api: api)
        await h.load()
        XCTAssertEqual(h.beats.map(\.beatId), ["b1"])
        XCTAssertEqual(h.beat("b1")?.used, 3)
        let failing = FakeTransport()
        failing.on("/api/beats/scannable") { _ in (500, ["error": "boom"]) }
        let session = AppSession(baseUrl: base, transport: failing,
                                 store: MemorySessionStore(AppTokens(accessToken: "a1", refreshToken: "r1", userName: "Sam")))
        let h2 = HostingModel(api: AppBeatApi(baseUrl: base, transport: failing, session: session, attest: NoAttest()))
        await h2.load()
        XCTAssertTrue(h2.beats.isEmpty)
    }

    func testSigningOutClearsTheHostingListAndALateAnswerIsDropped() async {
        let released = Box(false)
        let list = beatsList()
        transport.on("/api/beats/scannable") { _ in
            while !released.value { try await Task.sleep(nanoseconds: 1_000_000) }
            return (200, list)
        }
        let h = HostingModel(api: api)
        let loading = Task { await h.load() }
        while transport.count("/api/beats/scannable") == 0 { await Task.yield() }
        h.clear()
        released.value = true
        await loading.value
        XCTAssertTrue(h.beats.isEmpty, "the last account's BEATs don't come back")
    }
}
