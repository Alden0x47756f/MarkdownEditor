package main

import (
	"bytes"
	"errors"
	"regexp"
	"strings"
)

const scanBudget = 256 << 10
const titleBudget = 2 << 10

type heading struct {
	Title  string `json:"title"`
	Level  int    `json:"level"`
	Offset int64  `json:"offset"`
}

// Preserve fence and partial-line state between bounded scans. A single
// physical line larger than RAM only keeps the first titleBudget bytes.
type outlineScanner struct {
	relaxedHeaders                 bool
	cursor, lineStart, previousAt  int64
	line, scratch                  []byte
	partial                        bool
	afterCR                        bool
	fence                          byte
	fenceLength                    int
	fenceInfo                      string
	fencePrefix, fenceContinuation string
	parents                        []fenceContainer
	frontMatter                    int
	mathClose                      string
	noMathBrackets                 bool
	equations                      equationCounts
	tailDollar, tailBracket        bool
	tailLast                       byte
	previous                       string
}

type fenceContainer struct {
	open   string
	indent int // Continuation columns, or -1 for a block quote.
}

var listPrefix = regexp.MustCompile(`^ {0,3}(?:[-+*]|[0-9]{1,9}[.)])(?: +|$)`)

func expandIndentTabs(line string) string {
	if !strings.ContainsRune(line, '\t') {
		return line
	}
	var out strings.Builder
	column := 0
	for _, ch := range line {
		if ch == '\t' {
			n := 4 - column%4
			out.WriteString(strings.Repeat(" ", n))
			column += n
		} else {
			out.WriteRune(ch)
			column++
		}
	}
	return out.String()
}

// Follow the same quote markers and list-item indentation as the fence's
// parent block. A dedent (or an absent quote marker) ends an unclosed fence.
func (s *outlineScanner) fenceContent(line string) string {
	rest := expandIndentTabs(line)
	for i, parent := range s.parents {
		trim := strings.TrimLeft(rest, " ")
		spaces := len(rest) - len(trim)
		if parent.indent >= 0 {
			if trim == "" {
				rest = ""
				continue
			}
			if spaces >= parent.indent {
				rest = rest[parent.indent:]
				continue
			}
		} else if spaces <= 3 && strings.HasPrefix(trim, ">") {
			rest = strings.TrimPrefix(trim[1:], " ")
			continue
		}
		s.parents = s.parents[:i]
		s.fence, s.fenceLength = 0, 0
		break
	}
	if s.fence != 0 {
		return rest
	}
	for len(s.parents) < 100 {
		trim := strings.TrimLeft(rest, " ")
		if trim == "" || len(rest)-len(trim) > 3 {
			break
		}
		if trim[0] == '>' {
			s.parents = append(s.parents, fenceContainer{"> ", -1})
			rest = strings.TrimPrefix(trim[1:], " ")
			continue
		}
		if !strings.ContainsRune("-*+0123456789", rune(trim[0])) {
			break
		}
		prefix := listPrefix.FindString(rest)
		if prefix == "" {
			break
		}
		marker := strings.TrimRight(prefix, " ")
		indent := len(prefix)
		if indent == len(marker) || indent-len(marker) > 4 {
			indent = len(marker) + 1
		}
		s.parents = append(s.parents, fenceContainer{marker + strings.Repeat(" ", indent-len(marker)), indent})
		rest = rest[min(indent, len(rest)):]
	}
	return rest
}

func (s *outlineScanner) reset() {
	*s = outlineScanner{line: s.line[:0], scratch: s.scratch, relaxedHeaders: s.relaxedHeaders, noMathBrackets: s.noMathBrackets}
}

type equationCounts struct {
	Dollars  int64 `json:"dollars"`
	Brackets int64 `json:"brackets"`
	Fences   int64 `json:"fences"`
}

// Content is bounded for heading extraction. Retain two delimiter flags for
// the rest of a long line, including a delimiter split at a read boundary.
func (s *outlineScanner) scanMathTail(tail []byte, prev byte) {
	if len(tail) == 0 {
		return
	}
	s.tailDollar = s.tailDollar || (prev == '$' && tail[0] == '$') || bytes.Contains(tail, []byte("$$"))
	s.tailBracket = s.tailBracket || (prev == '\\' && tail[0] == ']') || bytes.Contains(tail, []byte("\\]"))
	s.tailLast = tail[len(tail)-1]
}

func (s *outlineScanner) mathLine(content string, opening bool) bool {
	if opening {
		switch {
		case strings.HasPrefix(content, "$$"):
			s.mathClose, content = "$$", content[2:]
		case !s.noMathBrackets && strings.HasPrefix(content, "\\["):
			s.mathClose, content = "\\]", content[2:]
		default:
			return false
		}
	}
	if s.mathClose == "$$" && (strings.Contains(content, "$$") || s.tailDollar) {
		s.equations.Dollars++
		s.mathClose = ""
	} else if s.mathClose == "\\]" && (strings.Contains(content, "\\]") || s.tailBracket) {
		s.equations.Brackets++
		s.mathClose = ""
	}
	return true
}

func fenceRun(line string, marker byte) int {
	n := 0
	for n < len(line) && line[n] == marker {
		n++
	}
	return n
}

func (s *outlineScanner) parseLine() *heading {
	line := string(s.line)
	if s.partial {
		line = strings.ToValidUTF8(line, "")
	}
	trimmed := strings.TrimSpace(line)
	previous, previousAt := s.previous, s.previousAt
	s.previous = ""
	if s.lineStart == 0 && trimmed == "---" {
		s.frontMatter = 1
		return nil
	}
	if s.frontMatter > 0 {
		switch {
		case trimmed == "---" || trimmed == "...":
			s.frontMatter = 0
			return nil
		case s.frontMatter == 2 || trimmed == "":
			return nil
		case strings.Contains(line, ":"):
			s.frontMatter = 2
			return nil
		default:
			s.frontMatter = 0
		}
	}
	inside := s.fenceContent(line)
	content := strings.TrimLeft(inside, " ")
	if s.mathClose != "" {
		s.mathLine(content, false)
		return nil
	}
	if len(inside)-len(content) > 3 || content == "" {
		return nil
	}
	if s.fence != 0 {
		n := fenceRun(content, s.fence)
		if n >= s.fenceLength && strings.TrimSpace(content[n:]) == "" && !s.partial {
			s.fence, s.fenceLength, s.fenceInfo = 0, 0, ""
		}
		return nil
	}
	if s.mathLine(content, true) {
		return nil
	}
	first := content[0]
	if first == 0x60 || first == '~' {
		n := fenceRun(content, first)
		if n >= 3 && (first != 0x60 || !strings.ContainsRune(content[n:], 0x60)) {
			s.fence, s.fenceLength = first, n
			s.fenceInfo = strings.TrimSpace(content[n:])
			if language := strings.Fields(s.fenceInfo); len(language) > 0 && strings.EqualFold(language[0], "math") {
				s.equations.Fences++
			}
			var prefix, continuation strings.Builder
			for _, parent := range s.parents {
				prefix.WriteString(parent.open)
				if parent.indent < 0 {
					continuation.WriteString("> ")
				} else {
					continuation.WriteString(strings.Repeat(" ", parent.indent))
				}
			}
			prefix.WriteString(inside[:len(inside)-len(content)])
			s.fencePrefix, s.fenceContinuation = prefix.String(), continuation.String()
			return nil
		}
	}
	// Outline extraction retains its own rules for top-level headings.
	content = strings.TrimLeft(line, " ")
	if len(line)-len(content) > 3 || content == "" || content[0] == '\t' {
		return nil
	}
	first = content[0]
	if first == '#' {
		n := fenceRun(content, '#')
		if n <= 6 && (s.relaxedHeaders || len(content) == n || content[n] == ' ' || content[n] == '\t') {
			label := strings.TrimRight(content[n:], " \t")
			withoutHash := strings.TrimRight(label, "#")
			if strings.HasSuffix(withoutHash, " ") || strings.HasSuffix(withoutHash, "\t") {
				label = withoutHash
			}
			label = strings.TrimSpace(label)
			if s.partial {
				label += "…"
			}
			return &heading{Title: label, Level: n, Offset: s.lineStart}
		}
	}
	if (first == '=' || first == '-') && fenceRun(trimmed, first) == len(trimmed) && previous != "" {
		level := 1
		if first == '-' {
			level = 2
		}
		return &heading{Title: previous, Level: level, Offset: previousAt}
	}
	if !s.partial && !strings.ContainsRune(">*+-|", rune(first)) {
		s.previous, s.previousAt = trimmed, s.lineStart
	}
	return nil
}

func (d *document) headings(cursor int64, limit int) ([]heading, int64, bool, error) {
	s := &d.outline
	if cursor == 0 {
		s.reset()
	} else if cursor != s.cursor {
		return nil, 0, false, errors.New("大纲位置已过期，请从 0 重新建立大纲")
	}
	if limit <= 0 {
		limit = 128
	}
	limit = min(limit, 1024)
	if s.scratch == nil {
		s.scratch = make([]byte, scanBudget)
	}
	b := s.scratch[:min(int64(scanBudget), d.size-s.cursor)]
	if err := d.readAt(b, s.cursor); err != nil {
		return nil, 0, false, err
	}
	items := s.scanLines(b, d.size, limit)
	return items, s.cursor, s.cursor == d.size, nil
}

func (s *outlineScanner) scanLines(b []byte, size int64, limit int) []heading {
	items := make([]heading, 0)
	for len(b) > 0 {
		// A heading limit or the read budget can split a CRLF pair between
		// two calls. Consume its LF without introducing a second empty line.
		if s.afterCR {
			s.afterCR = false
			if b[0] == '\n' {
				b = b[1:]
				s.cursor++
				s.lineStart = s.cursor
				continue
			}
		}
		eol := bytes.IndexAny(b, "\r\n")
		n := eol
		if n == -1 {
			n = len(b)
		}
		take := min(n, titleBudget-len(s.line))
		s.line = append(s.line, b[:take]...)
		if take < n {
			prev := s.tailLast
			if !s.partial && len(s.line) > 0 {
				prev = s.line[len(s.line)-1]
			}
			s.scanMathTail(b[take:n], prev)
		}
		s.partial = s.partial || take < n
		advance := n
		if eol >= 0 {
			s.afterCR = b[eol] == '\r'
			advance++
		}
		s.cursor += int64(advance)
		b = b[advance:]
		if eol >= 0 || s.cursor == size {
			if h := s.parseLine(); h != nil && limit > 0 {
				items = append(items, *h)
			}
			s.line, s.partial, s.lineStart = s.line[:0], false, s.cursor
			s.tailDollar, s.tailBracket, s.tailLast = false, false, 0
			if limit > 0 && len(items) == limit {
				break
			}
		}
	}
	return items
}
