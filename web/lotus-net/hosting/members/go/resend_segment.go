package main

import (
	"bytes"
	"context"
	"encoding/csv"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"mime/multipart"
	"net/http"
	"net/textproto"
	"net/url"
	"regexp"
	"strings"
	"time"
)

const resendSegmentAPI = "https://api.resend.com"

var (
	resendSegmentIDPattern = regexp.MustCompile(`^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$`)
	errResendSegmentInput  = errors.New("invalid Lotus Updates segment request")
)

type resendSegmentTransport struct {
	apiKey, segmentID string
	client            *http.Client
}

type resendSegmentState string

const (
	resendSegmentOff        resendSegmentState = "off"
	resendSegmentSubscribed resendSegmentState = "subscribed"
	resendSegmentSuppressed resendSegmentState = "suppressed"
	resendSegmentMissing    resendSegmentState = "missing"
	resendSegmentUnbound    resendSegmentState = "contact_unbound"
	resendSegmentChanged    resendSegmentState = "contact_changed"
	resendSegmentSuperseded resendSegmentState = "superseded"
)

type resendSegmentProjection struct {
	ContactID string
	State     resendSegmentState
}

// Error holds only log-safe metadata. An unconfirmed mutation needs a fresh
// read of provider state before the next worker attempts any write.
type resendSegmentError struct {
	status       int
	retry        bool
	unknownWrite bool
}

func (e *resendSegmentError) Error() string {
	if e.status > 0 {
		return fmt.Sprintf("Resend Lotus Updates request failed (HTTP %d)", e.status)
	}
	return "Resend Lotus Updates state could not be confirmed"
}

func (e *resendSegmentError) Retryable() bool           { return e.retry }
func (e *resendSegmentError) MutationUnconfirmed() bool { return e.unknownWrite }

func newResendSegmentTransport(apiKey, segmentID string) (*resendSegmentTransport, error) {
	if apiKey == "" || strings.ContainsFunc(apiKey, func(r rune) bool { return r < '!' || r > '~' }) ||
		!resendSegmentIDPattern.MatchString(segmentID) {
		return nil, errResendSegmentInput
	}
	return &resendSegmentTransport{
		apiKey: apiKey, segmentID: segmentID,
		client: &http.Client{Timeout: 5 * time.Second, CheckRedirect: func(*http.Request, []*http.Request) error {
			return http.ErrUseLastResponse
		}},
	}, nil
}

type resendSegmentContact struct {
	Object       string `json:"object"`
	ID           string `json:"id"`
	Email        string `json:"email"`
	Unsubscribed *bool  `json:"unsubscribed"`
}

// Project reconciles one already-authorized choice. The worker serializes
// writes per recipient and supplies a guard that rechecks the current revision
// immediately before mutation. The worker must persist a discovered contact ID
// before calling again with that ID and rechecking provider state. Missing new
// contacts require separate seeding.
func (s *resendSegmentTransport) Project(ctx context.Context, email, knownID string, desired bool, isCurrent, beforeAdd func() bool) (resendSegmentProjection, error) {
	if email == "" || normalizeEmail(email) != email || isCurrent == nil ||
		(knownID != "" && !resendSegmentIDPattern.MatchString(knownID)) {
		return resendSegmentProjection{}, errResendSegmentInput
	}
	ctx, cancel := context.WithTimeout(ctx, 12*time.Second)
	defer cancel()

	contact, state, err := s.inspectContact(ctx, email, knownID, desired)
	projection := resendSegmentProjection{ContactID: knownID, State: state}
	if err != nil || state == resendSegmentChanged {
		return projection, err
	}
	if contact.ID != "" {
		projection.ContactID = contact.ID
	}
	if state != "" {
		return projection, nil
	}
	if knownID == "" {
		if !isCurrent() {
			return resendSegmentProjection{State: resendSegmentSuperseded}, nil
		}
		projection.State = resendSegmentUnbound
		return projection, nil
	}
	member, err := s.hasMembership(ctx, contact.ID)
	if err != nil {
		return projection, err
	}
	if !isCurrent() {
		projection.State = resendSegmentSuperseded
		return projection, nil
	}
	confirmed := resendSegmentOff
	if desired {
		confirmed = resendSegmentSubscribed
	}
	if member == desired {
		projection.State = confirmed
		return projection, nil
	}

	path := "/contacts/" + contact.ID + "/segments/" + s.segmentID
	method := http.MethodDelete
	if desired {
		if beforeAdd == nil || !beforeAdd() {
			return projection, &resendSegmentError{retry: true}
		}
		method = http.MethodPost
	}
	if _, err := s.request(ctx, method, path, "", nil, nil, false); err != nil {
		return projection, err
	}
	member, err = s.hasMembership(ctx, contact.ID)
	if err != nil || member != desired {
		return projection, &resendSegmentError{retry: true, unknownWrite: true}
	}
	if desired {
		_, state, err = s.inspectContact(ctx, email, contact.ID, true)
		if err != nil {
			return projection, &resendSegmentError{retry: true, unknownWrite: true}
		}
		if state != "" {
			projection.State = state
			return projection, nil
		}
	}
	if !isCurrent() {
		return projection, &resendSegmentError{retry: true, unknownWrite: true}
	}
	projection.State = confirmed
	return projection, nil
}

func (s *resendSegmentTransport) inspectContact(ctx context.Context, email, knownID string, desired bool) (resendSegmentContact, resendSegmentState, error) {
	if desired {
		blocked, err := s.isSuppressed(ctx, email)
		if err != nil {
			return resendSegmentContact{}, "", err
		}
		if blocked {
			return resendSegmentContact{}, resendSegmentSuppressed, nil
		}
	}
	var contact resendSegmentContact
	missing, err := s.request(ctx, http.MethodGet, "/contacts/"+url.PathEscape(email), "", nil, &contact, true)
	if err != nil {
		return contact, "", err
	}
	if missing {
		switch {
		case !desired:
			return contact, resendSegmentOff, nil
		case knownID != "":
			return contact, resendSegmentChanged, nil
		default:
			return contact, resendSegmentMissing, nil
		}
	}
	if contact.Object != "contact" || !resendSegmentIDPattern.MatchString(contact.ID) ||
		normalizeEmail(contact.Email) != email || contact.Unsubscribed == nil {
		return contact, "", &resendSegmentError{retry: true}
	}
	if knownID != "" && knownID != contact.ID {
		return contact, resendSegmentChanged, nil
	}
	if desired && *contact.Unsubscribed {
		return contact, resendSegmentSuppressed, nil
	}
	return contact, "", nil
}

func (s *resendSegmentTransport) isSuppressed(ctx context.Context, email string) (bool, error) {
	var suppression struct {
		Object string `json:"object"`
		Email  string `json:"email"`
	}
	missing, err := s.request(ctx, http.MethodGet, "/suppressions/"+url.PathEscape(email), "", nil, &suppression, true)
	if err != nil || missing {
		return false, err
	}
	if suppression.Object != "suppression" || normalizeEmail(suppression.Email) != email {
		return false, &resendSegmentError{retry: true}
	}
	return true, nil
}

func (s *resendSegmentTransport) hasMembership(ctx context.Context, contactID string) (bool, error) {
	path := "/contacts/" + contactID + "/segments"
	var after string
	for range 10 {
		query := url.Values{"limit": {"100"}}
		if after != "" {
			query.Set("after", after)
		}
		var list struct {
			Object  string `json:"object"`
			HasMore *bool  `json:"has_more"`
			Data    []struct {
				ID string `json:"id"`
			} `json:"data"`
		}
		if _, err := s.request(ctx, http.MethodGet, path+"?"+query.Encode(), "", nil, &list, false); err != nil {
			return false, err
		}
		if list.Object != "list" || list.HasMore == nil || list.Data == nil {
			return false, &resendSegmentError{retry: true}
		}
		for _, item := range list.Data {
			if !resendSegmentIDPattern.MatchString(item.ID) {
				return false, &resendSegmentError{retry: true}
			}
			if item.ID == s.segmentID {
				return true, nil
			}
		}
		if !*list.HasMore {
			return false, nil
		}
		if len(list.Data) == 0 {
			break
		}
		next := list.Data[len(list.Data)-1].ID
		if next == after {
			break
		}
		after = next
	}
	return false, &resendSegmentError{retry: true}
}

// SeedContact starts an asynchronous create-if-absent import for a new opted-in
// address after Project reports missing. It grants no segment membership. The
// documented conflict strategy leaves any racing existing contact untouched.
// A caller records the returned import ID and reads contact state before adding
// the address to the segment.
func (s *resendSegmentTransport) SeedContact(ctx context.Context, email string, isCurrent func() bool) (string, error) {
	if email == "" || normalizeEmail(email) != email || isCurrent == nil {
		return "", errResendSegmentInput
	}
	var body bytes.Buffer
	form := multipart.NewWriter(&body)
	headers := textproto.MIMEHeader{
		"Content-Disposition": {`form-data; name="file"; filename="contact.csv"`},
		"Content-Type":        {"text/csv"},
	}
	part, err := form.CreatePart(headers)
	if err != nil {
		return "", errResendSegmentInput
	}
	if err := csv.NewWriter(part).WriteAll([][]string{{"Email"}, {email}}); err != nil {
		return "", errResendSegmentInput
	}
	if err := form.WriteField("column_map", `{"email":"Email"}`); err != nil {
		return "", errResendSegmentInput
	}
	if err := form.WriteField("on_conflict", "skip"); err != nil {
		return "", errResendSegmentInput
	}
	if err := form.Close(); err != nil {
		return "", errResendSegmentInput
	}
	if !isCurrent() {
		return "", nil
	}
	var result struct {
		Object string `json:"object"`
		ID     string `json:"id"`
	}
	_, err = s.request(ctx, http.MethodPost, "/contacts/imports", form.FormDataContentType(), &body, &result, false)
	if err != nil {
		return "", err
	}
	if result.Object != "contact_import" || !resendSegmentIDPattern.MatchString(result.ID) {
		return "", &resendSegmentError{retry: true, unknownWrite: true}
	}
	return result.ID, nil
}

func (s *resendSegmentTransport) request(ctx context.Context, method, path, contentType string, body io.Reader, output any, allowMissing bool) (bool, error) {
	mutation := method != http.MethodGet
	req, err := http.NewRequestWithContext(ctx, method, resendSegmentAPI+path, body)
	if err != nil {
		return false, errResendSegmentInput
	}
	req.Header.Set("Authorization", "Bearer "+s.apiKey)
	req.Header.Set("Accept", "application/json")
	if contentType != "" {
		req.Header.Set("Content-Type", contentType)
	}
	resp, err := s.client.Do(req)
	if err != nil {
		return false, &resendSegmentError{retry: true, unknownWrite: mutation}
	}
	defer resp.Body.Close()
	if resp.StatusCode == http.StatusNotFound && allowMissing {
		return true, nil
	}
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		unknown := resp.StatusCode >= 500 || resp.StatusCode == http.StatusRequestTimeout
		retry := unknown || resp.StatusCode == http.StatusTooManyRequests ||
			resp.StatusCode == http.StatusConflict || (mutation && resp.StatusCode == http.StatusNotFound)
		return false, &resendSegmentError{status: resp.StatusCode, retry: retry, unknownWrite: mutation && unknown}
	}
	const maxBody = 64 << 10
	if output == nil {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, maxBody))
		return false, nil
	}
	raw, err := io.ReadAll(io.LimitReader(resp.Body, maxBody+1))
	if err != nil || len(raw) > maxBody || json.Unmarshal(raw, output) != nil {
		return false, &resendSegmentError{retry: true, unknownWrite: mutation}
	}
	return false, nil
}
