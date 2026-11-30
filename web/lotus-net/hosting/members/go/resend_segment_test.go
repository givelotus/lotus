package main

import (
	"encoding/csv"
	"errors"
	"fmt"
	"net/http"
	"net/http/httptest"
	"net/url"
	"reflect"
	"strings"
	"sync"
	"testing"
)

const (
	segmentTestEmail     = "updates+test@example.test"
	segmentTestContact   = "25badae3-05f3-437e-a503-323fc1dcb54d"
	segmentTestOther     = "678744b6-6bdd-4c41-b892-ac936d26d53b"
	segmentTestLotus     = "87b2189b-c1d6-4397-9b52-09ec275ecaf5"
	segmentTestImport    = "b445ab05-c921-4514-b7f1-161e2175577f"
	segmentSuppression   = "/suppressions/" + segmentTestEmail
	segmentContactLookup = "/contacts/" + segmentTestEmail
	segmentList          = "/contacts/" + segmentTestContact + "/segments"
	segmentMutation      = segmentList + "/" + segmentTestLotus
)

type segmentFixtureStep struct {
	method, path string
	status       int
	body         string
}

func fixtureResendSegment(t *testing.T, handle http.HandlerFunc) *resendSegmentTransport {
	t.Helper()
	server := httptest.NewServer(handle)
	t.Cleanup(server.Close)
	endpoint, err := url.Parse(server.URL)
	if err != nil {
		t.Fatal(err)
	}
	transport, err := newResendSegmentTransport(resendTestKey, segmentTestLotus)
	if err != nil {
		t.Fatal(err)
	}
	transport.client.Transport = resendTestTransport(func(req *http.Request) (*http.Response, error) {
		if req.URL.Scheme != "https" || req.URL.Host != "api.resend.com" ||
			req.Header.Get("Authorization") != "Bearer "+resendTestKey ||
			req.Header.Get("Accept") != "application/json" {
			t.Error("unexpected projection upstream or headers")
			return nil, errors.New("unexpected test upstream")
		}
		request := req.Clone(req.Context())
		request.URL.Scheme, request.URL.Host, request.Host = endpoint.Scheme, endpoint.Host, endpoint.Host
		return server.Client().Transport.RoundTrip(request)
	})
	return transport
}

func fixtureSegmentScript(t *testing.T, steps []segmentFixtureStep) *resendSegmentTransport {
	t.Helper()
	var lock sync.Mutex
	next := 0
	transport := fixtureResendSegment(t, func(w http.ResponseWriter, req *http.Request) {
		lock.Lock()
		defer lock.Unlock()
		if next >= len(steps) {
			t.Errorf("unexpected extra request: %s", req.Method)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		step := steps[next]
		next++
		if req.Method != step.method || req.URL.Path+"?"+req.URL.RawQuery != step.path {
			t.Errorf("got %s %s, want %s %s", req.Method, req.URL, step.method, step.path)
			w.WriteHeader(http.StatusInternalServerError)
			return
		}
		w.WriteHeader(step.status)
		fmt.Fprint(w, step.body)
	})
	t.Cleanup(func() {
		lock.Lock()
		defer lock.Unlock()
		if next != len(steps) {
			t.Errorf("received %d requests, want %d", next, len(steps))
		}
	})
	return transport
}

func TestResendSegmentProjection(t *testing.T) {
	const (
		contactObject    = `{"object":"contact","id":"` + segmentTestContact + `","email":"` + segmentTestEmail + `","unsubscribed":false}`
		unsubscribed     = `{"object":"contact","id":"` + segmentTestContact + `","email":"` + segmentTestEmail + `","unsubscribed":true}`
		otherContact     = `{"object":"contact","id":"` + segmentTestOther + `","email":"` + segmentTestEmail + `","unsubscribed":false}`
		suppressedObject = `{"object":"suppression","email":"` + segmentTestEmail + `","origin":"complaint"}`
		noMembership     = `{"object":"list","data":[],"has_more":false}`
		memberPage       = `{"object":"list","data":[{"id":"` + segmentTestLotus + `"}],"has_more":false}`
		otherPage        = `{"object":"list","data":[{"id":"` + segmentTestOther + `"}],"has_more":true}`
		privateError     = "private response with " + resendTestKey + " and " + segmentTestEmail
	)
	clear := segmentFixtureStep{"GET", segmentSuppression + "?", 404, ""}
	found := segmentFixtureStep{"GET", segmentContactLookup + "?", 200, contactObject}
	missing := segmentFixtureStep{"GET", segmentContactLookup + "?", 404, ""}
	absent := segmentFixtureStep{"GET", segmentList + "?limit=100", 200, noMembership}
	present := segmentFixtureStep{"GET", segmentList + "?limit=100", 200, memberPage}
	add := segmentFixtureStep{"POST", segmentMutation + "?", 200, "{}"}
	remove := segmentFixtureStep{"DELETE", segmentMutation + "?", 200, "{}"}
	cases := []struct {
		name, knownID    string
		desired, stale   bool
		state            resendSegmentState
		retry, ambiguous bool
		steps            []segmentFixtureStep
	}{
		{"discover opt-in without writing before binding", "", true, false, resendSegmentUnbound, false, false,
			[]segmentFixtureStep{clear, found}},
		{"discover opt-out without writing before binding", "", false, false, resendSegmentUnbound, false, false,
			[]segmentFixtureStep{found}},
		{"superseded discovery cannot propose a contact binding", "", true, true, resendSegmentSuperseded, false, false,
			[]segmentFixtureStep{clear, found}},
		{"admit then read back", segmentTestContact, true, false, resendSegmentSubscribed, false, false,
			[]segmentFixtureStep{clear, found, absent, add, present, clear, found}},
		{"remove then read back", segmentTestContact, false, false, resendSegmentOff, false, false,
			[]segmentFixtureStep{found, present, remove, absent}},
		{"find membership on second page", segmentTestContact, true, false, resendSegmentSubscribed, false, false,
			[]segmentFixtureStep{clear, found, {"GET", segmentList + "?limit=100", 200, otherPage},
				{"GET", segmentList + "?after=" + segmentTestOther + "&limit=100", 200, memberPage}}},
		{"provider suppression", segmentTestContact, true, false, resendSegmentSuppressed, false, false,
			[]segmentFixtureStep{{"GET", segmentSuppression + "?", 200, suppressedObject}}},
		{"native footer opt out", "", true, false, resendSegmentSuppressed, false, false,
			[]segmentFixtureStep{clear, {"GET", segmentContactLookup + "?", 200, unsubscribed}}},
		{"footer races add", segmentTestContact, true, false, resendSegmentSuppressed, false, false,
			[]segmentFixtureStep{clear, found, absent, add, present, clear, {"GET", segmentContactLookup + "?", 200, unsubscribed}}},
		{"marketing contact needs seeding", "", true, false, resendSegmentMissing, false, false,
			[]segmentFixtureStep{clear, missing}},
		{"off stays off when contact missing", "", false, false, resendSegmentOff, false, false,
			[]segmentFixtureStep{missing}},
		{"known deleted contact never reseeded", segmentTestContact, true, false, resendSegmentChanged, false, false,
			[]segmentFixtureStep{clear, missing}},
		{"recreated contact not mutated", segmentTestContact, false, false, resendSegmentChanged, false, false,
			[]segmentFixtureStep{{"GET", segmentContactLookup + "?", 200, otherContact}}},
		{"newer choice suppresses write", segmentTestContact, true, true, resendSegmentSuperseded, false, false,
			[]segmentFixtureStep{clear, found, absent}},
		{"addition not visible on readback", segmentTestContact, true, false, "", true, true,
			[]segmentFixtureStep{clear, found, absent, add, absent}},
		{"ambiguous mutation", segmentTestContact, true, false, "", true, true,
			[]segmentFixtureStep{clear, found, absent, {"POST", segmentMutation + "?", 500, privateError}}},
		{"rate limited before mutation", "", true, false, "", true, false,
			[]segmentFixtureStep{{"GET", segmentSuppression + "?", 429, privateError}}},
		{"malformed provider list", segmentTestContact, false, false, "", true, false,
			[]segmentFixtureStep{found, {"GET", segmentList + "?limit=100", 200, `{"object":"list","data":[{}],"has_more":false}`}}},
		{"auth failure cannot admit", "", true, false, "", false, false,
			[]segmentFixtureStep{{"GET", segmentSuppression + "?", 401, privateError}}},
	}
	for _, tc := range cases {
		t.Run(tc.name, func(t *testing.T) {
			transport := fixtureSegmentScript(t, tc.steps)
			result, err := transport.Project(t.Context(), segmentTestEmail, tc.knownID, tc.desired, func() bool { return !tc.stale }, func() bool { return true })
			if result.State != tc.state {
				t.Fatalf("got state %q, want %q (err: %v)", result.State, tc.state, err)
			}
			if tc.state != "" {
				if err != nil {
					t.Fatal(err)
				}
				if tc.stale && tc.knownID == "" && result.ContactID != "" {
					t.Fatal("stale discovery proposed a contact ID to persist")
				}
				if tc.state == resendSegmentUnbound && result.ContactID != segmentTestContact {
					t.Fatal("discovery did not return the contact ID to persist")
				}
				if tc.knownID != "" && result.ContactID != tc.knownID {
					t.Fatal("provider observation changed the pinned contact ID")
				}
				return
			}
			var providerError *resendSegmentError
			if !errors.As(err, &providerError) || providerError.Retryable() != tc.retry ||
				providerError.MutationUnconfirmed() != tc.ambiguous {
				t.Fatalf("unexpected error classification: %#v", err)
			}
			if msg := err.Error(); strings.Contains(msg, segmentTestEmail) || strings.Contains(msg, resendTestKey) {
				t.Fatal("provider error exposed private metadata")
			}
		})
	}
}

func TestResendSegmentSeedSkipsExistingAndCannotAdmit(t *testing.T) {
	called := make(chan bool, 2)
	transport := fixtureResendSegment(t, func(w http.ResponseWriter, req *http.Request) {
		called <- true
		if req.Method != http.MethodPost || req.URL.Path != "/contacts/imports" {
			t.Error("unexpected contact import endpoint")
		}
		if err := req.ParseMultipartForm(4096); err != nil {
			t.Error("invalid multipart")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		if !reflect.DeepEqual(req.MultipartForm.Value, map[string][]string{
			"on_conflict": {"skip"},
			"column_map":  {`{"email":"Email"}`},
		}) || len(req.MultipartForm.File) != 1 {
			t.Error("contact import must not change existing data or segment membership")
		}
		file, header, err := req.FormFile("file")
		if err != nil {
			t.Error("missing contact CSV")
			w.WriteHeader(http.StatusBadRequest)
			return
		}
		defer file.Close()
		rows, err := csv.NewReader(file).ReadAll()
		if header.Header.Get("Content-Type") != "text/csv" || err != nil ||
			!reflect.DeepEqual(rows, [][]string{{"Email"}, {segmentTestEmail}}) {
			t.Error("unexpected contact CSV")
		}
		fmt.Fprint(w, `{"object":"contact_import","id":"`+segmentTestImport+`"}`)
	})
	got, err := transport.SeedContact(t.Context(), segmentTestEmail, func() bool { return false })
	if got != "" || err != nil {
		t.Fatalf("superseded import got %q, %v", got, err)
	}
	got, err = transport.SeedContact(t.Context(), segmentTestEmail, func() bool { return true })
	if got != segmentTestImport || err != nil || len(called) != 1 {
		t.Fatalf("unexpected import result %q, %v, count %d", got, err, len(called))
	}
}

func TestResendSegmentRedirectDoesNotForwardCredential(t *testing.T) {
	forbidden := httptest.NewServer(http.HandlerFunc(func(w http.ResponseWriter, req *http.Request) {
		t.Error("redirect was followed")
	}))
	defer forbidden.Close()
	transport := fixtureResendSegment(t, func(w http.ResponseWriter, req *http.Request) {
		http.Redirect(w, req, forbidden.URL, http.StatusTemporaryRedirect)
	})
	_, err := transport.Project(t.Context(), segmentTestEmail, "", true, func() bool { return true }, nil)
	var providerError *resendSegmentError
	if !errors.As(err, &providerError) || providerError.status != http.StatusTemporaryRedirect {
		t.Fatalf("unexpected redirect outcome %v", err)
	}
}
