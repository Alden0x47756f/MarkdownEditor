package main

import (
	"bytes"
	"errors"
	"fmt"
	"io"
	"os"
	"path/filepath"
	"runtime"
	"sort"
	"strings"
	"unicode/utf8"
)

var utf8BOM = []byte{0xef, 0xbb, 0xbf}

// A piece references a byte range on disk. End is its exclusive position in
// the edited document, so an arbitrary viewport can be located by binary search.
type piece struct {
	added               bool
	offset, length, end int64
}

type document struct {
	path            string
	original        *os.File
	privateSnapshot string
	opened          os.FileInfo
	additions       *os.File
	archive         *os.File // deleted selections, retained across save for undo
	addedBytes      int64
	pieces          []piece
	size            int64
	bom, dirty      bool
	outline         outlineScanner
	preview         previewIndex
}

func openDocument(path string) (*document, error) {
	if path == "" {
		return nil, errors.New("请选择文件")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return nil, err
	}
	f, err := openSnapshot(path)
	if err != nil {
		return nil, err
	}
	info, err := f.Stat()
	if err != nil || !info.Mode().IsRegular() {
		f.Close()
		return nil, fmt.Errorf("无法读取普通文件 %s", path)
	}
	var prefix [3]byte
	n, err := f.ReadAt(prefix[:], 0)
	if err != nil && err != io.EOF {
		f.Close()
		return nil, err
	}
	if n >= 2 && ((prefix[0] == 0xff && prefix[1] == 0xfe) || (prefix[0] == 0xfe && prefix[1] == 0xff)) {
		f.Close()
		return nil, errors.New("此文件使用 UTF-16，请先转换为 UTF-8")
	}
	d := &document{path: path, original: f, opened: info, bom: bytes.Equal(prefix[:n], utf8BOM)}
	d.resetPieces()
	return d, nil
}

func (d *document) resetPieces() {
	var first int64
	if d.bom {
		first = int64(len(utf8BOM))
	}
	d.size = d.opened.Size() - first
	d.pieces = nil
	if d.size > 0 {
		d.pieces = []piece{{offset: first, length: d.size, end: d.size}}
	}
}

func (d *document) clearAdditions() {
	if d.additions != nil {
		name := d.additions.Name()
		d.additions.Close()
		os.Remove(name)
		d.additions = nil
	}
	d.addedBytes = 0
}

func (d *document) close() {
	if d.archive != nil {
		name := d.archive.Name()
		d.archive.Close()
		os.Remove(name)
		d.archive = nil
	}
	d.releaseSources()
}

func (d *document) releaseSources() {
	d.clearAdditions()
	if d.original != nil {
		d.original.Close()
	}
	if d.privateSnapshot != "" {
		os.Remove(d.privateSnapshot)
		d.privateSnapshot = ""
	}
}

func (d *document) source(p piece) *os.File {
	if p.added {
		return d.additions
	}
	return d.original
}

func (d *document) firstPiece(offset int64) int {
	return sort.Search(len(d.pieces), func(i int) bool { return d.pieces[i].end > offset })
}

// readAt fills buf exactly. A short read means that the snapshot was lost.
func (d *document) readAt(buf []byte, offset int64) error {
	for i := d.firstPiece(offset); len(buf) > 0; i++ {
		if i >= len(d.pieces) {
			return io.ErrUnexpectedEOF
		}
		p := d.pieces[i]
		length := min(int64(len(buf)), p.end-offset)
		fileOffset := p.offset + p.length - (p.end - offset)
		n, err := d.source(p).ReadAt(buf[:length], fileOffset)
		if n != int(length) {
			return fmt.Errorf("读取文件片段失败 (%d/%d 字节): %w", n, length, err)
		}
		offset += length
		buf = buf[length:]
	}
	return nil
}

// Align a position in bounded space, even when the physical line is gigabytes long.
func (d *document) align(offset int64, forward bool) (int64, error) {
	if offset <= 0 || offset >= d.size {
		return offset, nil
	}
	var sample [8]byte
	lo, hi := max(int64(0), offset-4), min(d.size, offset+4)
	b := sample[:hi-lo]
	if err := d.readAt(b, lo); err != nil {
		return 0, err
	}
	i := int(offset - lo)
	if b[i-1] == '\r' && b[i] == '\n' {
		if forward {
			return offset + 1, nil
		}
		return offset - 1, nil
	}
	if forward {
		for i < len(b) && !utf8.RuneStart(b[i]) {
			i++
		}
	} else {
		for i > 0 && !utf8.RuneStart(b[i]) {
			i--
		}
	}
	return lo + int64(i), nil
}

func (d *document) read(offset, limit int64) (int64, int64, string, error) {
	if offset < 0 || offset > d.size || limit <= 0 || limit > 64<<20 {
		return 0, 0, "", errors.New("读取范围无效（单次最多 64 MiB）")
	}
	start, err := d.align(offset, false)
	if err != nil {
		return 0, 0, "", err
	}
	end, err := d.align(offset+min(limit, d.size-offset), true)
	if err != nil {
		return 0, 0, "", err
	}
	buf := make([]byte, end-start)
	if err = d.readAt(buf, start); err != nil {
		return 0, 0, "", err
	}
	if !utf8.Valid(buf) {
		return 0, 0, "", fmt.Errorf("文件在字节 %d 至 %d 之间包含无效的 UTF-8 文本", start, end)
	}
	return start, end, string(buf), nil
}

type archiveSpan struct{ Offset, Length int64 }

// Borrow the archive handle for this read only. A single piece makes all
// offsets, UTF-8 alignment and EOF checks relative to the supplied selection.
func (d *document) readView(span *archiveSpan) (*document, error) {
	if span == nil {
		return d, nil
	}
	if d.archive == nil || span.Offset < 0 || span.Length < 0 {
		return nil, errors.New("撤销记录范围无效")
	}
	info, err := d.archive.Stat()
	if err != nil || span.Offset > info.Size()-span.Length {
		return nil, errors.New("撤销记录范围无效")
	}
	p := piece{offset: span.Offset, length: span.Length, end: span.Length}
	return &document{original: d.archive, size: span.Length, pieces: []piece{p}}, nil
}

const imageScanBytes = 256 << 10

// This is a cheap prefilter, not a Markdown parser. Keep the longest possible
// partial marker so a split "![" or "<img" is visible in the next chunk.
func (d *document) imageMarkers(includeDefinitions bool) (bool, error) {
	buf := make([]byte, min(d.size, imageScanBytes)+3)
	carry := 0
	for offset := int64(0); offset < d.size; {
		n := min(d.size-offset, imageScanBytes)
		block := buf[:carry+int(n)]
		if err := d.readAt(block[carry:], offset); err != nil {
			return false, err
		}
		// Deleted text can contain only the definition of an image reference
		// whose label is still in the live document.
		if bytes.Contains(block, []byte("![")) || includeDefinitions && bytes.Contains(block, []byte("]:")) {
			return true, nil
		}
		for rest := block; len(rest) >= 4; {
			i := bytes.IndexByte(rest, '<')
			if i < 0 || i+4 > len(rest) {
				break
			}
			rest = rest[i+1:]
			if rest[0]|0x20 == 'i' && rest[1]|0x20 == 'm' && rest[2]|0x20 == 'g' {
				return true, nil
			}
		}
		carry = min(3, len(block))
		copy(buf, block[len(block)-carry:])
		offset += n
	}
	return false, nil
}

// Adjacent spans of the same source can be represented by one piece.
func appendPiece(result []piece, p piece) []piece {
	if p.length == 0 {
		return result
	}
	p.end = p.length
	if n := len(result); n != 0 {
		last := &result[n-1]
		p.end += last.end
		if last.added == p.added && last.offset+last.length == p.offset {
			last.length += p.length
			last.end = p.end
			return result
		}
	}
	return append(result, p)
}

func (d *document) appendRange(result []piece, lo, hi int64) []piece {
	for i := d.firstPiece(lo); lo < hi; i++ {
		p := d.pieces[i]
		n := min(hi, p.end) - lo
		p.offset += p.length - (p.end - lo)
		p.length = n
		result = appendPiece(result, p)
		lo += n
	}
	return result
}

func (d *document) edit(start, end int64, text string) error {
	if start < 0 || end < start || end > d.size || !utf8.ValidString(text) {
		return errors.New("编辑范围或 UTF-8 文本无效")
	}
	return d.splice(start, end, strings.NewReader(text), int64(len(text)))
}

func (d *document) splice(start, end int64, source io.Reader, length int64) error {
	if start < 0 || end < start || end > d.size || length < 0 {
		return errors.New("编辑范围无效")
	}
	for _, pos := range []int64{start, end} {
		aligned, err := d.align(pos, false)
		if err != nil {
			return err
		}
		if aligned != pos {
			return errors.New("编辑范围切断了 UTF-8 字符或 CRLF 换行")
		}
	}
	if length == 0 && end == start {
		return nil
	}
	result := make([]piece, 0, len(d.pieces)+2)
	result = d.appendRange(result, 0, start)
	if length > 0 {
		if d.additions == nil {
			f, err := os.CreateTemp("", "mdeditor-edits-*")
			if err != nil {
				return err
			}
			d.additions = f
		}
		_, err := io.CopyN(io.NewOffsetWriter(d.additions, d.addedBytes), source, length)
		if err != nil {
			return err
		}
		result = appendPiece(result, piece{added: true, offset: d.addedBytes, length: length})
		d.addedBytes += length
	}
	d.pieces = d.appendRange(result, end, d.size)
	d.size += length - (end - start)
	d.dirty = true
	d.outline.reset()
	d.preview.invalidate(start)
	return nil
}

// Large selections should be as undoable as a single keystroke. Store their
// original bytes on disk so a select-all replacement never needs a full string.
func (d *document) archiveRange(start, end int64) (int64, error) {
	if start < 0 || end < start || end > d.size {
		return 0, errors.New("选区范围无效")
	}
	if d.archive == nil {
		var err error
		d.archive, err = os.CreateTemp("", "mdeditor-undo-*")
		if err != nil {
			return 0, err
		}
	}
	offset, err := d.archive.Seek(0, io.SeekEnd)
	if err != nil {
		return 0, err
	}
	for i := d.firstPiece(start); start < end; i++ {
		p := d.pieces[i]
		n := min(end, p.end) - start
		section := io.NewSectionReader(d.source(p), p.offset+p.length-(p.end-start), n)
		if _, err := io.CopyN(d.archive, section, n); err != nil {
			return 0, err
		}
		start += n
	}
	return offset, nil
}

func samePath(a, b string) bool {
	if runtime.GOOS == "windows" {
		return strings.EqualFold(filepath.Clean(a), filepath.Clean(b))
	}
	return filepath.Clean(a) == filepath.Clean(b)
}

// Legacy SMB servers may reject replacing a destination with an open reader.
// Keep an independent copy of the original pieces so a failed retry still
// permits editing, another save, or Save As.
func (d *document) detachSnapshot() error {
	if d.privateSnapshot != "" {
		return nil
	}
	backup, err := os.CreateTemp("", ".mdeditor-original-*")
	if err != nil {
		return err
	}
	n, err := io.Copy(backup, io.NewSectionReader(d.original, 0, d.opened.Size()))
	if err == nil && n != d.opened.Size() {
		err = io.ErrUnexpectedEOF
	}
	if err != nil {
		backup.Close()
		os.Remove(backup.Name())
		return err
	}
	d.original.Close()
	d.original, d.privateSnapshot = backup, backup.Name()
	return nil
}

func (d *document) save(path string) error {
	return d.saveExpected(path, nil)
}

func (d *document) saveExpected(path string, expected *targetVersion) error {
	if path == "" {
		path = d.path
	}
	if path == "" {
		return errors.New("请指定保存位置")
	}
	path, err := filepath.Abs(path)
	if err != nil {
		return err
	}
	target, err := d.prepareTarget(path, expected)
	if err != nil || target.original && !d.dirty {
		return err
	}
	tmp, err := os.CreateTemp(filepath.Dir(path), ".mdeditor-save-*")
	if err != nil {
		return err
	}
	tempName := tmp.Name()
	defer func() {
		tmp.Close()
		os.Remove(tempName)
	}()
	if d.bom {
		if _, err = tmp.Write(utf8BOM); err != nil {
			return err
		}
	}
	buf := make([]byte, 256<<10)
	for _, p := range d.pieces {
		section := io.NewSectionReader(d.source(p), p.offset, p.length)
		count, copyErr := io.CopyBuffer(tmp, section, buf)
		if copyErr != nil {
			return copyErr
		}
		if count != p.length {
			return io.ErrUnexpectedEOF
		}
	}
	if err = tmp.Sync(); err != nil {
		return err
	}
	if err = tmp.Close(); err != nil {
		return err
	}
	// Open the replacement BEFORE committing, so a failure obtaining a new
	// snapshot cannot leave the editor pointing to a superseded original.
	replacement, err := openSnapshot(tempName)
	if err != nil {
		return err
	}
	committed := false
	defer func() {
		if !committed {
			replacement.Close()
		}
	}()
	info, err := replacement.Stat()
	if err != nil {
		return err
	}
	if err = target.commit(tempName, d); err != nil {
		return err
	}
	committed = true
	d.releaseSources()
	d.original, d.opened, d.path = replacement, info, path
	d.resetPieces()
	d.dirty = false
	return nil
}
