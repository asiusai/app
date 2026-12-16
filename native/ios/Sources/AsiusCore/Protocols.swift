/// Protocol versions, one constant each. Registry: VamOS docs/agent.md.
public enum Protocols {
    /// App session messages (field v).
    public static let session = 7
    /// Bluetooth wire: plain hello, status characteristic, frames.
    public static let bluetooth = 1
    /// Live-state status stream packets.
    public static let status = 1
    /// Storage documents, key grants, and request proofs.
    public static let storage = 2
    /// Every Asius device type starts with this prefix (asius-v0, asius-v1, ...).
    public static let deviceTypePrefix = "asius-"
}
