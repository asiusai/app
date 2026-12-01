import Foundation

// Only authenticated messages reach this decoder. Transport baselines stay separate.
final class LiveStateDecoder {
    private struct Base { let stream: String; let sequence: Int; let state: SessionObject }
    private struct Latest { let boot: String; let time: Double; var retired: Set<String> }
    private var bases: [String: Base] = [:]
    private var latest: [String: Latest] = [:]
    private func merge(_ old: SessionObject, _ patch: SessionObject) -> SessionObject {
        var result = old
        for (key, value) in patch {
            if value is NSNull { result.removeValue(forKey: key) }
            else if let nested = value as? SessionObject { result[key] = merge(old[key] as? SessionObject ?? [:], nested) }
            else { result[key] = value }
        }
        return result
    }
    func receive(peer: String, kind: String, value: SessionObject?) -> SessionObject? {
        guard let value, let stream = value["stream"] as? String, let sequence = value["sequence"] as? Int,
              sequence > 0, let changes = value["changes"] as? SessionObject else { return nil }
        let key = "\(peer):\(kind)", old = bases[key]
        if old?.stream == stream && sequence <= old!.sequence { return nil }
        let full = value["full"] as? Bool == true
        if !full && (old == nil || old?.stream != stream || old?.sequence != value["base"] as? Int) { return nil }
        let state = merge(full ? [:] : old!.state, changes)
        guard let boot = state["bootId"] as? String, let time = state["sampledAt"] as? Double, time.isFinite else { return nil }
        bases[key] = Base(stream: stream, sequence: sequence, state: state)
        let previous = latest[peer]
        if let previous, previous.retired.contains(boot) || (previous.boot == boot && time <= previous.time) { return nil }
        var retired = previous?.retired ?? []
        if let previous, previous.boot != boot { retired.insert(previous.boot) }
        latest[peer] = Latest(boot: boot, time: time, retired: retired)
        return state
    }
}
