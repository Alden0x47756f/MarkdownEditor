package main

import (
	"bytes"
	"crypto/sha256"
	"encoding/json"
	"fmt"
	"io"
	"math/rand"
	"os"
	"path/filepath"
	"slices"
	"strings"
	"testing"
	"time"
	"unicode/utf8"
)

func fixture(t *testing.T, text string) (*document, string) {
	t.Helper()
	path := filepath.Join(t.TempDir(), "原稿 文档.md")
	if err := os.WriteFile(path, []byte(text), 0600); err != nil {
		t.Fatal(err)
	}
	d, err := openDocument(path)
	if err != nil {
		t.Fatal(err)
	}
	t.Cleanup(d.close)
	return d, path
}

func contents(t *testing.T, d *document) string {
	t.Helper()
	_, _, got, err := d.read(0, max(int64(1), d.size))
	if err != nil {
		t.Fatal(err)
	}
	return got
}

func TestUTF8AndCRLFWindows(t *testing.T) {
	const text = "α\r\n中🙂\nend"
	d, _ := fixture(t, string(utf8BOM)+text)
	if !d.bom || d.size != int64(len(text)) {
		t.Fatalf("wrong BOM/size: %v/%d", d.bom, d.size)
	}
	for i := 0; i < len(text); i++ {
		a, b, got, err := d.read(int64(i), 1)
		if err != nil || a > int64(i) || b <= int64(i) || !utf8.ValidString(got) || got != text[a:b] ||
			(strings.HasPrefix(got, "\n") && a > 0 && text[a-1] == '\r') || strings.HasSuffix(got, "\r") {
			t.Fatalf("offset %d: [%d,%d) %q, err=%v", i, a, b, got, err)
		}
	}
	if err := d.edit(3, 3, "split CRLF"); err == nil {
		t.Fatal("accepted a split CRLF")
	}
	if err := d.edit(8, 8, "split emoji"); err == nil {
		t.Fatal("accepted a split emoji")
	}
	for _, off := range []int64{-1, d.size + 1} {
		if _, _, _, err := d.read(off, 1); err == nil {
			t.Fatal("accepted invalid read")
		}
	}
}

func TestRandomPieceEditsAndRepeatedSave(t *testing.T) {
	ref := "根\r\n保持\n🌲"
	d, path := fixture(t, string(utf8BOM)+ref)
	rng := rand.New(rand.NewSource(577))
	words := []string{"", "测试", "🌏", "\r\n", "abc", "\n", "结束", "🎉🌏"}
	for i := 0; i < 250; i++ {
		valid := []int{0}
		for j := 1; j <= len(ref); j++ {
			if j == len(ref) || utf8.RuneStart(ref[j]) && !(ref[j] == '\n' && ref[j-1] == '\r') {
				valid = append(valid, j)
			}
		}
		a, b := valid[rng.Intn(len(valid))], valid[rng.Intn(len(valid))]
		if a > b {
			a, b = b, a
		}
		word := words[rng.Intn(len(words))]
		if err := d.edit(int64(a), int64(b), word); err != nil {
			t.Fatal(err)
		}
		ref = ref[:a] + word + ref[b:]
		if got := contents(t, d); got != ref {
			t.Fatalf("iteration %d: %q != %q", i, got, ref)
		}
		if i%25 == 0 || i == 249 {
			if err := d.save(""); err != nil {
				t.Fatal(err)
			}
			got, err := os.ReadFile(path)
			if err != nil || string(got) != string(utf8BOM)+ref || d.dirty {
				t.Fatalf("save mismatch: %q, %v", got, err)
			}
		}
	}
}

func TestArchivedSelectionSurvivesSaveAndCanBeRestored(t *testing.T) {
	d, _ := fixture(t, "first\r\n🙂\nlast")
	if err := d.edit(0, 0, "added "); err != nil {
		t.Fatal(err)
	}
	original := contents(t, d)
	length := d.size
	offset, err := d.archiveRange(0, length)
	if err != nil {
		t.Fatal(err)
	}
	if err := d.edit(0, length, "x"); err != nil {
		t.Fatal(err)
	}
	if err := d.save(""); err != nil {
		t.Fatal(err)
	}
	if _, err := handle(&d, request{Op: "restore", Start: 0, End: 1, Offset: offset, Limit: length}); err != nil {
		t.Fatal(err)
	}
	if contents(t, d) != original {
		t.Fatal("restored selection lost original bytes")
	}
}

func TestImageMarkersAcrossPiecesAndBuffers(t *testing.T) {
	for _, marker := range []string{"![", "<iMG", "]:"} {
		for split := 1; split < len(marker); split++ {
			d, _ := fixture(t, strings.Repeat("x", imageScanBytes-split)+marker[:split])
			if found, err := d.imageMarkers(true); err != nil || found {
				t.Fatalf("partial %q: %v %v", marker[:split], found, err)
			}
			if err := d.edit(d.size, d.size, marker[split:]); err != nil {
				t.Fatal(err)
			}
			if marker == "]:" {
				if found, err := d.imageMarkers(false); err != nil || found {
					t.Fatalf("unexpected definition match: %v %v", found, err)
				}
			}
			r, err := handle(&d, request{Op: "imageMarkers", IncludeDefinitions: marker == "]:"})
			if err != nil || r["found"] != true {
				t.Fatalf("missed %q split at %d: %v %v", marker, split, r, err)
			}
		}
	}
}

func TestReadArchiveView(t *testing.T) {
	const first, middle, last = "first!", "[x]\r\n汉😀<iM", "g <IMG"
	d, _ := fixture(t, first+middle+last)
	var spans []*archiveSpan
	var pos int64
	for _, text := range []string{first, middle, last} {
		n := int64(len(text))
		offset, err := d.archiveRange(pos, pos+n)
		if err != nil {
			t.Fatal(err)
		}
		spans = append(spans, &archiveSpan{offset, n})
		pos += n
	}
	if err := d.edit(0, d.size, "new"); err != nil {
		t.Fatal(err)
	}
	for i, span := range spans {
		// Neither "![" nor "<iMg" straddling two selections is a match.
		r, err := handle(&d, request{Op: "imageMarkers", Archive: span})
		if err != nil || r["found"] != (i == 2) {
			t.Fatalf("record %d: %v %v", i, r, err)
		}
	}
	for _, tc := range []struct {
		offset, limit, start, end int64
		text                      string
	}{
		{4, 1, 3, 5, "\r\n"}, {9, 1, 8, 12, "😀"}, {12, 1024, 12, 15, "<iM"},
	} {
		r, err := handle(&d, request{Op: "read", Archive: spans[1], Offset: tc.offset, Limit: tc.limit})
		if err != nil || r["start"] != tc.start || r["end"] != tc.end || r["text"] != tc.text || r["eof"] != (tc.end == spans[1].Length) {
			t.Fatalf("archive offset %d: %v %v", tc.offset, r, err)
		}
	}
	if _, err := handle(&d, request{Op: "read", Archive: spans[1], Offset: spans[1].Length + 1, Limit: 1}); err == nil {
		t.Fatal("read outside selection")
	}
	for _, span := range []archiveSpan{{-1, 1}, {0, -1}, {pos, 1}, {1<<63 - 1, 2}, {2, 1<<63 - 1}} {
		for _, op := range []string{"read", "imageMarkers"} {
			if _, err := handle(&d, request{Op: op, Archive: &span, Limit: 1}); err == nil {
				t.Fatalf("accepted invalid %s range %+v", op, span)
			}
		}
	}
	if contents(t, d) != "new" || !d.dirty {
		t.Fatal("read changed the document")
	}
	_, err := handle(&d, request{Op: "restore", Offset: spans[1].Offset, Limit: spans[1].Length, End: d.size})
	if err != nil || contents(t, d) != middle {
		t.Fatalf("archive not usable after reads: %v", err)
	}
}

func TestConflictAndFailedSavePreserveBothVersions(t *testing.T) {
	d, path := fixture(t, "原件")
	if err := d.edit(0, 0, "编辑"); err != nil {
		t.Fatal(err)
	}
	external := filepath.Join(filepath.Dir(path), "external.md")
	if err := os.WriteFile(external, []byte("外部"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := replaceFile(external, path, func() error { return nil }); err != nil {
		t.Fatal(err)
	}
	if err := d.save(""); err == nil || !d.dirty {
		t.Fatal("a conflict silently overwrote a file")
	}
	got, err := os.ReadFile(path)
	if err != nil || string(got) != "外部" {
		t.Fatalf("lost external change: %q %v", got, err)
	}
	if err := d.save(filepath.Join(path, "bad")); err == nil || !d.dirty {
		t.Fatal("save error lost dirty state")
	}
	if contents(t, d) != "编辑原件" {
		t.Fatal("lost local edits")
	}
	as := filepath.Join(filepath.Dir(path), "副本.md")
	if err := d.save(as); err != nil {
		t.Fatal(err)
	}
	got, err = os.ReadFile(as)
	if err != nil || string(got) != "编辑原件" {
		t.Fatalf("bad save-as: %q %v", got, err)
	}
}

func TestOutlineAcrossCRLFAndBareCR(t *testing.T) {
	text := strings.Repeat("x", scanBudget-1) + "\r\n# one\r## two\r\nthird\r===\r"
	d, _ := fixture(t, text)
	var found []heading
	for cursor := int64(0); ; {
		items, next, done, err := d.headings(cursor, 1)
		if err != nil || next <= cursor {
			t.Fatalf("outline %d -> %d: %v", cursor, next, err)
		}
		found = append(found, items...)
		if done {
			break
		}
		cursor = next
	}
	want := []heading{
		{"one", 1, int64(strings.Index(text, "# one"))},
		{"two", 2, int64(strings.Index(text, "## two"))},
		{"third", 1, int64(strings.Index(text, "third"))},
	}
	if !slices.Equal(found, want) {
		t.Fatalf("headings = %v; want %v", found, want)
	}
}

func TestBoundedOutlineAndLongLine(t *testing.T) {
	code := strings.Repeat(string(rune(96)), 3)
	text := "---\nkey: a\n# front\n---\r\n# 开头 #\r\n" + strings.Repeat("中", scanBudget) + "\n" +
		code + "go\n# hidden\n " + code + "\n$$\n# math\n$$\n正文\n===\n###### 🌟\n"
	d, _ := fixture(t, text)
	var found []heading
	cursor := int64(0)
	for {
		items, next, done, err := d.headings(cursor, 1)
		if err != nil || next-cursor > scanBudget || len(items) > 1 || next <= cursor {
			t.Fatalf("scan %d -> %d: %v", cursor, next, err)
		}
		found = append(found, items...)
		cursor = next
		if done {
			break
		}
	}
	want := []heading{
		{"开头", 1, int64(strings.Index(text, "# 开头"))},
		{"正文", 1, int64(strings.Index(text, "正文"))},
		{"🌟", 6, int64(strings.Index(text, "######"))},
	}
	if !slices.Equal(found, want) {
		t.Fatalf("got %#v, want %#v", found, want)
	}
	if err := d.edit(0, 0, "# 新\n"); err != nil {
		t.Fatal(err)
	}
	if _, _, _, err := d.headings(cursor, 128); err == nil {
		t.Fatal("accepted stale outline cursor")
	}
	items, _, _, err := d.headings(0, 1)
	if err != nil || len(items) != 1 || items[0].Title != "新" {
		t.Fatalf("failed outline reset: %+v %v", items, err)
	}
}

func TestJSONLinesAndFailedOpenKeepCurrentDocument(t *testing.T) {
	var out bytes.Buffer
	input := "{\"op\":\"new\"}\n{\"op\":\"edit\",\"start\":0,\"end\":0,\"text\":\"文本\\n😀\"}\n" +
		"{\"op\":\"open\",\"path\":\"\"}\n{\"op\":\"read\",\"limit\":4096}\n{\"op\":\"exit\"}\n"
	if err := run(strings.NewReader(input), &out); err != nil {
		t.Fatal(err)
	}
	d := json.NewDecoder(&out)
	for i := 0; i < 5; i++ {
		var r reply
		if err := d.Decode(&r); err != nil || r["ok"] != (i != 2) {
			t.Fatalf("response %d: %v, %v", i, r, err)
		}
		if i == 3 && r["text"] != "文本\n😀" {
			t.Fatalf("bad UTF-8 transport: %v", r)
		}
	}
}

// Explicit integration check. Writes real data (about 2 GiB peak disk space)
// and independently verifies the entire output, including the untouched bytes.
func TestGiBEditSaveDigest(t *testing.T) {
	if os.Getenv("MDEDITOR_TEST_GIB") == "" {
		t.Skip("set MDEDITOR_TEST_GIB=1 to run the full 1 GiB save test")
	}
	const size = 1 << 30
	path := filepath.Join(t.TempDir(), "1GiB.md")
	f, err := os.Create(path)
	if err != nil {
		t.Fatal(err)
	}
	block := bytes.Repeat([]byte("abc def\n"), 128<<10)
	for offset := int64(0); offset < size; offset += int64(len(block)) {
		if _, err := f.Write(block); err != nil {
			f.Close()
			t.Fatal(err)
		}
	}
	if err := f.Close(); err != nil {
		t.Fatal(err)
	}
	start := time.Now()
	d, err := openDocument(path)
	if err != nil {
		t.Fatal(err)
	}
	defer d.close()
	if _, _, _, err := d.read(0, 64<<10); err != nil {
		t.Fatal(err)
	}
	t.Logf("engine open + first 64 KiB: %s", time.Since(start))
	start = time.Now()
	if _, end, _, err := d.read(size-48<<10, 64<<10); err != nil || end != size {
		t.Fatalf("end read: %d %v", end, err)
	}
	t.Logf("engine tail read: %s", time.Since(start))
	// Apply in descending order to keep all offsets in original coordinates.
	positions := []int64{0, size/2 + 4, size - 4}
	for i := len(positions) - 1; i >= 0; i-- {
		at := positions[i]
		if err := d.edit(at, at+3, fmt.Sprintf("第%d处🌏", i)); err != nil {
			t.Fatal(err)
		}
	}
	start = time.Now()
	if found, err := d.imageMarkers(false); err != nil || found {
		t.Fatalf("1 GiB marker scan: %v %v", found, err)
	}
	t.Logf("engine 1 GiB image marker scan: %s", time.Since(start))
	wanted := sha256.New()
	var at int64
	for i, pos := range positions {
		if _, err := io.Copy(wanted, io.NewSectionReader(d.original, at, pos-at)); err != nil {
			t.Fatal(err)
		}
		fmt.Fprintf(wanted, "第%d处🌏", i)
		at = pos + 3
	}
	if _, err := io.Copy(wanted, io.NewSectionReader(d.original, at, size-at)); err != nil {
		t.Fatal(err)
	}
	start = time.Now()
	if err := d.save(""); err != nil {
		t.Fatal(err)
	}
	t.Logf("engine 1 GiB stream save: %s", time.Since(start))
	final, err := os.Open(path)
	if err != nil {
		t.Fatal(err)
	}
	defer final.Close()
	actual := sha256.New()
	if _, err := io.Copy(actual, final); err != nil || !bytes.Equal(actual.Sum(nil), wanted.Sum(nil)) {
		t.Fatalf("1 GiB SHA-256 mismatch: %x, %v", actual.Sum(nil), err)
	}
	t.Logf("verified whole file SHA-256 %x", actual.Sum(nil))
}

func TestDetachedOriginalRemainsReadableAfterConflict(t *testing.T) {
	d, path := fixture(t, "original")
	if err := d.edit(8, 8, "!"); err != nil {
		t.Fatal(err)
	}
	if err := d.detachSnapshot(); err != nil {
		t.Fatal(err)
	}
	backup := d.privateSnapshot
	if err := os.WriteFile(path, []byte("external update"), 0600); err != nil {
		t.Fatal(err)
	}
	if err := d.save(path); err == nil {
		t.Fatal("overwrote externally modified file")
	}
	if got := contents(t, d); got != "original!" {
		t.Fatal(got)
	}
	if err := d.save(filepath.Join(t.TempDir(), "recovered.md")); err != nil {
		t.Fatal(err)
	}
	if _, err := os.Stat(backup); !os.IsNotExist(err) {
		t.Fatal("temporary snapshot still present")
	}
}
