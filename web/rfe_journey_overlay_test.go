package web

import (
	"os"
	"regexp"
	"strconv"
	"testing"
)

func cssZIndex(t *testing.T, css, selector string) int {
	t.Helper()
	re := regexp.MustCompile(`(?s)(?:^|\n|\})\s*` + regexp.QuoteMeta(selector) + `\s*\{([^}]*)\}`)
	zRe := regexp.MustCompile(`z-index:\s*(-?\d+)`)
	found := -1
	for _, m := range re.FindAllStringSubmatch(css, -1) {
		if z := zRe.FindStringSubmatch(m[1]); z != nil {
			n, err := strconv.Atoi(z[1])
			if err != nil {
				t.Fatalf("parse z-index for %s: %v", selector, err)
			}
			found = n
		}
	}
	if found < 0 {
		t.Fatalf("no z-index found for %s", selector)
	}
	return found
}

// RFE Journey overlays are portaled to document.body, so they must stack
// above the expanded-dashboard lightbox and deep-link drawer to stay visible.
func TestRFEJourneyOverlaysStackAboveLightboxAndDeepLink(t *testing.T) {
	appCSS, err := os.ReadFile("patternfly/src/app.css")
	if err != nil {
		t.Fatal(err)
	}
	rfeCSS, err := os.ReadFile("patternfly/src/charts/rfeJourney.css")
	if err != nil {
		t.Fatal(err)
	}

	host := 0
	for _, sel := range []string{".lightbox-overlay", ".deep-link-overlay", ".deep-link-drawer__tooltip"} {
		if z := cssZIndex(t, string(appCSS), sel); z > host {
			host = z
		}
	}

	details := cssZIndex(t, string(rfeCSS), ".rfe-journey__overlay")
	if details <= host {
		t.Errorf(".rfe-journey__overlay z-index %d must exceed host overlays (%d)", details, host)
	}
	for _, sel := range []string{".rfe-journey__marker-popup", ".rfe-journey__now-help"} {
		if z := cssZIndex(t, string(rfeCSS), sel); z <= host {
			t.Errorf("%s z-index %d must exceed host overlays (%d)", sel, z, host)
		}
	}
}
