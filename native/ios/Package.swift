// swift-tools-version: 5.9
import PackageDescription

var dependencies: [Package.Dependency] = [
    .package(url: "https://github.com/attaswift/BigInt.git", exact: "5.7.0"),
    .package(url: "https://github.com/apple/swift-crypto.git", exact: "4.5.0")
]
// CryptoExtras includes the pinned BoringSSL provider on Apple platforms too.
// Its PQ primitives keep iOS 15 support without exporting native private keys.
var coreDependencies: [Target.Dependency] = [.product(name: "BigInt", package: "BigInt"), "CZlib",
    .product(name: "Crypto", package: "swift-crypto"), .product(name: "CryptoExtras", package: "swift-crypto")]
let package = Package(
    name: "AsiusCore",
    platforms: [.iOS(.v15), .macOS(.v12)],
    products: [.library(name: "AsiusCore", targets: ["AsiusCore"])],
    dependencies: dependencies,
    targets: [
        // Resolve zlib from the target SDK. Host Homebrew paths cannot link into iOS.
        .systemLibrary(name: "CZlib", providers: [.apt(["zlib1g-dev"])]),
        .target(name: "AsiusCore", dependencies: coreDependencies),
        .testTarget(name: "AsiusCoreTests", dependencies: ["AsiusCore"])
    ]
)
