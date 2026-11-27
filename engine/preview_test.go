package main

import (
	"strings"
	"testing"
)

func TestEquationCountsAtSparseWindow(t *testing.T) {
	head := "$$" + strings.Repeat("x", 5000) + "$$\r\n\\[y\\]\r\n> ~~~math\r\n> z\r\n> ~~~\r\n~~~js\r\n$$ignored$$\r\n~~~\r\n"
	filler := strings.Repeat("ordinary text\n", 160000)
	doc, _ := fixture(t, head+filler+"$$\na+b\n$$\nend\n")
	at := func(offset int64) reply {
		t.Helper()
		for {
			result, err := doc.previewContext(offset)
			if err != nil {
				t.Fatal(err)
			}
			if result["done"] == true {
				return result
			}
		}
	}
	base := int64(len(head) + len(filler))
	inside := at(base + 3)
	if inside["mathClose"] != "$$" || inside["equations"].(equationCounts) != (equationCounts{1, 1, 1}) {
		t.Fatal(inside)
	}
	if got := at(base + 10)["equations"].(equationCounts); got != (equationCounts{2, 1, 1}) {
		t.Fatal(got)
	}
	if got := at(int64(len(head)))["equations"].(equationCounts); got != (equationCounts{1, 1, 1}) {
		t.Fatal(got)
	}
	if err := doc.edit(0, int64(len(head)), ""); err != nil {
		t.Fatal(err)
	}
	if got := at(int64(len(filler)))["equations"].(equationCounts); got != (equationCounts{}) {
		t.Fatal(got)
	}
}

func TestRelaxedHeadingOutline(t *testing.T) {
	doc, _ := fixture(t, "###标题\n~~~\n#围栏内\n~~~\n# 正常标题\n")
	active := doc
	for _, test := range []struct {
		relaxed bool
		count   int
	}{{true, 2}, {false, 1}} {
		result, err := handle(&active, request{Op: "outline", RelaxedHeaders: test.relaxed})
		if err != nil || len(result["items"].([]heading)) != test.count {
			t.Fatal(result, err)
		}
	}
}

func TestPreviewNestedFenceAcrossLargeFileWindow(t *testing.T) {
	for _, tc := range []struct{ open, continuation string }{
		{"> ~~~md", "> "}, {"- ~~~md", "  "},
		{"> 1. item\n>    - child\n>\n>      ~~~md", ">      "},
	} {
		body := strings.Repeat(tc.continuation+"- [ ] literal code line padded with ASCII\n", 200000)
		document := tc.open + "\n" + body
		if len(document) <= 8<<20 {
			t.Fatal("fixture must exercise low memory mode")
		}
		d, _ := fixture(t, document+tc.continuation+"~~~\n- [ ] outside\n")
		at := func(offset int64) reply {
			for {
				result, err := d.previewContext(offset)
				if err != nil {
					t.Fatal(err)
				}
				if result["done"] == true {
					return result
				}
			}
		}
		end := int64(len(document))
		fence, ok := at(end)["fence"].(reply)
		if !ok || fence["info"] != "md" || fence["continuation"] != tc.continuation {
			t.Fatalf("missing nested fence at end of %q: %+v", tc.open, fence)
		}
		if got := at(end + int64(len(tc.continuation)+4)); got["fence"] != nil {
			t.Fatal("leaked fence", got)
		}
		if got := at(int64(len(tc.open) + 1)); got["fence"] == nil {
			t.Fatal("reverse lookup lost opener", got)
		}
		insideOpening := at(int64(strings.LastIndex(tc.open, "~~~") + 1))
		next, ok := insideOpening["afterLine"].(reply)
		if !ok || next["info"] != "md" || insideOpening["fence"] != nil || insideOpening["midLine"] != true {
			t.Fatal("split opening delimiter", insideOpening)
		}
		insideClosing := at(end + int64(len(tc.continuation)+1))
		if next, ok := insideClosing["afterLine"].(reply); !ok || next != nil || insideClosing["fence"] == nil {
			t.Fatal("split closing delimiter", insideClosing)
		}
	}
}

func TestPreviewContextAfterSeekAndEdit(t *testing.T) {
	const opener = "~~~~go\r\n"
	const closer = "~~~~\r\n"
	body := strings.Repeat("- [ ] code line\r\n", 150000)
	d, _ := fixture(t, opener+body+closer+"- [ ] real task")
	contextAt := func(offset int64) reply {
		t.Helper()
		for {
			result, err := d.previewContext(offset)
			if err != nil {
				t.Fatal(err)
			}
			if result["done"] == true {
				return result
			}
		}
	}
	after := int64(len(opener) + len(body) + len(closer))
	if got := contextAt(after); got["fence"] != nil {
		t.Fatal(got)
	}
	if got := contextAt(after - int64(len(closer)) - 2); got["fence"].(reply)["width"] != 4 || got["midLine"] != true {
		t.Fatal(got)
	}
	if got := contextAt(int64(len(opener))); got["fence"].(reply)["info"] != "go" || got["midLine"] != false {
		t.Fatal(got)
	}
	if err := d.edit(0, int64(len(opener)), ""); err != nil {
		t.Fatal(err)
	}
	if got := contextAt(int64(len(body))); got["fence"] != nil {
		t.Fatal("stale fence", got)
	}
}
