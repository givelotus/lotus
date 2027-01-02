package main

import (
	"bytes"
	"context"
	_ "embed"
	"fmt"
	"net/http"
	"net/url"
	"strings"
	"text/template"
	"time"

	"github.com/jackc/pgx/v5"
	"github.com/yuin/goldmark"
	"github.com/yuin/goldmark/ast"
	"github.com/yuin/goldmark/parser"
	"github.com/yuin/goldmark/text"
	"github.com/yuin/goldmark/util"
)

//go:embed migrations/028_update_posts.sql
var updatePostsMigration string

type updatePost struct {
	ID        string `json:"id"`
	Slug      string `json:"slug"`
	Date      string `json:"date"` // 2027-01-02
	Title     string `json:"title"`
	Summary   string `json:"summary"` // Markdown
	Body      string `json:"body"`    // Markdown
	Published bool   `json:"published"`
}

// CommonMark without its two raw HTML parsers: a tag in a post is shown as the
// text it is.
var markdown = goldmark.New(goldmark.WithParser(parser.NewParser(
	parser.WithBlockParsers(
		util.Prioritized(parser.NewSetextHeadingParser(), 100),
		util.Prioritized(parser.NewThematicBreakParser(), 200),
		util.Prioritized(parser.NewListParser(), 300),
		util.Prioritized(parser.NewListItemParser(), 400),
		util.Prioritized(parser.NewCodeBlockParser(), 500),
		util.Prioritized(parser.NewATXHeadingParser(), 600),
		util.Prioritized(parser.NewFencedCodeBlockParser(), 700),
		util.Prioritized(parser.NewBlockquoteParser(), 800),
		util.Prioritized(parser.NewParagraphParser(), 1000),
	),
	parser.WithInlineParsers(
		util.Prioritized(parser.NewCodeSpanParser(), 100),
		util.Prioritized(parser.NewLinkParser(), 200),
		util.Prioritized(parser.NewAutoLinkParser(), 300),
		util.Prioritized(parser.NewEmphasisParser(), 500),
	),
	parser.WithParagraphTransformers(parser.DefaultParagraphTransformers()...),
)))

// postLink allows https, mailto and links within the site. base makes the last
// kind whole for a reader that is not on the site: a feed or an email.
func postLink(raw []byte, base string) ([]byte, bool) {
	link, err := url.Parse(string(raw))
	switch {
	case err != nil:
		return nil, false
	case link.Scheme == "https" && link.Host != "", link.Scheme == "mailto":
		return raw, true
	case link.Scheme == "" && link.Host == "" && strings.HasPrefix(link.Path, "/") && !bytes.ContainsRune(raw, '\\'):
		return append([]byte(base), raw...), true
	}
	return nil, false
}

// parsePost also returns the targets of the links it turned into plain words.
func parsePost(source []byte, base string) (ast.Node, []string) {
	root := markdown.Parser().Parse(text.NewReader(source))
	var refused []ast.Node
	var targets []string
	_ = ast.Walk(root, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		if !entering {
			return ast.WalkContinue, nil
		}
		ok, target := true, ""
		switch n := node.(type) {
		case *ast.Heading:
			n.Level = min(n.Level+3, 6) // a post's own title is an h3
		case *ast.Link:
			target = string(n.Destination)
			n.Destination, ok = postLink(n.Destination, base)
		case *ast.Image:
			target = string(n.Destination)
			n.Destination, ok = postLink(n.Destination, base)
		case *ast.AutoLink:
			if n.AutoLinkType == ast.AutoLinkURL {
				target = string(n.URL(source))
				_, ok = postLink(n.URL(source), "")
			}
		}
		if !ok {
			refused, targets = append(refused, node), append(targets, target)
		}
		return ast.WalkContinue, nil
	})
	for _, node := range refused { // keep the words, drop the link
		parent := node.Parent()
		if auto, ok := node.(*ast.AutoLink); ok {
			parent.InsertBefore(parent, node, ast.NewString(auto.Label(source)))
		}
		for child := node.FirstChild(); child != nil; child = node.FirstChild() {
			parent.InsertBefore(parent, node, child)
		}
		parent.RemoveChild(parent, node)
	}
	return root, targets
}

func postHTML(source, base string) string {
	var out bytes.Buffer
	root, _ := parsePost([]byte(source), base)
	if err := markdown.Renderer().Render(&out, []byte(source), root); err != nil {
		return "" // only a failing writer can cause this
	}
	return out.String()
}

// postPlain is the same Markdown for a reader without HTML.
func postPlain(source, base string) string {
	raw := []byte(source)
	var out strings.Builder
	lines := func(node ast.Node) {
		for i := range node.Lines().Len() {
			line := node.Lines().At(i)
			out.Write(line.Value(raw))
		}
		out.WriteString("\n")
	}
	root, _ := parsePost(raw, base)
	_ = ast.Walk(root, func(node ast.Node, entering bool) (ast.WalkStatus, error) {
		switch n := node.(type) {
		case *ast.Text:
			if entering {
				words := n.Segment.Value(raw)
				if n.Parent().Kind() != ast.KindCodeSpan {
					words = util.UnescapePunctuations(util.ResolveEntityNames(util.ResolveNumericReferences(words)))
				}
				out.Write(words)
				if n.HardLineBreak() {
					out.WriteString("\n")
				} else if n.SoftLineBreak() {
					out.WriteString(" ")
				}
			}
		case *ast.String:
			if entering {
				out.Write(n.Value)
			}
		case *ast.AutoLink:
			if entering {
				out.Write(n.Label(raw))
			}
		case *ast.Link:
			if !entering {
				fmt.Fprintf(&out, " (%s)", n.Destination)
			}
		case *ast.Image:
			if !entering {
				fmt.Fprintf(&out, " (%s)", n.Destination)
			}
		case *ast.ListItem:
			if entering {
				marker := "- "
				if list := n.Parent().(*ast.List); list.IsOrdered() {
					position := list.Start
					for before := n.PreviousSibling(); before != nil; before = before.PreviousSibling() {
						position++
					}
					marker = fmt.Sprintf("%d. ", position)
				}
				out.WriteString(marker)
			}
		case *ast.ThematicBreak:
			if entering {
				out.WriteString("---\n\n")
			}
		case *ast.CodeBlock, *ast.FencedCodeBlock:
			if entering {
				lines(n)
			}
		case *ast.TextBlock, *ast.List:
			if !entering {
				out.WriteString("\n")
			}
		case *ast.Paragraph, *ast.Heading:
			if !entering {
				out.WriteString("\n\n")
			}
		}
		return ast.WalkContinue, nil
	})
	return strings.TrimSpace(out.String())
}

var postFuncs = template.FuncMap{
	"page":  func(source string) string { return postHTML(source, "") },
	"whole": postHTML,
	"plain": postPlain,
	"rfc": func(date string) string {
		day, _ := time.Parse(time.DateOnly, date)
		return day.Format(http.TimeFormat)
	},
}

// The part of the Updates page that comes from the database. "html" escapes;
// "page" and "whole" return finished HTML. Without email_off the site's CDN
// takes std@0.2.0 for an address and hides it from everyone without scripts.
var pageTemplate = template.Must(template.New("page").Funcs(postFuncs).Parse(
	`{{range .}}<article id="{{html .Slug}}" class="update-entry" lang="en"><!--email_off--><h3>{{html .Title}}</h3>
<p class="date"><time datetime="{{.Date}}">{{.Date}}</time></p>
{{page .Summary}}{{page .Body}}<!--/email_off--></article>
{{end}}`))

var feedTemplate = template.Must(template.New("feed").Funcs(postFuncs).Parse(
	`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom" xmlns:content="http://purl.org/rss/1.0/modules/content/">
  <channel>
    <title>Lotus Updates</title>
    <link>{{.Site}}/updates/</link>
    <atom:link href="{{.Site}}/updates/feed.xml" rel="self" type="application/rss+xml"/>
    <description>What's new in Lotus and what you can try.</description>
{{$site := .Site}}{{range .Posts}}    <item>
      <title>{{html .Title}}</title>
      <link>{{$site}}/updates/#{{.Slug}}</link>
      <guid isPermaLink="true">{{$site}}/updates/#{{.Slug}}</guid>
      <pubDate>{{rfc .Date}}</pubDate>
      <description>{{html (plain .Summary $site)}}</description>
      <content:encoded>{{html (whole .Summary $site)}}{{html (whole .Body $site)}}</content:encoded>
    </item>
{{end}}  </channel>
</rss>
`))

// readable drops the characters that XML 1.0 does not allow in any form. One of
// them, pasted or written as &#8;, would make the whole feed unreadable.
func readable(text string) string {
	return strings.Map(func(r rune) rune {
		if r < ' ' && r != '\t' && r != '\n' && r != '\r' || r == 0xFFFE || r == 0xFFFF {
			return -1
		}
		return r
	}, text)
}

func render(t *template.Template, data any) string {
	var out strings.Builder
	if err := t.Execute(&out, data); err != nil {
		panic(err) // the templates are constants and the tests run each of them
	}
	return readable(out.String())
}

const selectUpdatePosts = `SELECT id::text, slug, posted_on::text, title, summary, body, published FROM citizens.update_posts `

func (s *signup) readPosts(ctx context.Context, rest string, args ...any) ([]updatePost, error) {
	rows, err := s.pool.Query(ctx, selectUpdatePosts+rest, args...)
	if err != nil {
		return nil, err
	}
	return pgx.CollectRows(rows, pgx.RowToStructByPos[updatePost])
}

// publicUpdates is what the site shows: the page's articles and the feed.
func (s *signup) publicUpdates(w http.ResponseWriter, r *http.Request) {
	posts, err := s.readPosts(r.Context(), `WHERE published ORDER BY posted_on DESC, created_at DESC`)
	if err != nil {
		sessionUnavailable(w)
		return
	}
	w.Header().Set("Cache-Control", "public, max-age=60")
	authJSON(w, http.StatusOK, map[string]string{
		"html": render(pageTemplate, posts),
		"feed": render(feedTemplate, map[string]any{"Site": s.origin.String(), "Posts": posts}),
	})
}
