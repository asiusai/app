import Foundation

/// Search and routing use the existing encrypted device RPCs over either transport.
@MainActor public final class NavigationSearch {
    private let session: DeviceSession
    public init(session: DeviceSession) { self.session = session }

    public func search(_ text: String, searchSession: String, position: NavigationPoint?, peer: String) async throws -> [SessionObject] {
        let text = text.trimmingCharacters(in: .whitespacesAndNewlines)
        guard text.count >= 3 else { return [] }
        var params: SessionObject = ["query": String(text.prefix(256)), "session": searchSession, "language": Locale.current.languageCode ?? "en"]
        if let position { params.merge(position.json) { _, value in value } }
        let result = try await session.call(peer: peer, method: "searchNavigation", params: params, timeout: 45) as? SessionObject
        try Task.checkCancellation()
        return result?["suggestions"] as? [SessionObject] ?? []
    }
    public func retrieve(_ suggestion: SessionObject, searchSession: String, peer: String) async throws -> NavigationPlace {
        guard let id = suggestion["mapbox_id"] as? String else { throw SessionError("Invalid search result") }
        let result = try await session.call(peer: peer, method: "retrieveNavigationLocation", params: ["mapboxId": id, "session": searchSession], timeout: 45) as? SessionObject
        try Task.checkCancellation()
        guard let point = NavigationPoint(result),
              let place = NavigationPlace(point.json.merging([
                "name": suggestion["name"] as? String ?? "Destination", "address": suggestion["full_address"] as? String ?? suggestion["place_formatted"] as? String ?? ""
              ]) { _, value in value }) else { throw SessionError("Search returned an invalid location") }
        return place
    }
    public func recent(peer: String) async throws -> [NavigationPlace] {
        let result = try await session.call(peer: peer, method: "getRecentNavDestinations")
        try Task.checkCancellation()
        return (result as? [SessionObject] ?? []).prefix(20).compactMap(NavigationPlace.init)
    }
    public func navigate(peer: String, place: NavigationPlace) async throws {
        try Task.checkCancellation()
        guard session.selectedPeer == peer else { throw SessionError("The selected device changed") }
        let result = try await session.call(peer: peer, method: "setNavDestination", params: place.json) as? SessionObject
        try Task.checkCancellation()
        guard (result?["success"] as? NSNumber)?.intValue == 1 else { throw SessionError("The device did not accept the destination") }
    }
    public func stop(peer: String) async throws {
        let result = try await session.call(peer: peer, method: "clearNavDestination") as? SessionObject
        guard (result?["success"] as? NSNumber)?.intValue == 1 else { throw SessionError("The device did not end navigation") }
    }
}
