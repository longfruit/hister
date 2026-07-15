// SPDX-License-Identifier: AGPL-3.0-or-later

package twitter

import (
	"encoding/json"
	"fmt"
	"strings"

	"github.com/PuerkitoBio/goquery"

	"github.com/asciimoo/hister/config"
	"github.com/asciimoo/hister/server/document"
	"github.com/asciimoo/hister/server/types"
)

// Extracts text and images from Twitter/X posts.
type TwitterExtractor struct {
	cfg *config.Extractor
}

// Name returns a short human-readable identifier used in log messages and as
// the YAML config key (lowercased). "TwitterExtractor" -> yaml key "twitter".
func (e *TwitterExtractor) Name() string {
	return "Twitter"
}

// Description returns a short summary of what this extractor does.
// It is surfaced by the /api/config endpoint.
func (e *TwitterExtractor) Description() string {
	return "Extracts text and images from Twitter/X posts."
}

// GetConfig returns the extractor's current configuration, or built-in
// defaults when SetConfig has not been called yet.
func (e *TwitterExtractor) GetConfig() *config.Extractor {
	if e.cfg == nil {
		return &config.Extractor{
			Enable:  true,
			Options: map[string]any{},
		}
	}
	return e.cfg
}

// SetConfig applies cfg to the extractor.
// Reject any unrecognised option key with a descriptive error.
func (e *TwitterExtractor) SetConfig(c *config.Extractor) error {
	for k := range c.Options {
		return fmt.Errorf("unknown option %q", k)
	}
	e.cfg = c
	return nil
}

// Match reports whether this extractor should handle the given document.
func (e *TwitterExtractor) Match(d *document.Document) bool {
	return strings.HasPrefix(d.URL, "https://x.com/") || strings.HasPrefix(d.URL, "https://twitter.com/")
}

// tweetImageFilter checks if an image src is a tweet content image (base64, not profile/emoji).
func tweetImageFilter(src string) bool {
	return strings.Contains(src, "data:image/") &&
		!strings.Contains(src, "profile_images") &&
		!strings.Contains(src, ".svg")
}

// extractTweetImageInfo extracts image info from an img element.
func extractTweetImageInfo(img *goquery.Selection) (document.ImageEntry, bool) {
	src, exists := img.Attr("src")
	if !exists {
		return document.ImageEntry{}, false
	}
	if !tweetImageFilter(src) {
		return document.ImageEntry{}, false
	}
	alt, _ := img.Attr("alt")
	if alt == "" {
		alt = "Tweet Image"
	}
	title, _ := img.Attr("title")
	if title == "" {
		title = ""
	}
	return document.ImageEntry{Src: src, Alt: alt, Title: title}, true
}

// Extract extracts text from Twitter/X posts.
// Only Preview() extracts images and adds them to metadata.
func (e *TwitterExtractor) Extract(d *document.Document) (types.ExtractorState, error) {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(d.HTML))
	if err != nil {
		return types.ExtractorContinue, fmt.Errorf("failed to parse HTML: %w", err)
	}

	// Extract text from tweetText elements
	var texts []string
	doc.Find("article[data-testid='tweet']").Each(func(_ int, s *goquery.Selection) {
		textDiv := s.Find("div[data-testid='tweetText']")
		if textDiv.Length() > 0 {
			text := strings.TrimSpace(textDiv.Text())
			if text != "" {
				texts = append(texts, text)
			}
		}
	})

	// Join all tweet texts with newlines and clean up whitespace
	d.Text = strings.Join(texts, "\n")
	d.Text = strings.ReplaceAll(d.Text, "  ", " ")
	d.Text = strings.ReplaceAll(d.Text, "\n  ", "\n")
	d.Text = strings.TrimSpace(d.Text)

	if d.Text == "" {
		return types.ExtractorContinue, nil
	}

	return types.ExtractorStop, nil
}

// Preview renders text and images from Twitter/X posts.
// Text and images are interlaced by tweet.
func (e *TwitterExtractor) Preview(d *document.Document) (types.PreviewResponse, types.ExtractorState, error) {
	doc, err := goquery.NewDocumentFromReader(strings.NewReader(d.HTML))
	if err != nil {
		return types.PreviewResponse{}, types.ExtractorContinue, fmt.Errorf("failed to parse HTML: %w", err)
	}

	var b strings.Builder

	// Process each tweet together - text and images interlaced
	doc.Find("article[data-testid='tweet']").Each(func(_ int, s *goquery.Selection) {
		// Extract text from this tweet
		textDiv := s.Find("div[data-testid='tweetText']")
		var tweetText string
		if textDiv.Length() > 0 {
			tweetText = strings.TrimSpace(textDiv.Text())
		}

		// Format tweet text with HTML elements
		if tweetText != "" {
			parts := strings.Split(tweetText, "  ")
			for i, part := range parts {
				cleanPart := strings.Join(strings.Fields(part), " ")
				if cleanPart != "" {
					b.WriteString("<div>")
					b.WriteString(cleanPart)
					b.WriteString("</div>")
					if i < len(parts)-1 {
						b.WriteString("\n")
					}
				}
			}
			b.WriteString("\n\n")
		}

		// Extract images from this tweet
		var imgHTMLs []string
		s.Find("img").Each(func(_ int, img *goquery.Selection) {
			entry, ok := extractTweetImageInfo(img)
			if !ok {
				return
			}
			// Build img tag with only src, alt, and title attributes
			var imgTag strings.Builder
			imgTag.WriteString("<img")
			if entry.Src != "" {
				imgTag.WriteString(` src="`)
				imgTag.WriteString(entry.Src)
				imgTag.WriteString(`"`)
			}
			if entry.Alt != "" {
				imgTag.WriteString(` alt="`)
				imgTag.WriteString(entry.Alt)
				imgTag.WriteString(`"`)
			}
			if entry.Title != "" {
				imgTag.WriteString(` title="`)
				imgTag.WriteString(entry.Title)
				imgTag.WriteString(`"`)
			}
			imgTag.WriteString(">")
			imgHTMLs = append(imgHTMLs, imgTag.String())
		})

		// Add images after text for this tweet
		if len(imgHTMLs) > 0 {
			b.WriteString("<div>")
			b.WriteString(strings.Join(imgHTMLs, "\n"))
			b.WriteString("</div>")
			b.WriteString("\n\n")
		}
		// Add divider after each tweet group
		b.WriteString("<hr style=\"border:none;border-top:1px solid #444;margin:16px 0;\"></hr>\n")
	})

	// Add images to metadata
	var images []document.ImageEntry
	doc.Find("article[data-testid='tweet']").Each(func(_ int, s *goquery.Selection) {
		s.Find("img").Each(func(_ int, img *goquery.Selection) {
			entry, ok := extractTweetImageInfo(img)
			if !ok {
				return
			}
			images = append(images, entry)
		})
	})

	if len(images) > 0 {
		raw, _ := json.Marshal(images)
		if d.Metadata == nil {
			d.Metadata = make(map[string]any)
		}
		d.Metadata["images"] = string(raw)
	}

	// Build preview HTML
	if b.Len() > 0 {
		b.WriteString("\n")
	}

	return types.PreviewResponse{Content: b.String()}, types.ExtractorStop, nil
}
