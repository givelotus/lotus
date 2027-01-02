package main

import (
	"encoding/json"
	"encoding/xml"
	"errors"
	"fmt"
	"io"
	"maps"
	"net/http"
	"net/http/httptest"
	"os"
	"strings"
	"testing"
	"time"

	"github.com/google/uuid"
)

func TestPostMarkdown(t *testing.T) {
	for _, test := range []struct{ name, source, page, mail, plain string }{
		{"site link", "See [docs](/developers/).",
			`<p>See <a href="/developers/">docs</a>.</p>`, `<p>See <a href="https://lotus.net/developers/">docs</a>.</p>`, "See docs (https://lotus.net/developers/)."},
		{"allowed links", "[a](https://x.test/?q=1&b=2) [b](mailto:a@b.test)",
			`<p><a href="https://x.test/?q=1&amp;b=2">a</a> <a href="mailto:a@b.test">b</a></p>`, "", "a (https://x.test/?q=1&b=2) b (mailto:a@b.test)"},
		{"refused links keep their words", `[a](javascript:alert(1)) [*b*](http://x.test) [c](//x.test) [d](/\x.test) [e](data:text/html,x) [f](#x) <http://y.test>`,
			`<p>a <em>b</em> c d e f http://y.test</p>`, "", "a b c d e f http://y.test"},
		{"raw HTML is text", "<script>alert(1)</script> <b onclick=x>hi</b>\n\n<div>\n\nend",
			"<p>&lt;script&gt;alert(1)&lt;/script&gt; &lt;b onclick=x&gt;hi&lt;/b&gt;</p>\n<p>&lt;div&gt;</p>\n<p>end</p>", "", "<script>alert(1)</script> <b onclick=x>hi</b>\n\n<div>\n\nend"},
		{"lists and headings", "## New\n\n- one `std@0.2.0`\n- two\n\n3. x\n4. y",
			"<h5>New</h5>\n<ul>\n<li>one <code>std@0.2.0</code></li>\n<li>two</li>\n</ul>\n<ol start=\"3\">\n<li>x</li>\n<li>y</li>\n</ol>", "", "New\n\n- one std@0.2.0\n- two\n\n3. x\n4. y"},
	} {
		if got := strings.TrimSpace(postHTML(test.source, "")); got != test.page {
			t.Errorf("%s: page\n%s\nwant\n%s", test.name, got, test.page)
		}
		if got := strings.TrimSpace(postHTML(test.source, "https://lotus.net")); test.mail != "" && got != test.mail {
			t.Errorf("%s: mail\n%s\nwant\n%s", test.name, got, test.mail)
		}
		if got := postPlain(test.source, "https://lotus.net"); got != test.plain {
			t.Errorf("%s: plain\n%s\nwant\n%s", test.name, got, test.plain)
		}
	}
}

func TestUpdateMail(t *testing.T) {
	post := updatePost{Slug: "a-post", Date: "2027-01-02", Title: `Fees & "more"`, Summary: "Short.", Body: "- [Read](/updates/)."}
	mail := updateMail(post, "https://lotus.net").fill(map[string]string{"unsubscribe": "https://api.test/u?a=1&b=2"})
	for _, want := range []string{"Fees &amp; &#34;more&#34;", "January 2, 2027", `href="https://lotus.net/updates/#a-post"`, `href="https://lotus.net/updates/"`,
		`href="https://api.test/u?a=1&amp;b=2"`, "prefers-color-scheme: dark"} {
		if !strings.Contains(mail.HTML, want) {
			t.Error("the HTML has no", want)
		}
	}
	for _, want := range []string{"https://lotus.net/updates/#a-post", "https://api.test/u?a=1&b=2", "Read (https://lotus.net/updates/)"} {
		if !strings.Contains(mail.Plain, want) {
			t.Error("the text has no", want)
		}
	}
	if mail.Subject != post.Title || strings.Contains(mail.HTML+mail.Plain, "{{") || strings.Contains(mail.HTML, "<img") {
		t.Error("a wrong subject, a placeholder left over, or a picture of our own")
	}
	if directory := os.Getenv("MAIL_SAMPLE"); directory != "" {
		_ = os.WriteFile(directory, []byte(mail.HTML), 0o600)
	}
}

// updatesFixture adds the update routes, a fake mail service and one post.
type updatesFixture struct {
	*adminFixture
	token  string
	mail   *resendAccountMail
	sent   []resendMessage
	keys   []string
	answer func() (*http.Response, error)
	post   map[string]any
}

func newUpdatesFixture(t *testing.T) *updatesFixture {
	f := &updatesFixture{adminFixture: newAdminFixture(t)}
	mail, err := newResendAccountMail(resendTestKey, "news@example.test", "https://members.example.test")
	if err != nil {
		t.Fatal(err)
	}
	mail.client.Transport = resendTestTransport(func(r *http.Request) (*http.Response, error) {
		var message resendMessage
		if err := json.NewDecoder(r.Body).Decode(&message); err != nil {
			t.Error(err)
		}
		f.sent, f.keys = append(f.sent, message), append(f.keys, r.Header.Get("Idempotency-Key"))
		if f.answer != nil {
			return f.answer()
		}
		return httpReply(200, `{"id":"taken"}`), nil
	})
	f.mail = mail
	f.service.registerUpdates(f.mux, updatesMailer{mail: mail, hearsBounces: true})
	f.exec("DELETE FROM citizens.update_posts")
	f.exec("DELETE FROM citizens.accounts")
	_, f.token = f.admin("owner-" + uuid.NewString()[:8] + "@example.test")
	f.post = map[string]any{"slug": "first", "date": "2027-01-02", "title": "First", "summary": "Sum", "body": "Body", "published": true}
	return f
}

func httpReply(status int, body string) *http.Response {
	return &http.Response{StatusCode: status, Body: io.NopCloser(strings.NewReader(body)), Header: http.Header{}}
}

// ask calls an admin route and returns the decoded answer.
func (f *updatesFixture) ask(want int, method, route string, body any) map[string]any {
	f.t.Helper()
	raw, _ := json.Marshal(body)
	reply := f.call(method, "/api/v1/admin/posts"+route, string(raw), f.token, nil)
	var answer map[string]any
	_ = json.Unmarshal(reply.Body.Bytes(), &answer)
	if reply.Code != want {
		f.t.Fatalf("%s %s: status %d %s, want %d", method, route, reply.Code, reply.Body, want)
	}
	return answer
}

func (f *updatesFixture) reader(name string) uuid.UUID {
	f.t.Helper()
	id, _ := f.account(name + "@example.test")
	f.exec(`INSERT INTO citizens.newsletter_preferences
		(account_id, consent_email, email_verified_at, subscribed, consent_version, changed_at, revision)
		SELECT id, email, email_verified_at, true, 'default-on/1', now(), 1 FROM citizens.accounts WHERE id = $1`, id)
	return id
}

// work runs the delivery worker until nothing is due.
func (f *updatesFixture) work() {
	f.t.Helper()
	for {
		handled, err := sendNextDelivery(f.ctx, f.pool, f.mail, "https://api.example.test")
		if err != nil {
			f.t.Fatal(err)
		}
		if !handled {
			return
		}
	}
}

func (f *updatesFixture) state(id uuid.UUID) string {
	f.t.Helper()
	var state string
	if err := f.pool.QueryRow(f.ctx, `SELECT COALESCE((SELECT string_agg(state, ',') FROM citizens.campaign_deliveries WHERE account_id = $1), 'none')`, id).Scan(&state); err != nil {
		f.t.Fatal(err)
	}
	return state
}

func TestUpdatePostsPostgreSQL(t *testing.T) {
	f := newUpdatesFixture(t)
	public := func() map[string]string {
		t.Helper()
		reply := f.call("GET", "/api/v1/updates", "", "", nil)
		var answer map[string]string
		if err := json.Unmarshal(reply.Body.Bytes(), &answer); err != nil || reply.Code != 200 || reply.Header().Get("Cache-Control") != "public, max-age=60" {
			t.Fatal(reply.Code, err, reply.Header())
		}
		return answer
	}
	_, member := f.account("member@example.test")
	for _, route := range []string{"GET ", "PUT ", "DELETE ", "POST /preview", "POST /test", "POST /send"} {
		method, rest, _ := strings.Cut(route, " ")
		for _, token := range []string{"", member} {
			if reply := f.call(method, "/api/v1/admin/posts"+rest, "{}", token, nil); reply.Code != http.StatusNotFound {
				t.Errorf("%s answered %d to someone who is no admin", route, reply.Code)
			}
		}
	}

	f.post["published"] = false
	f.post["title"] = "A & B"
	id := f.ask(200, "PUT", "", f.post)["id"]
	if answer := public(); strings.Contains(answer["html"]+answer["feed"], "first") {
		t.Error("a draft is public")
	}
	if code := f.ask(409, "PUT", "", f.post)["code"]; code != "slug_taken" {
		t.Error("the same link name twice:", code)
	}
	for field, value := range map[string]any{"title": " ", "slug": "No Spaces", "date": "2027-13-01", "summary": "", "body": "", "published": "yes"} {
		broken := map[string]any{}
		for k, v := range f.post {
			broken[k] = v
		}
		broken[field] = value
		f.ask(400, "PUT", "", broken)
	}
	f.post["id"], f.post["published"] = id, true
	f.ask(200, "PUT", "", f.post)
	answer := public()
	for _, want := range []string{`<article id="first" class="update-entry" lang="en"><!--email_off--><h3>A &amp; B</h3>`, `<time datetime="2027-01-02">`, "<p>Body</p>"} {
		if !strings.Contains(answer["html"], want) {
			t.Errorf("the page has no %s: %s", want, answer["html"])
		}
	}
	for _, want := range []string{`<guid isPermaLink="true">https://members.example.test/updates/#first</guid>`, "<pubDate>Sat, 02 Jan 2027 00:00:00 GMT</pubDate>", "&lt;p&gt;Body&lt;/p&gt;"} {
		if !strings.Contains(answer["feed"], want) {
			t.Errorf("the feed has no %s: %s", want, answer["feed"])
		}
	}
	preview := f.ask(200, "POST", "/preview", f.post)
	if preview["page"] != answer["html"] || !strings.Contains(preview["email"].(string), "Read it on lotus.net") || !strings.Contains(preview["plain"].(string), "Body") {
		t.Error("the preview is not what gets published")
	}
	// Characters that XML forbids, as they are and as references.
	odd := maps.Clone(f.post)
	odd["title"], odd["summary"], odd["body"] = "A\x01 & B", "S\x0b\uffff", "&#8;Body [a](http://x.test) [b](downloads/) [c](/ok/)\x1b"
	f.ask(200, "PUT", "", odd)
	if err := xml.Unmarshal([]byte(public()["feed"]), new(struct{})); err != nil {
		t.Error("the feed cannot be read:", err)
	}
	if dropped := fmt.Sprint(f.ask(200, "POST", "/preview", odd)["droppedLinks"]); dropped != "[http://x.test downloads/]" {
		t.Error("links that became plain words:", dropped)
	}
	f.ask(200, "PUT", "", f.post)

	// Small enough to receive, but not to send once it is an email.
	large := maps.Clone(f.post)
	large["body"] = strings.Repeat(`"`, 400<<10)
	for _, route := range []string{"PUT ", "POST /test"} {
		method, rest, _ := strings.Cut(route, " ")
		if code := f.ask(413, method, rest, large)["code"]; code != "post_too_large" {
			t.Errorf("%s: %v", route, code)
		}
	}
	large["body"] = strings.Repeat("words ", 100<<10)
	f.ask(200, "PUT", "", large)
	f.ask(200, "PUT", "", f.post)
	f.post["id"] = uuid.NewString()
	f.post["slug"] = "other"
	f.ask(404, "PUT", "", f.post)

	// A later deploy leaves edited and deleted posts alone.
	f.ask(200, "DELETE", "", map[string]any{"id": id})
	f.exec(updatePostsMigration)
	if answer := public(); answer["html"] != "" {
		t.Error("a deploy brought a deleted post back")
	}
}

// Updates can have a sender of their own, and sending works without the
// provider's reports: the page only says that they are missing.
func TestUpdatesSenderAndMissingReportsPostgreSQL(t *testing.T) {
	f := newUpdatesFixture(t)
	reader := f.reader("ann")
	id := f.ask(200, "PUT", "", f.post)["id"]
	if missing := f.ask(200, "GET", "", nil)["bouncesMissing"]; missing != false {
		t.Error("with the webhook:", missing)
	}
	from, err := f.mail.from("updates@example.test")
	if err != nil {
		t.Fatal(err)
	}
	f.mail, f.mux = from, http.NewServeMux()
	f.service.registerUpdates(f.mux, updatesMailer{mail: from})
	if missing := f.ask(200, "GET", "", nil)["bouncesMissing"]; missing != true {
		t.Error("without the webhook:", missing)
	}
	f.ask(200, "POST", "/send", map[string]any{"id": id})
	f.work()
	if f.state(reader) != "sent" || len(f.sent) != 1 || f.sent[0].From != `"Lotus" <updates@example.test>` {
		t.Errorf("%s %+v", f.state(reader), f.sent)
	}
	if same, err := from.from(""); err != nil || same.sender != from.sender {
		t.Error("no sender of its own must mean the account mail's:", err)
	}
	if _, err := from.from("Lotus <updates@example.test>"); err == nil {
		t.Error("a sender that is no bare address was accepted")
	}
}

func TestCampaignPostgreSQL(t *testing.T) {
	f := newUpdatesFixture(t)
	ann, ben, cat, dan := f.reader("ann"), f.reader("ben"), f.reader("cat"), f.reader("dan")
	off, _ := f.account("off@example.test")
	f.post["published"] = false
	id := f.ask(200, "PUT", "", f.post)["id"]
	f.post["id"] = id
	send := map[string]any{"id": id}
	if code := f.ask(409, "POST", "/send", send)["code"]; code != "post_draft" {
		t.Error("a draft:", code)
	}
	f.post["published"] = true
	f.ask(200, "PUT", "", f.post)
	f.exec("UPDATE citizens.sessions SET created_at = now() - interval '6 minutes'")
	if code := f.ask(403, "POST", "/send", send)["code"]; code != "reauthentication_required" {
		t.Error("an old sign-in:", code)
	}
	f.exec("UPDATE citizens.sessions SET created_at = now()")

	recipients := func() (any, any) {
		post := f.ask(200, "GET", "", nil)["posts"].([]any)[0].(map[string]any)
		return post["recipients"], post["deliveries"]
	}
	if n, _ := recipients(); n != 4.0 {
		t.Error("recipients before sending:", n)
	}
	if queued := f.ask(200, "POST", "/send", send)["queued"]; queued != 4.0 {
		t.Error("queued", queued)
	}
	if code := f.ask(409, "POST", "/send", send)["code"]; code != "nobody_left" {
		t.Error("a second press:", code)
	}

	// Ben unsubscribes with the link of an earlier message, after the queueing.
	link, err := unsubscribeLink(f.ctx, f.pool, "https://api.example.test", ben.String())
	if err != nil {
		t.Fatal(err)
	}
	path := strings.TrimPrefix(link, "https://api.example.test")
	open := httptest.NewRecorder()
	f.mux.ServeHTTP(open, httptest.NewRequest("GET", path, nil))
	if open.Code != http.StatusSeeOther || open.Header().Get("Location") != "https://members.example.test/updates/unsubscribe/#"+strings.TrimPrefix(path, unsubscribePath) {
		t.Error("opening the link:", open.Code, open.Header().Get("Location"))
	}
	if n, _ := recipients(); n != 0.0 {
		t.Error("recipients after queueing:", n)
	}
	for range 2 {
		click := httptest.NewRequest("POST", path, strings.NewReader("List-Unsubscribe=One-Click"))
		click.Header.Set("Content-Type", "application/x-www-form-urlencoded")
		reply := httptest.NewRecorder()
		f.mux.ServeHTTP(reply, click)
		if reply.Code != 200 {
			t.Error("one-click unsubscribe:", reply.Code, reply.Body)
		}
	}
	wrong := httptest.NewRecorder()
	f.mux.ServeHTTP(wrong, httptest.NewRequest("POST", unsubscribePath+uuid.NewString(), nil))
	if wrong.Code != 404 {
		t.Error("an unknown link:", wrong.Code)
	}
	// Cat's address bounced in the meantime.
	f.exec("SELECT citizens.block_updates('bounce-' || gen_random_uuid(), 'cat@example.test', 'suppressed', now())")

	f.work()
	if len(f.sent) != 2 || f.state(ann) != "sent" || f.state(dan) != "sent" || f.state(ben) != "skipped" || f.state(cat) != "skipped" || f.state(off) != "none" {
		t.Fatalf("%d sent; ann %s ben %s cat %s dan %s off %s", len(f.sent), f.state(ann), f.state(ben), f.state(cat), f.state(dan), f.state(off))
	}
	for _, mail := range f.sent {
		link := strings.Trim(mail.Headers["List-Unsubscribe"], "<>")
		if len(mail.To) != 1 || mail.Subject != "First" || mail.Headers["List-Unsubscribe-Post"] != "List-Unsubscribe=One-Click" ||
			!strings.HasPrefix(link, "https://api.example.test"+unsubscribePath) || !strings.Contains(mail.HTML, link) || !strings.Contains(mail.Text, link) {
			t.Errorf("message: %+v", mail)
		}
	}
	if f.sent[0].Headers["List-Unsubscribe"] == f.sent[1].Headers["List-Unsubscribe"] || f.keys[0] == f.keys[1] {
		t.Error("two people share a link or a key")
	}
	if _, states := recipients(); states.(map[string]any)["sent"] != 2.0 || states.(map[string]any)["skipped"] != 2.0 {
		t.Error("totals:", states)
	}

	// The provider's trouble. Each case is one new reader and another press.
	due := func() {
		f.exec("UPDATE citizens.campaign_deliveries SET next_attempt_at = now() WHERE state = 'waiting'")
	}
	next := func(name string) uuid.UUID {
		id := f.reader(name)
		f.ask(200, "POST", "/send", send)
		f.sent, f.keys = nil, nil
		return id
	}
	timeout := func() (*http.Response, error) { return nil, errors.New("connection lost") }
	tooMany := func() (*http.Response, error) { return httpReply(429, `{}`), nil }

	eve := next("eve")
	f.answer = timeout
	f.work()
	due()
	f.answer = nil
	f.work()
	if f.state(eve) != "sent" || len(f.keys) != 2 || f.keys[0] != f.keys[1] {
		t.Error("a lost answer must be asked again under the same key:", f.state(eve), len(f.keys))
	}

	fay := next("fay")
	f.answer = timeout
	f.work()
	f.exec("UPDATE citizens.campaign_deliveries SET unsure_since = now() - interval '23 hours 1 minute' WHERE account_id = $1", fay)
	due()
	f.work()
	if f.state(fay) != "unknown" || len(f.sent) != 1 {
		t.Error("past the provider's memory it must stop:", f.state(fay), len(f.sent))
	}
	f.ask(409, "POST", "/send", send)

	gus := next("gus")
	f.answer = tooMany
	f.work()
	var unsure *time.Time
	if err := f.pool.QueryRow(f.ctx, "SELECT unsure_since FROM citizens.campaign_deliveries WHERE account_id = $1", gus).Scan(&unsure); err != nil || unsure != nil || f.state(gus) != "waiting" {
		t.Error("a refused request counts as possibly delivered:", unsure, err, f.state(gus))
	}
	due()
	f.answer = nil
	f.work()
	if f.state(gus) != "sent" {
		t.Error("after the provider's limit:", f.state(gus))
	}

	hal := next("hal")
	f.answer = func() (*http.Response, error) { return httpReply(422, `{}`), nil }
	f.work()
	if f.state(hal) != "failed" {
		t.Error("refused for good:", f.state(hal))
	}
	f.answer = nil
	if queued := f.ask(200, "POST", "/send", send)["queued"]; queued != 1.0 {
		t.Error("Send again must reach the one it failed for, got", queued)
	}
	f.work()
	if f.state(hal) != "sent" {
		t.Error("sent again:", f.state(hal))
	}

	// Refused for good, but only after a try whose answer was lost: that one
	// may have arrived, so nobody is to be mailed again.
	for _, status := range []int{400, 401, 403, 409, 422} {
		name := fmt.Sprintf("lost-%d", status)
		person := next(name)
		f.answer = timeout
		f.work()
		due()
		f.answer = func() (*http.Response, error) { return httpReply(status, `{"name":"invalid_idempotent_request"}`), nil }
		f.work()
		if f.state(person) != "unknown" || len(f.sent) != 2 {
			t.Errorf("HTTP %d after a lost answer: %s, %d requests", status, f.state(person), len(f.sent))
		}
		f.answer = nil
		if code := f.ask(409, "POST", "/send", send)["code"]; code != "nobody_left" {
			t.Errorf("HTTP %d after a lost answer: Send again: %v", status, code)
		}
	}

	// Taking the post down stops what is still waiting.
	ivy := next("ivy")
	f.post["published"] = false
	f.ask(200, "PUT", "", f.post)
	f.work()
	if f.state(ivy) != "skipped" || len(f.sent) != 0 {
		t.Error("a post taken down still goes out:", f.state(ivy))
	}

	// A test goes to the admin alone.
	sentTo := f.ask(200, "POST", "/test", f.post)["sentTo"].(string)
	if len(f.sent) != 1 || f.sent[0].To[0] != sentTo || !strings.HasPrefix(sentTo, "owner-") {
		t.Error("test:", f.sent)
	}
}

// Every value of a delivery's own reaches only its own message, and as text.
func TestBulkMailFields(t *testing.T) {
	got := bulkMail{"Hi {{name}}", "<b>{{name}}</b>{{other}}", "{{name}} {{name}}"}.fill(map[string]string{"name": "<A&B>"})
	if want := (bulkMail{"Hi <A&B>", "<b>&lt;A&amp;B&gt;</b>{{other}}", "<A&B> <A&B>"}); got != want {
		t.Errorf("%+v", got)
	}
}
