package main

import (
	"bufio"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"os"
	"strings"
)

type request struct {
	Op, Path, Text     string
	Prefix, Suffix     string
	Offset, Limit      int64
	Start, End         int64
	Cursor             int64
	RelaxedHeaders     bool
	NoMathBrackets     bool
	ExpectedTarget     *targetVersion
	Archive            *archiveSpan
	IncludeDefinitions bool
}

type reply map[string]any

func (d *document) status() reply {
	return reply{"path": d.path, "size": d.size, "dirty": d.dirty, "bom": d.bom}
}

func handle(active **document, req request) (reply, error) {
	d := *active
	switch req.Op {
	case "open", "new":
		next := &document{}
		if req.Op == "open" {
			var err error
			next, err = openDocument(req.Path)
			if err != nil {
				return nil, err
			}
		}
		d.close()
		*active = next
		return next.status(), nil
	case "stat":
		return d.status(), nil
	case "read", "imageMarkers":
		view, err := d.readView(req.Archive)
		if err != nil {
			return nil, err
		}
		if req.Op == "imageMarkers" {
			found, err := view.imageMarkers(req.IncludeDefinitions)
			return reply{"found": found}, err
		}
		start, end, text, err := view.read(req.Offset, req.Limit)
		return reply{"start": start, "end": end, "text": text, "eof": end == view.size}, err
	case "edit":
		err := d.edit(req.Start, req.End, req.Text)
		return d.status(), err
	case "archive":
		offset, err := d.archiveRange(req.Start, req.End)
		return reply{"offset": offset}, err
	case "restore":
		if d.archive == nil || req.Offset < 0 || req.Limit < 0 {
			return nil, errors.New("无法读取撤销记录")
		}
		source := io.MultiReader(strings.NewReader(req.Prefix), io.NewSectionReader(d.archive, req.Offset, req.Limit), strings.NewReader(req.Suffix))
		err := d.splice(req.Start, req.End, source, req.Limit+int64(len(req.Prefix))+int64(len(req.Suffix)))
		return d.status(), err
	case "save":
		err := d.saveExpected(req.Path, req.ExpectedTarget)
		return d.status(), err
	case "outline":
		d.outline.relaxedHeaders = req.RelaxedHeaders
		d.outline.noMathBrackets = req.NoMathBrackets
		items, next, done, err := d.headings(req.Cursor, int(req.Limit))
		return reply{"items": items, "next": next, "done": done}, err
	case "previewContext":
		if req.NoMathBrackets != d.preview.noMathBrackets {
			d.preview = previewIndex{noMathBrackets: req.NoMathBrackets}
		}
		return d.previewContext(req.Offset)
	case "exit":
		return reply{}, nil
	default:
		return nil, errors.New("未知的文件命令")
	}
}

func run(input io.Reader, output io.Writer) error {
	active := &document{}
	defer func() { active.close() }()
	reader := bufio.NewReader(input)
	encoder := json.NewEncoder(output)
	encoder.SetEscapeHTML(false)
	for {
		line, err := reader.ReadBytes('\n')
		if len(line) == 0 && err == io.EOF {
			return nil
		}
		if err != nil && err != io.EOF {
			return err
		}
		var req request
		var resp reply
		reqErr := json.Unmarshal(line, &req)
		if reqErr == nil {
			resp, reqErr = handle(&active, req)
		}
		if reqErr != nil {
			resp = reply{"ok": false, "error": reqErr.Error()}
		} else {
			resp["ok"] = true
		}
		if err := encoder.Encode(resp); err != nil {
			return err
		}
		if req.Op == "exit" && reqErr == nil {
			return nil
		}
	}
}

func main() {
	if err := run(os.Stdin, os.Stdout); err != nil {
		fmt.Fprintln(os.Stderr, err)
		os.Exit(1)
	}
}
