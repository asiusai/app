import AsiusCore
import CarPlay
import MapKit

@MainActor final class CarPlayController: NSObject, CPMapTemplateDelegate, CPSearchTemplateDelegate {
    private struct UpdateSnapshot: Equatable {
        let peer: String
        let state: CarNavigationState
        let route: [NavigationPoint]
        let routeKey: String
        let routeError: String
        let label: String
        let busy: Bool
        let stopping: Bool
    }

    static let shared = CarPlayController()
    private let runtime = AsiusRuntime.shared
    private var session: DeviceSession { runtime.session }
    private lazy var search = NavigationSearch(session: session)
    private var controller: CPInterfaceController?
    private var mapTemplate: CPMapTemplate?
    private var maps: [String: CarPlayMapViewController] = [:]
    private var loop: Task<Void, Never>?
    private var routeTask: Task<Void, Never>?
    private var searchTask: Task<Void, Never>?
    private var operationTask: Task<Void, Never>?
    private var stopTask: Task<Void, Never>?
    private var cancellation = CarNavigationCancellation()
    private var startupAlert: CPAlertTemplate?
    private var startupRetryAt = 0.0
    private var route: [NavigationPoint] = []
    private var routeKey = ""
    private var routeError = ""
    private var peer = ""
    private var searchSession = UUID().uuidString
    private var state = CarNavigationState(event: nil)
    private var navigation: CPNavigationSession?
    private var trip: CPTrip?
    private var tripKey = ""
    private var tripEstimateToken = ""
    private var maneuver: CPManeuver?
    private var maneuverKey = ""
    private var maneuverEstimateToken = ""
    private var lastAlert = ""
    private var busy = false
    private var settingsTemplate: CPListTemplate?
    private var settingsSignature = ""
    private var panTranslation = CGPoint.zero
    private var lastUpdateSnapshot: UpdateSnapshot?
    private var lifecycleGeneration: UInt64 = 0

    func connect(scene: String, controller: CPInterfaceController, window: CPWindow) {
        self.controller = controller
        let map = CarPlayMapViewController(); maps[scene] = map; window.rootViewController = map
        let template = CPMapTemplate(); mapTemplate = template
        template.mapDelegate = self
        template.automaticallyHidesNavigationBar = false
        template.leadingNavigationBarButtons = [
            CPBarButton(image: icon("magnifyingglass")) { [weak self] _ in self?.showSearch() },
            CPBarButton(image: icon("clock")) { [weak self] _ in self?.showRecent() }
        ]
        template.trailingNavigationBarButtons = [CPBarButton(image: icon("gearshape")) { [weak self] _ in self?.showSettings() }]
        let pan = CPMapButton { [weak self, weak template] _ in
            template?.showPanningInterface(animated: true)
            template?.leadingNavigationBarButtons = [CPBarButton(title: "Done") { _ in
                template?.dismissPanningInterface(animated: true)
                self?.restoreButtons()
            }]
        }
        pan.image = icon("hand.draw")
        template.mapButtons = [pan]
        controller.setRootTemplate(template, animated: false, completion: nil)
        start(scene)
    }
    private func restoreButtons() {
        mapTemplate?.leadingNavigationBarButtons = [
            CPBarButton(image: icon("magnifyingglass")) { [weak self] _ in self?.showSearch() },
            CPBarButton(image: icon("clock")) { [weak self] _ in self?.showRecent() }
        ]
    }
    func connectDashboard(scene: String, window: UIWindow) {
        let map = CarPlayMapViewController(); maps[scene] = map; window.rootViewController = map
        start(scene)
    }
    private func start(_ scene: String) {
        lastUpdateSnapshot = nil
        runtime.setCarPlayActive(scene, active: true)
        if loop == nil {
            loop = Task { [weak self] in
                while !Task.isCancelled {
                    self?.update()
                    do { try await Task.sleep(nanoseconds: 300_000_000) } catch { return }
                }
            }
        }
        update()
    }
    private func prepareSession() -> Bool {
        if !session.publicKey.isEmpty {
            if let startupAlert, controller?.presentedTemplate === startupAlert {
                controller?.dismissTemplate(animated: true, completion: nil)
            }
            startupAlert = nil
            return true
        }
        guard ProcessInfo.processInfo.systemUptime >= startupRetryAt else { return false }
        startupRetryAt = ProcessInfo.processInfo.systemUptime + 2
        do {
            // Only the phone can create an identity and pair devices.
            guard try session.hasIdentity() else { throw SessionError("Open Asius on your iPhone to pair and select a device.") }
            _ = try session.initialize()
            return prepareSession()
        } catch {
            if startupAlert == nil, let controller, controller.presentedTemplate == nil {
                let alert = CPAlertTemplate(titleVariants: ["Open Asius on your iPhone\n\(error.localizedDescription)"], actions: [
                    CPAlertAction(title: "OK", style: .default) { [weak controller] _ in controller?.dismissTemplate(animated: true, completion: nil) }
                ])
                startupAlert = alert
                controller.presentTemplate(alert, animated: true, completion: nil)
            }
            return false
        }
    }
    func disconnect(scene: String, controller: CPInterfaceController?) {
        maps.removeValue(forKey: scene)
        runtime.setCarPlayActive(scene, active: false)
        if let controller, self.controller === controller {
            stopGuidance()
            self.controller = nil; mapTemplate = nil; settingsTemplate = nil
            startupAlert = nil
            searchTask?.cancel(); searchTask = nil
            operationTask?.cancel()
        }
        if maps.isEmpty {
            lifecycleGeneration += 1
            loop?.cancel(); loop = nil; routeTask?.cancel(); routeTask = nil
            searchTask?.cancel(); searchTask = nil
            operationTask?.cancel(); operationTask = nil
            stopTask?.cancel(); stopTask = nil
            stopGuidance()
            self.controller = nil; mapTemplate = nil; settingsTemplate = nil; settingsSignature = ""
            startupAlert = nil
            cancellation = CarNavigationCancellation()
            busy = false
            state = CarNavigationState(event: nil)
            peer = ""
            route = []; routeKey = ""; routeError = ""; lastAlert = ""
            lastUpdateSnapshot = nil
        }
    }
    private func update() {
        guard prepareSession() else { return }
        let snapshot = session.snapshot()
        let selected = session.selectedPeer
        if selected != peer {
            peer = selected; routeKey = ""; route = []; routeTask?.cancel(); routeTask = nil
            searchTask?.cancel(); searchTask = nil
            operationTask?.cancel()
            stopGuidance(); lastAlert = ""
        }
        let event = (snapshot["events"] as? [SessionObject])?.first { $0["from"] as? String == peer && $0["name"] as? String == "liveState" }
        state = CarNavigationState(event: event, snapshot: snapshot, peer: peer)
        let cancelled = cancellation.blocks(peer: peer, state: state)
        let key = cancelled ? "" : state.routeRevision.map { "\(peer):\($0)" } ?? ""
        if key != routeKey {
            routeKey = key; route = []; routeError = ""; routeTask?.cancel(); routeTask = nil
            if !cancelled, let revision = state.routeRevision { receiveRoute(key: key, peer: peer, revision: revision) }
        }
        let loadedRouteKey = route.isEmpty ? "" : routeKey
        let label = ((snapshot["peers"] as? [String: SessionObject])?[peer]?["label"] as? String) ?? "Select a device on iPhone"
        let updateSnapshot = UpdateSnapshot(
            peer: peer,
            state: state,
            route: route,
            routeKey: loadedRouteKey,
            routeError: routeError,
            label: label,
            busy: busy,
            stopping: stopTask != nil
        )
        guard updateSnapshot != lastUpdateSnapshot else { return }
        lastUpdateSnapshot = updateSnapshot
        for map in maps.values { map.update(state, route: route, routeKey: loadedRouteKey) }
        if cancelled { stopGuidance() } else { updateGuidance() }
        if let notice = state.notice, notice.urgent, notice.key != lastAlert, let mapTemplate {
            lastAlert = notice.key
            let alert = CPNavigationAlert(titleVariants: [notice.title], subtitleVariants: [notice.detail], image: icon("exclamationmark.triangle"), primaryAction: CPAlertAction(title: "OK", style: .default) { _ in }, secondaryAction: nil, duration: 8)
            mapTemplate.present(navigationAlert: alert, animated: true)
        } else if state.notice?.urgent != true && !lastAlert.isEmpty {
            mapTemplate?.dismissNavigationAlert(animated: true, completion: { _ in })
            lastAlert = ""
        }
        refreshSettings(snapshot: snapshot)
    }
    private func receiveRoute(key: String, peer: String, revision: String) {
        routeTask = Task { [weak self] in
            guard let self else { return }
            while !Task.isCancelled && routeKey == key {
                do {
                    let result = try await DeviceNavigationRoute.read(revision: revision) { offset in
                        guard let reply = try await self.session.call(peer: peer, method: "getNavigationRoute", params: ["revision": revision, "offset": offset]) as? SessionObject else {
                            throw SessionError("Invalid device route response")
                        }
                        return reply
                    }
                    guard !Task.isCancelled, routeKey == key else { return }
                    route = result.points; routeError = ""; return
                } catch {
                    guard !Task.isCancelled, routeKey == key else { return }
                    routeError = error.localizedDescription
                }
                do { try await Task.sleep(nanoseconds: 2_000_000_000) } catch { return }
            }
        }
    }
    private func updateGuidance() {
        guard let mapTemplate else { return }
        guard let destination = state.destination, let instruction = state.instruction, let origin = state.position else {
            stopGuidance()
            return
        }
        let key = "\(peer):\(destination.key)"
        if navigation == nil || tripKey != key {
            navigation?.cancelTrip()
            let from = MKMapItem(placemark: MKPlacemark(coordinate: coordinate(origin)))
            let to = MKMapItem(placemark: MKPlacemark(coordinate: coordinate(destination.point))); to.name = destination.name
            let choice = CPRouteChoice(summaryVariants: [destination.name], additionalInformationVariants: [destination.address], selectionSummaryVariants: [destination.name])
            let trip = CPTrip(origin: from, destination: to, routeChoices: [choice])
            self.trip = trip; tripKey = key; tripEstimateToken = ""; maneuverKey = ""; maneuverEstimateToken = ""
            navigation = mapTemplate.startNavigationSession(for: trip)
        }
        if instruction.key != maneuverKey {
            let next = CPManeuver()
            next.instructionVariants = [instruction.text]
            next.symbolImage = icon(instruction.symbol)
            next.initialTravelEstimates = estimates(distance: instruction.distance, seconds: 0)
            maneuver = next; maneuverKey = instruction.key
            maneuverEstimateToken = estimateToken(distance: instruction.distance, seconds: 0)
            // Register metadata before publishing the upcoming maneuver to the car host.
            if #available(iOS 17.4, *) { navigation?.add([next]) }
            navigation?.upcomingManeuvers = [next]
        }
        let nextManeuverEstimate = estimateToken(distance: instruction.distance, seconds: 0)
        if let maneuver, maneuverEstimateToken != nextManeuverEstimate {
            navigation?.updateEstimates(estimates(distance: instruction.distance, seconds: 0), for: maneuver)
            maneuverEstimateToken = nextManeuverEstimate
        }
        let nextTripEstimate = estimateToken(distance: instruction.remainingDistance, seconds: instruction.remainingTime)
        if let trip, tripEstimateToken != nextTripEstimate {
            mapTemplate.updateEstimates(estimates(distance: instruction.remainingDistance, seconds: instruction.remainingTime), for: trip)
            tripEstimateToken = nextTripEstimate
        }
    }
    private func stopGuidance() {
        let previous = navigation
        navigation = nil; trip = nil; tripKey = ""; tripEstimateToken = ""; maneuver = nil; maneuverKey = ""; maneuverEstimateToken = ""
        previous?.cancelTrip()
    }
    private func estimateToken(distance: Double, seconds: Double) -> String {
        let roundedDistance = Int(max(0, distance).rounded(.toNearestOrAwayFromZero))
        let roundedSeconds = Int(max(0, seconds).rounded(.toNearestOrAwayFromZero))
        return "\(roundedDistance):\(roundedSeconds):\(state.metric)"
    }
    private func estimates(distance: Double, seconds: Double) -> CPTravelEstimates {
        let meters = Measurement(value: max(0, distance), unit: UnitLength.meters)
        return CPTravelEstimates(distanceRemaining: state.metric ? meters.converted(to: .kilometers) : meters.converted(to: .miles), timeRemaining: max(0, seconds))
    }
    private func showSearch() {
        guard !peer.isEmpty else { showMessage("Select a device", "Open Asius on your iPhone and select a paired device."); return }
        searchSession = UUID().uuidString
        let template = CPSearchTemplate(); template.delegate = self
        controller?.pushTemplate(template, animated: true, completion: nil)
    }
    func searchTemplate(_ searchTemplate: CPSearchTemplate, updatedSearchText searchText: String, completionHandler: @escaping ([CPListItem]) -> Void) {
        searchTask?.cancel()
        let selected = peer; let token = searchSession; let position = state.position
        searchTask = Task { [weak self] in
            guard let self else { completionHandler([]); return }
            do {
                try await Task.sleep(nanoseconds: 350_000_000)
                let items: [CPListItem]
                if searchText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                    items = try await search.recent(peer: selected).map { place in
                        let item = CPListItem(text: place.name, detailText: place.address, image: self.icon("clock")); item.userInfo = place; return item
                    }
                } else {
                    items = try await search.search(searchText, searchSession: token, position: position, peer: selected).map { result in
                        let item = CPListItem(text: result["name"] as? String ?? "Place", detailText: result["full_address"] as? String ?? result["place_formatted"] as? String, image: self.icon("mappin.and.ellipse"))
                        item.userInfo = result; return item
                    }
                }
                guard !Task.isCancelled, selected == peer, token == searchSession else { completionHandler([]); return }
                completionHandler(items.isEmpty ? [disabledRow("No destinations found", "")] : items)
            } catch is CancellationError { completionHandler([]) }
            catch { completionHandler([disabledRow("Search unavailable", error.localizedDescription)]) }
        }
    }
    func searchTemplate(_ searchTemplate: CPSearchTemplate, selectedResult item: CPListItem, completionHandler: @escaping () -> Void) {
        guard !busy, stopTask == nil else { completionHandler(); return }
        let token = searchSession; let selected = peer
        operation {
            defer { completionHandler() }
            let place: NavigationPlace
            if let recent = item.userInfo as? NavigationPlace { place = recent }
            else if let result = item.userInfo as? SessionObject { place = try await self.search.retrieve(result, searchSession: token, peer: selected) }
            else { return }
            guard self.peer == selected else { throw SessionError("The selected device changed. Search again.") }
            try await self.search.navigate(peer: selected, place: place)
            self.cancellation.resume()
            self.controller?.popToRootTemplate(animated: true, completion: nil)
        }
    }
    private func showRecent() {
        let selected = peer
        operation {
            let places = try await self.search.recent(peer: selected)
            guard self.peer == selected else { return }
            let items = places.map { place -> CPListItem in
                let row = CPListItem(text: place.name, detailText: place.address, image: self.icon("clock"))
                row.handler = { [weak owner = self] _, done in
                    guard let owner, !owner.busy, owner.stopTask == nil else { done(); return }
                    owner.operation {
                        defer { done() }
                        guard owner.peer == selected else { throw SessionError("The selected device changed. Open recent destinations again.") }
                        try await owner.search.navigate(peer: selected, place: place)
                        owner.cancellation.resume()
                        owner.controller?.popToRootTemplate(animated: true, completion: nil)
                    }
                }
                return row
            }
            let template = CPListTemplate(title: "Recent destinations", sections: [CPListSection(items: items.isEmpty ? [self.disabledRow("No recent destinations", "Use Search to choose a destination.")] : items)])
            self.controller?.pushTemplate(template, animated: true, completion: nil)
        }
    }
    private func changeSetting(_ name: String, enabled: Bool) {
        let selected = peer
        operation {
            // A failure is a JSON-RPC error; only telemetry confirms the value.
            _ = try await self.session.call(peer: selected, method: "setParams", params: ["params": [name: enabled]])
            let until = ProcessInfo.processInfo.systemUptime + 5
            while ProcessInfo.processInfo.systemUptime < until {
                try await Task.sleep(nanoseconds: 200_000_000)
                guard selected == self.peer else { throw SessionError("The selected device changed") }
                let current = self.state.metric
                if self.state.fresh && current == enabled { return }
            }
            throw SessionError("The device has not confirmed the setting")
        }
    }
    private func showSettings() {
        let template = CPListTemplate(title: "Asius", sections: [])
        settingsTemplate = template; settingsSignature = ""; refreshSettings()
        controller?.pushTemplate(template, animated: true, completion: nil)
    }
    private func refreshSettings(snapshot: SessionObject? = nil) {
        guard let template = settingsTemplate else { return }
        let current = snapshot ?? session.snapshot()
        let label = ((current["peers"] as? [String: SessionObject])?[peer]?["label"] as? String) ?? "Select a device on iPhone"
        let speed = state.speed.map { "\($0) \(state.metric ? "km/h" : "mph")" } ?? "Unavailable"
        let cruise = state.cruise.map { "Cruise \($0)" } ?? ""
        let signature = "\(label):\(state.connection):\(speed):\(cruise):\(state.notice?.key ?? ""):\(state.metric):\(state.fresh):\(busy):\(state.destination?.key ?? ""):\(state.routeStatus):\(routeError)"
        guard signature != settingsSignature else { return }; settingsSignature = signature
        var rows = [disabledRow(label, state.connection), disabledRow(speed, cruise)]
        if let notice = state.notice { rows.append(disabledRow(notice.title, notice.detail)) }
        if !routeError.isEmpty { rows.append(disabledRow("Route unavailable", routeError)) }
        else if state.routeStatus == "loading" { rows.append(disabledRow("Calculating route", "Waiting for the device")) }
        else if state.routeStatus == "waitingForGps" { rows.append(disabledRow("Waiting for GPS", "The device needs a route origin")) }
        let units = CPListItem(text: "Speed units", detailText: state.metric ? "km/h" : "mph", image: icon("speedometer"))
        units.isEnabled = state.fresh && !busy && stopTask == nil
        units.handler = { [weak self] _, done in if let self { self.changeSetting("IsMetric", enabled: !self.state.metric) }; done() }
        rows += [units]
        if state.destination != nil {
            let end = CPListItem(text: "End route", detailText: state.destination?.name, image: icon("xmark"))
            end.isEnabled = stopTask == nil
            end.handler = { [weak self] _, done in self?.endRoute(); done() }; rows.append(end)
        }
        template.updateSections([CPListSection(items: rows)])
    }
    private func endRoute() {
        guard !peer.isEmpty, stopTask == nil else { return }
        let selected = peer
        cancellation.cancel(peer: selected, destination: state.destination)
        operationTask?.cancel()
        let generation = lifecycleGeneration
        // Cancellation must not wait for a search or settings request.
        stopTask = Task { [weak self] in
            guard let self else { return }
            defer {
                if lifecycleGeneration == generation {
                    stopTask = nil; settingsSignature = ""; update()
                }
            }
            do { try await search.stop(peer: selected) }
            catch {
                if peer == selected { showMessage("Route cancellation failed", "Guidance stopped here. The device could not confirm cancellation. Try again.") }
            }
        }
        stopGuidance()
        settingsSignature = ""
        update()
    }
    func mapTemplateDidCancelNavigation(_ mapTemplate: CPMapTemplate) { endRoute() }
    func mapTemplate(_ mapTemplate: CPMapTemplate, panWith direction: CPMapTemplate.PanDirection) {
        for map in maps.values { map.pan(x: direction.contains(.left) ? 80 : direction.contains(.right) ? -80 : 0, y: direction.contains(.up) ? 80 : direction.contains(.down) ? -80 : 0) }
    }
    func mapTemplateDidBeginPanGesture(_ mapTemplate: CPMapTemplate) { panTranslation = .zero }
    func mapTemplate(_ mapTemplate: CPMapTemplate, didUpdatePanGestureWithTranslation translation: CGPoint, velocity: CGPoint) {
        let delta = CGPoint(x: translation.x - panTranslation.x, y: translation.y - panTranslation.y)
        panTranslation = translation
        for map in maps.values { map.pan(x: delta.x, y: delta.y) }
    }
    private func operation(_ body: @escaping () async throws -> Void) {
        guard !busy, stopTask == nil else { return }
        busy = true
        let generation = lifecycleGeneration
        operationTask = Task {
            defer {
                if lifecycleGeneration == generation {
                    operationTask = nil; busy = false; update()
                }
            }
            do { try await body() }
            catch is CancellationError {}
            catch { showMessage("Asius", error.localizedDescription) }
        }
    }
    private func showMessage(_ title: String, _ detail: String) {
        guard let controller else { return }
        let alert = CPAlertTemplate(titleVariants: ["\(title)\n\(detail)"], actions: [CPAlertAction(title: "OK", style: .default) { [weak controller] _ in controller?.dismissTemplate(animated: true, completion: nil) }])
        controller.presentTemplate(alert, animated: true, completion: nil)
    }
    private func disabledRow(_ title: String, _ detail: String) -> CPListItem {
        let item = CPListItem(text: title, detailText: detail); item.isEnabled = false; return item
    }
    private func icon(_ name: String) -> UIImage { UIImage(systemName: name) ?? UIImage(systemName: "circle")! }
    private func coordinate(_ point: NavigationPoint) -> CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: point.latitude, longitude: point.longitude) }
}
