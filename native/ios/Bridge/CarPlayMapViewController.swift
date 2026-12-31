import AsiusCore
import MapKit
import UIKit

/// CarPlay owns every control and alert. This view renders map content only.
@MainActor final class CarPlayMapViewController: UIViewController, MKMapViewDelegate {
    private let map = MKMapView()
    private let vehicle = MKPointAnnotation()
    private var lastPosition: NavigationPoint?
    private var route: [NavigationPoint] = []
    private var routeKey = ""
    private var resumeAt = 0.0
    private var currentHeading = 0.0
    private var lastMarkerAngle: Double?

    override func loadView() {
        view = map
        map.delegate = self
        map.mapType = .mutedStandard
        map.showsBuildings = false
        map.isPitchEnabled = false
        map.showsCompass = false
        map.pointOfInterestFilter = .excludingAll
        map.isUserInteractionEnabled = false
    }
    func update(_ state: CarNavigationState, route: [NavigationPoint], routeKey: String = "") {
        loadViewIfNeeded()
        if self.routeKey != routeKey || (routeKey.isEmpty && !self.route.isEmpty) {
            self.routeKey = routeKey
            self.route = route
            map.removeOverlays(map.overlays)
            if route.count >= 2 {
                let coordinates = route.map { CLLocationCoordinate2D(latitude: $0.latitude, longitude: $0.longitude) }
                let line = MKPolyline(coordinates: coordinates, count: coordinates.count)
                map.addOverlay(line)
                if state.started != true {
                    map.setVisibleMapRect(line.boundingMapRect, edgePadding: UIEdgeInsets(top: 80, left: 80, bottom: 80, right: 80), animated: true)
                }
            }
        }
        guard let point = state.position else {
            if !state.fresh { map.removeAnnotation(vehicle); lastPosition = nil }
            return
        }
        let coordinate = CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude)
        let first = lastPosition == nil
        let moved = lastPosition != point
        if first { vehicle.coordinate = coordinate; map.addAnnotation(vehicle) }
        else if moved { UIView.animate(withDuration: 0.8, delay: 0, options: [.beginFromCurrentState, .curveLinear]) { self.vehicle.coordinate = coordinate } }
        lastPosition = point
        if let heading = state.heading { currentHeading = heading }
        if (route.isEmpty || state.started == true) && (first || ((moved || resumeAt > 0) && ProcessInfo.processInfo.systemUptime >= resumeAt)) {
            resumeAt = 0
            let camera = MKMapCamera(lookingAtCenter: coordinate, fromDistance: state.instruction == nil ? 2200 : 1100, pitch: 0, heading: state.instruction == nil ? 0 : currentHeading)
            map.setCamera(camera, animated: !first)
        }
        if let marker = map.view(for: vehicle) {
            let angle = (currentHeading - map.camera.heading) * .pi / 180
            if lastMarkerAngle != angle {
                lastMarkerAngle = angle
                marker.transform = CGAffineTransform(rotationAngle: angle)
            }
        }
    }
    func pan(x: Double, y: Double) {
        resumeAt = ProcessInfo.processInfo.systemUptime + 5
        let center = map.convert(map.center, toCoordinateFrom: map)
        let shifted = map.convert(CGPoint(x: map.bounds.midX - x, y: map.bounds.midY - y), toCoordinateFrom: map)
        guard CLLocationCoordinate2DIsValid(center), CLLocationCoordinate2DIsValid(shifted) else { return }
        map.setCenter(shifted, animated: false)
    }
    func mapView(_ mapView: MKMapView, rendererFor overlay: MKOverlay) -> MKOverlayRenderer {
        let renderer = MKPolylineRenderer(overlay: overlay)
        renderer.strokeColor = .systemBlue; renderer.lineWidth = 6; renderer.lineJoin = .round; renderer.lineCap = .round
        return renderer
    }
    func mapView(_ mapView: MKMapView, viewFor annotation: MKAnnotation) -> MKAnnotationView? {
        guard annotation === vehicle else { return nil }
        let marker = MKAnnotationView(annotation: annotation, reuseIdentifier: "vehicle")
        marker.image = UIImage(systemName: "location.north.fill", withConfiguration: UIImage.SymbolConfiguration(pointSize: 30, weight: .bold))?.withTintColor(.systemBlue, renderingMode: .alwaysOriginal)
        marker.layer.shadowColor = UIColor.white.cgColor; marker.layer.shadowOpacity = 1; marker.layer.shadowRadius = 2
        marker.layer.shadowOffset = .zero
        marker.displayPriority = .required
        return marker
    }
}
