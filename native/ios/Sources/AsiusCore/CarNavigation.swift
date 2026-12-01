import Foundation

/// CarPlay and the phone share one authenticated session, including while the phone is locked.
public struct SessionActivity {
    private var owners = Set<String>()
    public init() {}
    public var isActive: Bool { !owners.isEmpty }
    public mutating func set(_ owner: String, active: Bool) {
        if active { owners.insert(owner) } else { owners.remove(owner) }
    }
}

/// Stop local guidance immediately while the device acknowledges cancellation.
/// Missing telemetry must not let the old trip restart after a reconnect.
public struct CarNavigationCancellation {
    private var cancelled: (peer: String, destination: String)?
    public init() {}
    public mutating func cancel(peer: String, destination: NavigationPlace?) {
        cancelled = destination.map { (peer, $0.key) }
    }
    public mutating func resume() { cancelled = nil }
    public mutating func blocks(peer: String, state: CarNavigationState) -> Bool {
        guard let cancelled else { return false }
        if cancelled.peer != peer || (state.fresh && state.destination?.key != cancelled.destination) {
            self.cancelled = nil
            return false
        }
        return true
    }
}

public struct NavigationPoint: Equatable {
    public let latitude: Double
    public let longitude: Double
    public init?(_ value: SessionObject?) {
        guard let lat = number(value?["latitude"]), let lon = number(value?["longitude"]),
              (-85...85).contains(lat), (-180...180).contains(lon) else { return nil }
        latitude = lat; longitude = lon
    }
    public var json: SessionObject { ["latitude": latitude, "longitude": longitude] }
}

public struct NavigationPlace: Equatable {
    public let point: NavigationPoint
    public let name: String
    public let address: String
    public init?(_ value: SessionObject?) {
        guard let point = NavigationPoint(value) else { return nil }
        self.point = point
        name = String((value?["name"] as? String ?? "Destination").prefix(256))
        address = String((value?["address"] as? String ?? "").prefix(1024))
    }
    public var json: SessionObject { point.json.merging(["name": name, "address": address]) { _, value in value } }
    public var key: String { "\(point.latitude),\(point.longitude)" }
}

public struct NavigationManeuver: Equatable {
    public let text: String
    public let secondary: String
    public let type: String
    public let modifier: String
    public let distance: Double
    public let remainingDistance: Double
    public let remainingTime: Double
    public init?(_ value: SessionObject?) {
        guard let value, let text = value["maneuverPrimaryText"] as? String,
              let distance = number(value["maneuverDistance"]), distance >= -25,
              let remaining = number(value["distanceRemaining"]), remaining >= 0,
              let seconds = number(value["timeRemaining"]), seconds >= 0 else { return nil }
        self.text = text; secondary = value["maneuverSecondaryText"] as? String ?? ""
        type = value["maneuverType"] as? String ?? ""; modifier = value["maneuverModifier"] as? String ?? ""
        self.distance = max(0, distance); remainingDistance = remaining; remainingTime = seconds
    }
    public var key: String { "\(type):\(modifier):\(text):\(secondary)" }
    public var symbol: String {
        if type == "arrive" { return "flag.checkered" }
        if type.contains("roundabout") || type.contains("rotary") { return "arrow.triangle.turn.up.right.circle" }
        if modifier.contains("uturn") { return "arrow.uturn.down" }
        if modifier.contains("left") { return "arrow.turn.up.left" }
        if modifier.contains("right") { return "arrow.turn.up.right" }
        return "arrow.up"
    }
}

public struct CarNotice: Equatable {
    public let title: String
    public let detail: String
    public let urgent: Bool
    public var key: String { "\(title):\(detail):\(urgent)" }
}

/// Device data is authoritative. Never replace a device route with a phone-calculated route.
public struct CarNavigationState {
    public let fresh: Bool
    public let started: Bool?
    public let position: NavigationPoint?
    public let heading: Double?
    public let destination: NavigationPlace?
    public let routeRevision: String?
    public let routeStatus: String
    public let instruction: NavigationManeuver?
    public let metric: Bool
    public let speed: Int?
    public let cruise: Int?
    public let gpu: Bool?
    public let notice: CarNotice?
    public let connection: String

    public init(event: SessionObject?, snapshot: SessionObject = [:], peer: String = "", now: Double = Date().timeIntervalSince1970 * 1000) {
        let received = number(event?["receivedAt"]) ?? 0
        fresh = received > 0 && (0..<5000).contains(now - received)
        let payload = fresh ? event?["payload"] as? SessionObject : nil
        let services = payload?["services"] as? SessionObject ?? [:]
        let params = payload?["params"] as? SessionObject ?? [:]
        let device = services["deviceState"] as? SessionObject
        started = flag(device?["started"])
        destination = NavigationPlace(params["NavDestination"] as? SessionObject)
        let navigation = payload?["navigation"] as? SessionObject
        let routeMatches = NavigationPoint(navigation?["destination"] as? SessionObject) == destination?.point && destination != nil
        routeStatus = routeMatches ? navigation?["status"] as? String ?? "loading" : "idle"
        routeRevision = routeMatches && routeStatus == "ready" ? navigation?["revision"] as? String : nil
        metric = flag(params["IsMetric"]) ?? true
        gpu = flag(device?["chestnutPresent"])
        let sampledAt = number(payload?["sampledAt"])
        let gps = ["gpsLocation", "gpsLocationExternal"].compactMap { name -> (value: SessionObject, age: Double)? in
            guard let value = services[name] as? SessionObject,
                  flag(value["hasFix"]) == true, NavigationPoint(value) != nil else { return nil }
            let age: Double
            if let sampledAt, let sampleTime = number(value["sampleMonoTime"]) {
                // Device monotonic timestamps share a clock. The iPhone UTC clock may differ.
                age = max(0, (sampledAt - sampleTime) * 1000) + max(0, now - received)
            } else if let timestamp = number(value["unixTimestampMillis"]) {
                age = abs(now - timestamp)
            } else { return nil }
            return age < 10000 ? (value, age) : nil
        }.min { $0.age < $1.age }?.value
        position = NavigationPoint(gps)
        if let bearing = number(gps?["bearingDeg"]), (number(gps?["speed"]) ?? 0) >= 1,
           (number(gps?["bearingAccuracyDeg"]) ?? 0) <= 45 {
            heading = (bearing.truncatingRemainder(dividingBy: 360) + 360).truncatingRemainder(dividingBy: 360)
        } else { heading = nil }
        instruction = started == true && routeRevision != nil ? NavigationManeuver(services["navInstruction"] as? SessionObject) : nil
        let car = services["carState"] as? SessionObject
        let validCar = started == true && flag(car?["canValid"]) == true
        let clusterSpeed = number(car?["vEgoCluster"])
        let velocity = (clusterSpeed ?? 0) > 0 ? clusterSpeed : number(car?["vEgo"])
        if started == false { speed = 0 }
        else if validCar, let velocity, (0...150).contains(velocity) { speed = Int((velocity * (metric ? 3.6 : 2.236936)).rounded()) }
        else { speed = nil }
        let drive = services["selfdriveState"] as? SessionObject
        if validCar, flag(drive?["enabled"]) == true, let value = number(car?["vCruiseCluster"]), value > 0, value < 255 {
            cruise = Int((value * (metric ? 1 : 0.621371)).rounded())
        } else { cruise = nil }
        let title = drive?["alertText1"] as? String ?? ""
        let detail = drive?["alertText2"] as? String ?? ""
        if started == true && drive?["alertSize"] as? String != "none" && (!title.isEmpty || !detail.isEmpty) {
            notice = CarNotice(title: title.isEmpty ? "Attention needed" : title, detail: detail, urgent: ["userPrompt", "critical"].contains(drive?["alertStatus"] as? String ?? ""))
        } else {
            let alerts = payload?["offroadAlerts"] as? [SessionObject] ?? []
            // Connection failures belong in software settings, not driving fault banners.
            let software = payload?["software"] as? SessionObject
            let failure = String(describing: software ?? [:]).lowercased()
            let networkFailure = ["network is unreachable", "name resolution", "connection timed out", "connecttimeout", "readtimeout", "could not resolve host"].contains { failure.contains($0) }
            let alert = alerts.filter {
                ($0["key"] as? String) != "Offroad_UpdateFailed" || !networkFailure
            }.max { (number($0["severity"]) ?? 0) < (number($1["severity"]) ?? 0) }
            notice = alert.flatMap { item in
                guard let text = item["text"] as? String, !text.isEmpty else { return nil }
                return CarNotice(title: "Device warning", detail: text, urgent: false)
            }
        }
        let bluetooth = snapshot["bluetooth"] as? SessionObject
        if bluetooth?["connected"] as? Bool == true && bluetooth?["peer"] as? String == peer { connection = "Bluetooth" }
        else if fresh && (snapshot["web"] as? SessionObject)?["connected"] as? Bool == true { connection = "Internet" }
        else { connection = "Disconnected" }
    }

}

private func number(_ value: Any?) -> Double? {
    guard let value = value as? NSNumber, value.doubleValue.isFinite else { return nil }
    return value.doubleValue
}
private func flag(_ value: Any?) -> Bool? {
    if let string = value as? String { return string == "1" ? true : string == "0" ? false : nil }
    guard let number = value as? NSNumber else { return nil }
    return number == 1 ? true : number == 0 ? false : nil
}
