package main

import (
	"bytes"
	"errors"
)

const previewStride int64 = 2 << 20

// A sparse index lets reverse scrolling and later jumps restore the fence state
// without keeping the text in memory. Each engine request does bounded work.
type previewIndex struct {
	noMathBrackets bool
	current        outlineScanner
	marks          []outlineScanner
	scratch        []byte
}

func copyState(s outlineScanner) outlineScanner {
	s.scratch = nil
	s.line = bytes.Clone(s.line)
	s.parents = append([]fenceContainer(nil), s.parents...)
	return s
}

func windowFence(s *outlineScanner) reply {
	if s.fenceLength == 0 {
		return nil
	}
	return reply{"marker": string(s.fence), "width": s.fenceLength, "info": s.fenceInfo,
		"prefix": s.fencePrefix, "continuation": s.fenceContinuation}
}

func (p *previewIndex) invalidate(offset int64) {
	keep := min(int(offset/previewStride), len(p.marks))
	clear(p.marks[keep:])
	p.marks = p.marks[:keep]
	if p.current.cursor > offset {
		p.current = outlineScanner{}
	}
}

func (d *document) previewContext(offset int64) (reply, error) {
	if offset < 0 || offset > d.size {
		return nil, errors.New("预览位置无效")
	}
	p := &d.preview
	nearest := min(int(offset/previewStride), len(p.marks))
	if p.current.cursor > offset || p.current.cursor < int64(nearest)*previewStride {
		p.current = outlineScanner{}
		if nearest > 0 {
			p.current = copyState(p.marks[nearest-1])
		}
	}
	s := &p.current
	s.noMathBrackets = p.noMathBrackets
	if s.cursor < offset {
		if p.scratch == nil {
			p.scratch = make([]byte, scanBudget)
		}
		boundary := (s.cursor/previewStride + 1) * previewStride
		buf := p.scratch[:min(offset-s.cursor, boundary-s.cursor, int64(scanBudget))]
		if err := d.readAt(buf, s.cursor); err != nil {
			return nil, err
		}
		s.scanLines(buf, d.size, 0)
		if s.cursor == boundary && nearest == len(p.marks) {
			p.marks = append(p.marks, copyState(*s))
		}
	}
	result := reply{"done": s.cursor == offset, "midLine": s.lineStart < s.cursor,
		"equations": s.equations, "mathClose": s.mathClose}
	if s.fenceLength > 0 {
		result["fence"] = windowFence(s)
	}
	if s.cursor == offset && s.lineStart < offset {
		// Entering partway through an opening/closing marker needs the state
		// *after* that physical line as well. Read only the normal line budget.
		first := copyState(*s)
		sample := p.scratch[:min(int64(titleBudget+1), d.size-offset)]
		if err := d.readAt(sample, offset); err != nil {
			return nil, err
		}
		n := bytes.IndexAny(sample, "\r\n")
		if n == -1 {
			n = len(sample)
		}
		take := min(n, titleBudget-len(first.line))
		first.line = append(first.line, sample[:take]...)
		if take < n {
			prev := first.tailLast
			if !first.partial && len(first.line) > 0 {
				prev = first.line[len(first.line)-1]
			}
			first.scanMathTail(sample[take:n], prev)
		}
		first.partial = first.partial || take < n
		first.parseLine()
		result["afterLine"] = windowFence(&first)
		result["afterEquations"] = first.equations
		result["afterMathClose"] = first.mathClose
	}
	return result, nil
}
