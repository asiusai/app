package ai.asius.app.core

import org.junit.Assert.assertEquals
import org.junit.Assert.assertNull
import org.junit.Test

class CarNavigateIntentTest {
    @Test fun parsesQueryIntent() {
        val target = CarNavigateIntent.parse(CarNavigateIntent.ACTION_NAVIGATE, "geo:0,0?q=1600+Amphitheatre+Parkway")
        assertEquals(CarNavigateIntent.Target.Query("1600 Amphitheatre Parkway", null), target)
    }

    @Test fun parsesQueryWithProximityCoordinates() {
        val target = CarNavigateIntent.parse(CarNavigateIntent.ACTION_NAVIGATE, "geo:37.422,-122.084?q=Coffee%20shop&mode=d")
        assertEquals(CarNavigateIntent.Target.Query("Coffee shop", NavPoint(37.422, -122.084)), target)
    }

    @Test fun parsesBareCoordinates() {
        val target = CarNavigateIntent.parse(CarNavigateIntent.ACTION_NAVIGATE, "geo:37.422,-122.084")
        assertEquals(CarNavigateIntent.Target.Coordinates(NavPoint(37.422, -122.084), "37.42200, -122.08400"), target)
    }

    @Test fun parsesLabeledCoordinatesInQuery() {
        val target = CarNavigateIntent.parse(CarNavigateIntent.ACTION_VIEW, "geo:0,0?q=37.422,-122.084(Googleplex)")
        assertEquals(CarNavigateIntent.Target.Coordinates(NavPoint(37.422, -122.084), "Googleplex"), target)
    }

    @Test fun rejectsNonNavigationOrEmptyGeoIntents() {
        assertNull(CarNavigateIntent.parse("android.intent.action.MAIN", "geo:0,0?q=Starbucks"))
        assertNull(CarNavigateIntent.parse(CarNavigateIntent.ACTION_NAVIGATE, "geo:0,0"))
        assertNull(CarNavigateIntent.parse(CarNavigateIntent.ACTION_NAVIGATE, "https://example.com"))
    }
}
